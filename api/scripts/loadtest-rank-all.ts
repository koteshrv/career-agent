/**
 * Load test script for on-demand rank-all (free skill-overlap ranking).
 * Fires 20 and 50 concurrent rank-all requests from distinct users against the real app code,
 * measuring p50, p95 latencies and failure rates on a throwaway Postgres & Redis instance.
 *
 * Usage:
 *   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55432/careeragent \
 *   REDIS_URL=redis://127.0.0.1:55379 \
 *   npx tsx scripts/loadtest-rank-all.ts
 */
import { createHash, randomBytes } from 'node:crypto';

// Ensure env vars are set before importing app modules
process.env.DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:55432/careeragent';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:55379';
process.env.ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'http://localhost:5173';
process.env.PRICE_INR_PRO_MONTHLY = '249';
process.env.PRICE_INR_PLUS_MONTHLY = '149';
process.env.RANK_ALL_CONCURRENCY = process.env.RANK_ALL_CONCURRENCY || '8';
process.env.RANK_ALL_QUEUE_WAIT_MS = process.env.RANK_ALL_QUEUE_WAIT_MS || '15000';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface UserSession {
  id: string;
  email: string;
  cookie: string;
  skills: string[];
}

interface TestResult {
  userId: string;
  statusCode: number;
  durationMs: number;
  finalState: string;
  error?: string;
}

function computePercentile(numbers: number[], p: number): number {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))];
}

async function main() {
  console.log('=== CareerAgent Rank-All Load Test ===');
  console.log(`Database: ${process.env.DATABASE_URL}`);
  console.log(`Redis:    ${process.env.REDIS_URL}`);
  console.log(`Concurrency slots: ${process.env.RANK_ALL_CONCURRENCY}`);
  console.log(`Queue wait max:    ${process.env.RANK_ALL_QUEUE_WAIT_MS}ms`);

  const { pool, bgPool } = await import('../src/db');
  const { redis } = await import('../src/redis');
  const { migrate } = await import('../src/migrate');
  const app = (await import('../src/app')).default;
  const { computeJobFingerprint } = await import('../src/app');

  // 1. Run migrations to ensure clean schema
  console.log('\nRunning database migrations on throwaway DB...');
  await migrate();
  await redis.flushdb();

  // 2. Seed jobs if needed
  const { rows: countRows } = await pool.query('SELECT count(*)::int as count FROM jobs');
  const existingJobs = countRows[0].count;
  console.log(`Current jobs in database: ${existingJobs}`);

  const TARGET_JOBS = 25000;
  if (existingJobs < TARGET_JOBS) {
    const toSeed = TARGET_JOBS - existingJobs;
    console.log(`Seeding ${toSeed} realistic jobs...`);

    const skillSets = [
      ['TypeScript', 'React', 'Node.js', 'PostgreSQL'],
      ['Python', 'Django', 'PostgreSQL', 'Docker'],
      ['Java', 'Spring Boot', 'Kubernetes', 'AWS'],
      ['Go', 'Distributed Systems', 'gRPC', 'Docker'],
      ['React', 'CSS', 'HTML', 'JavaScript'],
      ['Data Engineering', 'Python', 'Spark', 'SQL'],
      ['Rust', 'Systems Programming', 'Linux', 'C++'],
      ['Product Management', 'Agile', 'Roadmapping', 'Analytics'],
      ['DevOps', 'Terraform', 'Kubernetes', 'AWS', 'CI/CD'],
      ['Security', 'Penetration Testing', 'Network', 'Compliance'],
    ];

    const titles = [
      'Senior Software Engineer',
      'Backend Engineer',
      'Frontend Developer',
      'Full Stack Developer',
      'DevOps Engineer',
      'Platform Engineer',
      'Site Reliability Engineer',
      'Data Engineer',
      'Product Manager',
      'Security Engineer',
    ];

    const companies = ['Stripe', 'Vercel', 'Linear', 'Supabase', 'Shopify', 'GitHub', 'Figma', 'Datadog', 'Coinbase', 'Notion'];

    const batchSize = 500;
    for (let batch = 0; batch < toSeed; batch += batchSize) {
      const currentBatch = Math.min(batchSize, toSeed - batch);
      const values: unknown[] = [];
      const rowPlaceholders: string[] = [];

      for (let i = 0; i < currentBatch; i++) {
        const id = crypto.randomUUID();
        const fp = computeJobFingerprint(`https://jobs.example.com/${batch + i}/${id}`);
        const skills = skillSets[(batch + i) % skillSets.length];
        const title = titles[(batch + i) % titles.length];
        const company = companies[(batch + i) % companies.length];

        const offset = i * 6;
        rowPlaceholders.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6})`);
        values.push(id, fp, company, title, `https://jobs.example.com/${batch + i}/${id}`, skills);
      }

      await pool.query(
        `INSERT INTO jobs (id, job_fingerprint, company, title, url, skills)
         VALUES ${rowPlaceholders.join(', ')}
         ON CONFLICT (job_fingerprint) DO NOTHING`,
        values
      );
      process.stdout.write(`\rSeeded ${batch + currentBatch}/${toSeed} jobs...`);
    }
    console.log('\nSeeding complete.');
  }

  // 3. Create 50 distinct test users with profiles and active sessions
  console.log('\nPreparing 50 test users with profiles...');
  const users: UserSession[] = [];
  const testSkillProfiles = [
    ['TypeScript', 'React', 'Node.js'],
    ['Python', 'Django', 'PostgreSQL'],
    ['Java', 'Spring Boot', 'AWS'],
    ['Go', 'Docker', 'Kubernetes'],
    ['Rust', 'Linux'],
    ['DevOps', 'AWS', 'Terraform'],
    ['Product Management', 'Analytics'],
    ['Data Engineering', 'Spark', 'Python'],
  ];

  for (let i = 1; i <= 50; i++) {
    const email = `loadtest_user_${i}_${Date.now()}@example.com`;
    const { rows } = await pool.query('INSERT INTO users (email, email_verified) VALUES ($1, TRUE) RETURNING id', [email]);
    const userId = rows[0].id;
    const token = randomBytes(32).toString('base64url');
    await pool.query("INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [sha(token), userId]);

    const skills = testSkillProfiles[i % testSkillProfiles.length];
    const cookie = `ca_session=${token}`;

    // Put user profile
    await app.inject({
      method: 'PUT',
      url: '/v1/profile',
      payload: JSON.stringify({
        skills,
        target_roles: ['Software Engineer', 'Backend Engineer'],
        min_score: 40,
      }),
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:5173',
        cookie,
      },
    });

    users.push({ id: userId, email, cookie, skills });
  }
  console.log(`Prepared ${users.length} active users.`);

  // Stage runner
  async function runStage(stageUsers: UserSession[], stageName: string) {
    console.log(`\n==================================================`);
    console.log(`Starting ${stageName}: ${stageUsers.length} concurrent rank-all requests`);
    console.log(`==================================================`);

    // Reset daily counters and status for a clean run
    await redis.flushdb();

    const startTime = Date.now();
    const tasks = stageUsers.map(async (u): Promise<TestResult> => {
      const reqStart = Date.now();
      try {
        const postRes = await app.inject({
          method: 'POST',
          url: '/v1/matches/rank-all',
          payload: JSON.stringify({}),
          headers: {
            'content-type': 'application/json',
            origin: 'http://localhost:5173',
            cookie: u.cookie,
          },
        });

        if (postRes.statusCode !== 200 && postRes.statusCode !== 202) {
          return {
            userId: u.id,
            statusCode: postRes.statusCode,
            durationMs: Date.now() - reqStart,
            finalState: 'rejected',
            error: postRes.json()?.message || postRes.body,
          };
        }

        // If returned 200 ready (cache hit), return immediately
        if (postRes.statusCode === 200) {
          return {
            userId: u.id,
            statusCode: 200,
            durationMs: Date.now() - reqStart,
            finalState: 'ready_cache',
          };
        }

        // Poll for ready state up to 30 seconds
        const maxWaitMs = 30000;
        const pollIntervalMs = 150;
        const deadline = Date.now() + maxWaitMs;

        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, pollIntervalMs));
          const getRes = await app.inject({
            method: 'GET',
            url: '/v1/matches/rank-all/status',
            headers: { cookie: u.cookie },
          });

          if (getRes.statusCode === 200) {
            const body = getRes.json();
            if (body.state === 'ready') {
              return {
                userId: u.id,
                statusCode: 200,
                durationMs: Date.now() - reqStart,
                finalState: 'ready',
              };
            }
            if (body.state === 'idle' && body.finished_at) {
              return {
                userId: u.id,
                statusCode: 500,
                durationMs: Date.now() - reqStart,
                finalState: 'failed',
                error: 'Worker failed or stopped',
              };
            }
          }
        }

        return {
          userId: u.id,
          statusCode: 408,
          durationMs: Date.now() - reqStart,
          finalState: 'timeout',
          error: 'Timed out waiting for rank worker',
        };
      } catch (err: any) {
        return {
          userId: u.id,
          statusCode: 500,
          durationMs: Date.now() - reqStart,
          finalState: 'exception',
          error: err.message,
        };
      }
    });

    const results = await Promise.all(tasks);
    const totalTime = Date.now() - startTime;

    // Analyze results
    const successful = results.filter((r) => r.statusCode === 200 && (r.finalState === 'ready' || r.finalState === 'ready_cache'));
    const busy429 = results.filter((r) => r.statusCode === 429);
    const conflict409 = results.filter((r) => r.statusCode === 409);
    const errors = results.filter((r) => r.statusCode !== 200 && r.statusCode !== 429 && r.statusCode !== 409);

    const latencies = successful.map((r) => r.durationMs);
    const min = latencies.length ? Math.min(...latencies) : 0;
    const max = latencies.length ? Math.max(...latencies) : 0;
    const p50 = computePercentile(latencies, 50);
    const p90 = computePercentile(latencies, 90);
    const p95 = computePercentile(latencies, 95);
    const avg = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;

    console.log(`\n--- Results for ${stageName} ---`);
    console.log(`Total Requests:      ${results.length}`);
    console.log(`Total Duration:      ${(totalTime / 1000).toFixed(2)}s`);
    console.log(`Successful (200 OK): ${successful.length} (${((successful.length / results.length) * 100).toFixed(1)}%)`);
    console.log(`Busy Queue (429):    ${busy429.length} (${((busy429.length / results.length) * 100).toFixed(1)}%)`);
    console.log(`Conflicts (409):     ${conflict409.length}`);
    console.log(`Other Errors:        ${errors.length}`);
    if (latencies.length > 0) {
      console.log(`Latency min:         ${min}ms`);
      console.log(`Latency avg:         ${avg}ms`);
      console.log(`Latency p50:         ${p50}ms`);
      console.log(`Latency p90:         ${p90}ms`);
      console.log(`Latency p95:         ${p95}ms`);
      console.log(`Latency max:         ${max}ms`);
    }

    const mem = process.memoryUsage();
    const memRssMb = Math.round(mem.rss / 1024 / 1024);
    const memHeapUsedMb = Math.round(mem.heapUsed / 1024 / 1024);
    console.log(`Memory RSS:          ${memRssMb}MB (Heap used: ${memHeapUsedMb}MB)`);

    return {
      stageName,
      total: results.length,
      successful: successful.length,
      busy429: busy429.length,
      errors: errors.length,
      p50,
      p95,
      max,
      totalTimeMs: totalTime,
      nodeRssMb: memRssMb,
      nodeHeapUsedMb: memHeapUsedMb,
    };
  }

  // Run Stage 1: 20 concurrent users
  const stage20 = await runStage(users.slice(0, 20), 'Stage 1 (20 Concurrent Users)');

  // Run Stage 2: 50 concurrent users
  const stage50 = await runStage(users.slice(0, 50), 'Stage 2 (50 Concurrent Users)');

  console.log('\n==================================================');
  console.log('SUMMARY TABLE');
  console.log('==================================================');
  console.table([stage20, stage50]);

  await pool.end();
  await bgPool.end();
  redis.disconnect();
}

main().catch((err) => {
  console.error('Fatal load test error:', err);
  process.exit(1);
});
