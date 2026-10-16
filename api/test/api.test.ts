import { once } from 'node:events';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app, {
  computeJobFingerprint,
  escapeLike,
  sanitizeText,
  hashClientIp,
  ipKey,
  resetCompanyIndex,
} from '../src/app';
import { DB, pool } from '../src/db';
import { checkRateLimit, redis } from '../src/redis';

let testJwt: string;

// Add the hook BEFORE app boots
app.addHook('onRequest', async (request, reply) => {
  // If a test specifically requests no auth, it passes '' as the header
  if (request.headers.authorization === '') {
    delete request.headers.authorization;
    return;
  }
  if (!request.headers.authorization && testJwt) {
    request.headers.authorization = `Bearer ${testJwt}`;
  }
});

beforeAll(async () => {
  await app.ready();
  // Generate a valid JWT for the test suite using the now-loaded jwt plugin
  testJwt = (app as any).jwt.sign({ human: true, ip: 'test-ip-hash' }, { expiresIn: '1h' });
});

/** Inserts an active job straight into the canonical table, as the importer does. */
async function seedJob(fields: Record<string, unknown>): Promise<string> {
  const id = crypto.randomUUID();
  const row: Record<string, unknown> = {
    id,
    job_fingerprint: computeJobFingerprint(`https://boards.greenhouse.io/seed/${id}`),
    company: 'Seed Co',
    title: 'Role',
    url: `https://boards.greenhouse.io/seed/${id}`,
    ...fields,
  };
  const columns = Object.keys(row);
  await pool.query(
    `INSERT INTO jobs (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row)
  );
  return id;
}

const searchTitles = async (url: string): Promise<string[]> =>
  (await app.inject({ method: 'GET', url })).json().jobs.map((j: any) => j.title);

beforeEach(async () => {
  resetCompanyIndex();
  await pool.query('TRUNCATE TABLE job_submissions, job_reports, jobs, client_nodes, hiring_telemetry, company_intelligence, discovered_boards CASCADE');
  // Seed default allowed domains if empty
  await DB.prepare(
    `INSERT INTO allowed_domains (domain) VALUES ('greenhouse.io'), ('lever.co'), ('myworkdayjobs.com'), ('ashbyhq.com') ON CONFLICT DO NOTHING`
  ).run();
});

describe('Canonical Registry & Security Utilities', () => {
  it('computes deterministic job fingerprint', () => {
    const fp1 = computeJobFingerprint('  https://Boards.Greenhouse.io/stripe/jobs/123/?utm_source=x ');
    const fp2 = computeJobFingerprint('https://boards.greenhouse.io/stripe/jobs/123');
    expect(fp1).toBe(fp2);
    expect(fp1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sanitizes null bytes to protect PostgreSQL C-strings', () => {
    const dangerous = 'Senior Engineer\0 with malicious null-byte';
    expect(sanitizeText(dangerous)).toBe('Senior Engineer with malicious null-byte');
  });

  it('replaces lone surrogates, which Postgres JSONB rejects', () => {
    expect(sanitizeText('Go\ud800')).toBe('Go\ufffd');
  });

  it('escapes ILIKE wildcards to prevent ReDoS table exhaustion', () => {
    const query = '100%_match\\test';
    expect(escapeLike(query)).toBe('100\\%\\_match\\\\test');
  });

  it('hashes client IPs with salt for privacy', () => {
    const h1 = hashClientIp('198.51.100.42');
    const h2 = hashClientIp('198.51.100.42');
    expect(h1).toBe(h2);
    expect(h1).not.toContain('198.51.100.42');
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('treats every address in one IPv6 /64 as the same client, and IPv4 addresses individually', () => {
    expect(ipKey('2001:db8:1:1::1')).toBe('2001:db8:1:1::/64');
    expect(ipKey('2001:0db8:0001:0001:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:1::/64');
    expect(ipKey('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
    expect(ipKey('198.51.100.42')).toBe('198.51.100.42');
    expect(ipKey('::ffff:198.51.100.42')).toBe('198.51.100.42');

    expect(hashClientIp('2001:db8:1:1::1')).toBe(hashClientIp('2001:db8:1:1::beef'));
    expect(hashClientIp('2001:db8:1:1::1')).not.toBe(hashClientIp('2001:db8:1:2::1'));
    expect(hashClientIp('198.51.100.42')).not.toBe(hashClientIp('198.51.100.43'));
  });
});

describe('POST /v1/jobs - Community & Scout Submissions (Staging Queue)', () => {
  it('accepts valid single job submission and stages it into job_submissions as pending', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        company: 'Stripe',
        title: 'Staff Engineer',
        url: 'https://boards.greenhouse.io/stripe/jobs/9991',
        location: 'Remote',
      },
    });

    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.job_fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const saved = await DB.prepare('SELECT * FROM job_submissions WHERE company = ?')
      .bind('Stripe')
      .first<any>();
    expect(saved).not.toBeNull();
    expect(saved.status).toBe('pending');
    expect(saved.ats_provider).toBe('greenhouse');
  });

  it('accepts enriched batch submissions with structured metadata and provenance', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Figma',
            title: 'Frontend Engineer',
            url: 'https://jobs.lever.co/figma/abc123',
            location: 'San Francisco, CA',
            workplace_type: 'remote',
            raw_description: 'Build collaborative design tools using WebGL and TypeScript.',
            structured_metadata: {
              yoe_min: 4,
              seniority: 'Mid-Senior',
              tech_stack: ['TypeScript', 'WebGL', 'React'],
            },
          },
        ],
      },
    });

    expect(res.statusCode).toBe(202);
    expect(res.json().success).toBe(true);
    expect(res.json().jobs_queued).toBe(1);

    const saved = await DB.prepare('SELECT * FROM job_submissions WHERE company = ?')
      .bind('Figma')
      .first<any>();
    expect(saved).not.toBeNull();
    expect(saved.workplace_type).toBe('remote');
    expect(saved.structured_metadata.tech_stack).toEqual(['TypeScript', 'WebGL', 'React']);
  });

  it('strictly validates structured_metadata and strips arbitrary or injected keys', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        company: 'Stripe',
        title: 'Backend Engineer',
        url: 'https://boards.greenhouse.io/stripe/jobs/meta-test',
        cleaned_description: '# Cleaned JD Summary',
        structured_metadata: {
          yoe_min: 3,
          tech_stack: ['Go', 'Postgres'],
          arbitrary_injection: 'malicious_content',
          admin_override: true,
        },
      },
    });

    expect(res.statusCode).toBe(202);
    const saved = await DB.prepare('SELECT cleaned_description, structured_metadata FROM job_submissions WHERE url = ?')
      .bind('https://boards.greenhouse.io/stripe/jobs/meta-test')
      .first<any>();
    expect(saved.cleaned_description).toBe('# Cleaned JD Summary');
    expect(saved.structured_metadata.yoe_min).toBe(3);
    expect(saved.structured_metadata.tech_stack).toEqual(['Go', 'Postgres']);
    expect(saved.structured_metadata.arbitrary_injection).toBeUndefined();
    expect(saved.structured_metadata.admin_override).toBeUndefined();
  });

  it('increments submission_count when identical job is submitted multiple times', async () => {
    const jobUrl = 'https://jobs.lever.co/figma/consensus-test';
    const jobTitle = 'Infrastructure Engineer';

    // First submission
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        company: 'Figma',
        title: jobTitle,
        url: jobUrl,
      },
    });

    // Second submission
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        company: 'Figma',
        title: jobTitle,
        url: jobUrl,
      },
    });

    const saved = await DB.prepare('SELECT * FROM job_submissions WHERE url = ?')
      .bind(jobUrl)
      .first<any>();

    expect(saved.submission_count).toBe(2);
  });

  it('rejects submissions with invalid or unsupported domains', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        company: 'Malicious Corp',
        title: 'Spam Post',
        url: 'https://spammy-unsupported-domain.xyz/job/1',
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('No valid jobs in payload');
  });

  const acme = (n: number, extra: Record<string, unknown> = {}) => ({
    company: 'Acme',
    title: `Engineer ${n}`,
    url: `https://boards.greenhouse.io/acme/jobs/${n}`,
    ...extra,
  });
  const stagedCount = async () =>
    (await pool.query('SELECT COUNT(*)::int AS n FROM job_submissions')).rows[0].n;

  it('rejects payloads over 1,000 jobs with HTTP 413', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: { jobs: Array.from({ length: 1001 }, (_, i) => acme(i)) },
    });
    expect(res.statusCode).toBe(413);
  });

  it('stores every job in a batch even when one item carries malformed unicode', async () => {
    const jobs = Array.from({ length: 50 }, (_, i) => acme(i));
    jobs[25] = acme(25, { structured_metadata: { tech_stack: ['\ud800'] } });

    const res = await app.inject({ method: 'POST', url: '/v1/jobs', payload: { jobs } });
    expect(res.json()).toMatchObject({ jobs_queued: 50, failed: 0 });
    expect(await stagedCount()).toBe(50);
  });

  it('stores jobs from a node that has not sent a heartbeat, without the node attribution', async () => {
    const nodeId = '44444444-4444-4444-8444-444444444444';
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      headers: { 'x-node-id': nodeId },
      payload: { jobs: [acme(1), acme(2)] },
    });
    expect(res.json()).toMatchObject({ jobs_queued: 2, failed: 0 });
    const anonymous = await pool.query('SELECT submitter_node_id FROM job_submissions');
    expect(anonymous.rows.every((r) => r.submitter_node_id === null)).toBe(true);

    await app.inject({ method: 'POST', url: '/v1/telemetry/heartbeat', payload: { node_id: nodeId } });
    await app.inject({ method: 'POST', url: '/v1/jobs', headers: { 'x-node-id': nodeId }, payload: acme(3) });
    const attributed = await pool.query('SELECT submitter_node_id FROM job_submissions WHERE title = $1', ['Engineer 3']);
    expect(attributed.rows[0].submitter_node_id).toBe(nodeId);
  });

  it('loses nothing when concurrent requests submit the same jobs in a different order', async () => {
    const forward = Array.from({ length: 100 }, (_, i) => acme(i));
    const [a, b] = await Promise.all([
      app.inject({ method: 'POST', url: '/v1/jobs', payload: { jobs: forward } }),
      app.inject({ method: 'POST', url: '/v1/jobs', payload: { jobs: [...forward].reverse() } }),
    ]);
    expect(a.json()).toMatchObject({ jobs_queued: 100, failed: 0 });
    expect(b.json()).toMatchObject({ jobs_queued: 100, failed: 0 });

    const rows = await pool.query('SELECT submission_count FROM job_submissions');
    expect(rows.rowCount).toBe(100);
    expect(rows.rows.every((r) => r.submission_count === 2)).toBe(true);
  });

  it('stores a job repeated within one request once', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/jobs', payload: { jobs: [acme(1), acme(1), acme(2)] } });
    expect(res.json()).toMatchObject({ jobs_queued: 2, duplicates_skipped: 1, invalid_skipped: 0 });
    const row = await pool.query('SELECT submission_count FROM job_submissions WHERE title = $1', ['Engineer 1']);
    expect(row.rows[0].submission_count).toBe(1);
  });
});

describe('POST /v1/jobs/check - Bulk Fingerprint Lookup', () => {
  it('correctly partitions indexed jobs from missing fingerprints', async () => {
    // Seed one job directly into DB
    const existingFp = computeJobFingerprint('https://boards.greenhouse.io/stripe/jobs/check-test');
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, workplace_type, structured_metadata, ats_provider)
       VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, ?)`
    ).bind(
      crypto.randomUUID(),
      existingFp,
      'Stripe',
      'Product Engineer',
      'https://boards.greenhouse.io/stripe/jobs/check-test',
      'remote',
      JSON.stringify({ seniority: 'Lead' }),
      'greenhouse'
    ).run();

    const nonExistentFp = '0000000000000000000000000000000000000000000000000000000000000000';

    const checkRes = await app.inject({
      method: 'POST',
      url: '/v1/jobs/check',
      payload: {
        fingerprints: [existingFp, nonExistentFp],
      },
    });

    expect(checkRes.statusCode).toBe(200);
    const body = checkRes.json();
    expect(body.success).toBe(true);
    expect(body.indexed[existingFp]).toBeDefined();
    expect(body.indexed[existingFp].company).toBe('Stripe');
    expect(body.indexed[existingFp].structured_metadata.seniority).toBe('Lead');
    expect(body.missing_fingerprints).toEqual([nonExistentFp]);
  });

  it('rejects payloads over 1,000 fingerprints with HTTP 413', async () => {
    const tooMany = Array.from({ length: 1001 }, () => 'a'.repeat(64));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs/check',
      payload: { fingerprints: tooMany },
    });
    expect(res.statusCode).toBe(413);
  });

  it('rejects empty fingerprints array with HTTP 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs/check',
      payload: { fingerprints: [] },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /v1/jobs - Search & Facets', () => {
  it('supports faceting by workplace_type, country_code, and ats_provider', async () => {
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, workplace_type, country_code, ats_provider)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(),
      computeJobFingerprint('https://boards.greenhouse.io/remoteco/jobs/1'),
      'Remote Co',
      'Backend Dev',
      'https://boards.greenhouse.io/remoteco/jobs/1',
      'remote',
      'US',
      'greenhouse'
    ).run();

    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, workplace_type, country_code, ats_provider)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(),
      computeJobFingerprint('https://jobs.lever.co/onsiteco/jobs/2'),
      'Onsite Co',
      'Backend Dev',
      'https://jobs.lever.co/onsiteco/jobs/2',
      'onsite',
      'IN',
      'lever'
    ).run();

    // Query remote only
    const resRemote = await app.inject({
      method: 'GET',
      url: '/v1/jobs?workplace_type=remote',
    });
    expect(resRemote.statusCode).toBe(200);
    expect(resRemote.json().jobs.length).toBe(1);
    expect(resRemote.json().jobs[0].company).toBe('Remote Co');

    // Query by country_code
    const resIndia = await app.inject({
      method: 'GET',
      url: '/v1/jobs?country=IN',
    });
    expect(resIndia.statusCode).toBe(200);
    expect(resIndia.json().jobs.length).toBe(1);
    expect(resIndia.json().jobs[0].company).toBe('Onsite Co');
  });

  it('supports comma-separated multi-keyword OR search in q across title, company, description, and AI metadata', async () => {
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, structured_metadata)
       VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j1'), 'Company A', 'Java Architect', 'https://boards.greenhouse.io/j1', '{}',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j2'), 'Company B', 'Data Scientist', 'https://boards.greenhouse.io/j2', JSON.stringify({ tech_stack: ['Python', 'Pandas'] }),
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j3'), 'Company C', 'Frontend Dev', 'https://boards.greenhouse.io/j3', JSON.stringify({ tech_stack: ['React', 'CSS'] })
    ).run();

    // Query for java, python (with comma and space)
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?q=java,%20python',
    });
    expect(res.statusCode).toBe(200);
    const jobs = res.json().jobs;
    expect(jobs.length).toBe(2);
    const titles = jobs.map((j: any) => j.title);
    expect(titles).toContain('Java Architect');
    expect(titles).toContain('Data Scientist');
    expect(titles).not.toContain('Frontend Dev');
  });

  it('retrieves full job details via GET /v1/jobs/:id by UUID and fingerprint', async () => {
    const jobId = crypto.randomUUID();
    const fp = computeJobFingerprint('https://boards.greenhouse.io/stripe/deep-job');

    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, workplace_type, country_code, ats_provider, cleaned_description, structured_metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      jobId, fp, 'Stripe', 'Staff Engineer', 'https://boards.greenhouse.io/stripe/deep-job',
      'remote', 'US', 'greenhouse', '# Staff Engineer\n\nFull details here.',
      JSON.stringify({ yoe_min: 7, seniority: 'Staff' })
    ).run();

    // Query by UUID
    const resUuid = await app.inject({
      method: 'GET',
      url: `/v1/jobs/${jobId}`,
    });
    expect(resUuid.statusCode).toBe(200);
    expect(resUuid.headers['cache-control']).toBe('public, max-age=300');
    const missing = await app.inject({ method: 'GET', url: `/v1/jobs/${crypto.randomUUID()}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['cache-control']).toBeUndefined();
    expect(resUuid.json().job.id).toBe(jobId);
    expect(resUuid.json().job.description).toContain('Full details here');
    expect(resUuid.json().job.raw_description).toBeUndefined();
    expect(resUuid.json().job.job_fingerprint).toBeUndefined();
    expect(resUuid.json().job.verification_count).toBeUndefined();
    expect(resUuid.json().job.structured_metadata.seniority).toBe('Staff');

    // Query by fingerprint
    const resFp = await app.inject({
      method: 'GET',
      url: `/v1/jobs/${fp}`,
    });
    expect(resFp.statusCode).toBe(200);
    expect(resFp.json().job.id).toBe(jobId);
  });

  it('aggregates active countries via GET /v1/countries', async () => {
    // Seed 2 jobs in IN and 1 job in US
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, country_code)
       VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/in1'), 'A', 'Dev 1', 'https://boards.greenhouse.io/in1', 'IN',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/in2'), 'B', 'Dev 2', 'https://boards.greenhouse.io/in2', 'IN',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/us1'), 'C', 'Dev 3', 'https://boards.greenhouse.io/us1', 'US'
    ).run();

    // Neither of these counts: the facet describes what search can find.
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, country_code, status, is_flagged)
       VALUES (?, ?, 'D', 'Dev 4', 'https://boards.greenhouse.io/us2', 'US', 'expired', false),
              (?, ?, 'E', 'Dev 5', 'https://boards.greenhouse.io/us3', 'US', 'active', true)`
    ).bind(
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/us2'),
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/us3')
    ).run();

    const res = await app.inject({
      method: 'GET',
      url: '/v1/countries',
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=1800');
    expect(res.json().countries).toEqual([
      { code: 'IN', name: 'India', count: 2 },
      { code: 'US', name: 'United States', count: 1 },
    ]);
  });

  it('strictly clamps limit to maximum 20 jobs', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?limit=5000',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().limit).toBe(20);
  });

  it('enforces the 500-result search depth ceiling and rejects deeper pagination with HTTP 400', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?offset=490&limit=20', // 490 + 20 = 510 > 500
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('Search depth limit reached');

    const within = await app.inject({ method: 'GET', url: '/v1/jobs?offset=480&limit=20' });
    expect(within.statusCode).toBe(200);
  });

  it('matches whole words with stemming, across title, description and metadata', async () => {
    await seedJob({ title: 'JavaScript Developer' });
    await seedJob({ title: 'Java Architect' });
    await seedJob({ title: 'Platform Engineer', cleaned_description: 'We run everything on Kubernetes.' });
    await seedJob({ title: 'Data Analyst', structured_metadata: JSON.stringify({ tech_stack: ['Tableau'] }) });

    expect(await searchTitles('/v1/jobs?q=java')).toEqual(['Java Architect']);
    expect(await searchTitles('/v1/jobs?q=kubernetes')).toEqual(['Platform Engineer']);
    expect(await searchTitles('/v1/jobs?q=tableau')).toEqual(['Data Analyst']);
    expect(await searchTitles('/v1/jobs?q=engineers')).toEqual(['Platform Engineer']);
    // Every word of one term must match; a comma starts an alternative term.
    expect(await searchTitles('/v1/jobs?q=platform%20architect')).toEqual([]);
    expect((await searchTitles('/v1/jobs?q=platform,architect')).sort()).toEqual(['Java Architect', 'Platform Engineer']);
  });

  it('finds a word that appears in the raw posting but not in its AI summary', async () => {
    await seedJob({
      title: 'Cloud Engineer',
      cleaned_description: 'Run our platform reliably.',
      raw_description: 'Run our platform reliably. Nice to have: Terraform and Salesforce experience.',
    });

    expect(await searchTitles('/v1/jobs?q=terraform')).toEqual(['Cloud Engineer']);
    expect(await searchTitles('/v1/jobs?q=reliably')).toEqual(['Cloud Engineer']);
  });

  it('runs text search through the GIN index even when the planner would rather scan the table', async () => {
    await seedJob({ title: 'Platform Engineer' });
    const explain = DB.prepare(
      `EXPLAIN SELECT id FROM jobs WHERE search_tsv @@ plainto_tsquery('english', ?)`
    ).bind('engineer');
    const plan = async (rows: Promise<{ results: any[] }>) =>
      (await rows).results.map((r) => r['QUERY PLAN']).join('\n');

    // On a table this small the planner's own choice is a sequential scan.
    expect(await plan(explain.all())).toContain('Seq Scan');
    expect(await plan(explain.allUsingIndex())).toContain('idx_jobs_search_tsv');
    // The setting does not leak into later queries on the same connection.
    expect(await plan(explain.all())).toContain('Seq Scan');
  });

  it('rejects API requests that lack a valid Turnstile JWT session', async () => {
    // Explicitly wipe the authorization header for this request
    const response = await app.inject({ 
      method: 'GET', 
      url: '/v1/jobs',
      headers: { authorization: '' } 
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toContain('Unauthorized');
  });

  it('accepts a trusted node API key instead of a JWT (the seeder path)', async () => {
    const { config } = await import('../src/config');
    const check = (headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/v1/jobs/check',
        headers: { authorization: '', ...headers },
        payload: { job_fingerprints: ['a'.repeat(64)] },   // the seeder's body, with no auth header
      });

    // Unconfigured (NODE_API_KEY empty): no key can stand in for the JWT.
    expect((await check({})).statusCode).toBe(401);
    expect((await check({ 'x-api-key': 'seeder-key' })).statusCode).toBe(401);

    config.nodeApiKey = 'seeder-key';
    try {
      const ok = await check({ 'x-api-key': 'seeder-key' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ success: true, missing_fingerprints: ['a'.repeat(64)] });
      expect((await check({ 'x-api-key': 'wrong-key' })).statusCode).toBe(401);
      expect((await check({})).statusCode).toBe(401);
    } finally {
      config.nodeApiKey = '';
    }
  });

  it('does not treat Indiana as India', async () => {
    await seedJob({ title: 'US coded', location: 'Indianapolis, Indiana', country_code: 'US' });
    await seedJob({ title: 'US uncoded', location: 'Indianapolis, Indiana' });
    await seedJob({ title: 'India coded', location: 'Pune', country_code: 'IN' });
    await seedJob({ title: 'India uncoded', location: 'Bengaluru' });

    expect((await searchTitles('/v1/jobs?country=IN')).sort()).toEqual(['India coded', 'India uncoded']);
    expect((await searchTitles('/v1/jobs?location=Indianapolis')).sort()).toEqual(['US coded', 'US uncoded']);
  });

  it('rejects a country that is not a two-letter code instead of guessing', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/jobs?country=Germany' });
    expect(res.statusCode).toBe(400);
  });

  it('filters by posting age with posted_within_days', async () => {
    await seedJob({ title: 'Fresh', posted_at: new Date(Date.now() - 2 * 86_400_000) });
    await seedJob({ title: 'Old', posted_at: new Date(Date.now() - 30 * 86_400_000) });

    expect(await searchTitles('/v1/jobs?posted_within_days=7')).toEqual(['Fresh']);
    expect((await searchTitles('/v1/jobs?posted_within_days=60')).sort()).toEqual(['Fresh', 'Old']);
  });

  it('serves diverse curated feed with at most 1 job per company when no search filters are provided', async () => {
    // Seed 3 Capgemini jobs and 1 Stripe job
    const fp1 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job1');
    const fp2 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job2');
    const fp3 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job3');
    const fp4 = computeJobFingerprint('https://boards.greenhouse.io/stripe/job1');

    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, ats_provider)
       VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), fp1, 'Capgemini', 'Developer 1', 'https://boards.greenhouse.io/capgemini/job1', 'greenhouse',
      crypto.randomUUID(), fp2, 'Capgemini', 'Developer 2', 'https://boards.greenhouse.io/capgemini/job2', 'greenhouse',
      crypto.randomUUID(), fp3, 'Capgemini', 'Developer 3', 'https://boards.greenhouse.io/capgemini/job3', 'greenhouse',
      crypto.randomUUID(), fp4, 'Stripe', 'Software Engineer', 'https://boards.greenhouse.io/stripe/job1', 'greenhouse'
    ).run();

    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs',
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const jobs = res.json().jobs;
    // Exactly 2 jobs returned (1 Capgemini, 1 Stripe) - NOT 3 Capgemini jobs!
    expect(jobs.length).toBe(2);
    const companies = jobs.map((j: any) => j.company);
    expect(companies).toContain('Capgemini');
    expect(companies).toContain('Stripe');
    expect(companies.filter((c: string) => c === 'Capgemini').length).toBe(1);
  });
});

describe('POST /v1/telemetry/heartbeat - Node Monitoring', () => {
  it('records heartbeat telemetry for background scrapers', async () => {
    const nodeId = '44444444-4444-4444-8444-444444444444';
    const res = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/heartbeat',
      payload: {
        node_id: nodeId,
        app_type: 'docker',
        app_version: '1.4.2',
        os: 'linux',
        arch: 'aarch64',
        scrape_stats: {
          greenhouse_success: 50,
          workday_errors: 0,
        },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');

    const node = await DB.prepare('SELECT * FROM client_nodes WHERE node_id = ?')
      .bind(nodeId)
      .first<any>();
    expect(node).not.toBeNull();
    expect(node.arch).toBe('aarch64');
  });

  it('rejects heartbeat with invalid node_id UUID', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/heartbeat',
      payload: {
        node_id: 'not-a-valid-uuid',
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it('answers 400, not 500, when a field is longer than its column', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/heartbeat',
      payload: { node_id: '44444444-4444-4444-8444-444444444445', app_type: 'x'.repeat(40) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('Invalid input');
  });
});

describe('POST /v1/jobs/report - Taxonomy, Hiding & Admin Alerts', () => {
  it('rejects report with unsupported reason', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      payload: {
        job_id: '55555555-5555-4555-8555-555555555555',
        reason: 'i-just-dislike-this-company',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('invalid report reason');
  });

  it('rejects report when reason is missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      payload: {
        job_id: '55555555-5555-4555-8555-555555555555',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('report reason');
  });

  it('hides a job after 3 distinct reporter IPs without expiring it', async () => {
    const jobId = crypto.randomUUID();
    const fp = computeJobFingerprint('https://boards.greenhouse.io/flagtest/jobs/1');
    await DB.prepare(
      `INSERT INTO jobs (id, job_fingerprint, company, title, url, ats_provider)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      jobId,
      fp,
      'Flag Test Co',
      'Dead Job',
      'https://boards.greenhouse.io/flagtest/jobs/1',
      'greenhouse'
    ).run();

    const job = { id: jobId };

    // Report 1 - still active
    await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.1' },
      payload: { job_id: job.id, reason: 'dead_link' },
    });

    let currentJob = await DB.prepare('SELECT is_flagged, status FROM jobs WHERE id = ?')
      .bind(job.id)
      .first<any>();
    expect(currentJob.is_flagged).toBe(false);
    expect(currentJob.status).toBe('active');

    // Report 2 - still active
    await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.2' },
      payload: { job_id: job.id, reason: 'already_closed' },
    });

    currentJob = await DB.prepare('SELECT is_flagged, status FROM jobs WHERE id = ?')
      .bind(job.id)
      .first<any>();
    expect(currentJob.is_flagged).toBe(false);
    expect(currentJob.status).toBe('active');

    // Report 3 - hits 3-report threshold: hidden, pending admin review
    const res3 = await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.3' },
      payload: { job_id: job.id, reason: 'dead_link' },
    });
    expect(res3.json().job_flagged).toBe(true);

    currentJob = await DB.prepare('SELECT is_flagged, status FROM jobs WHERE id = ?')
      .bind(job.id)
      .first<any>();
    expect(currentJob.is_flagged).toBe(true);
    expect(currentJob.status).toBe('active');

    // Verify it is excluded from search feed
    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/jobs?company=Flag+Test+Co',
    });
    expect(searchRes.json().jobs.length).toBe(0);
  });

  const reportFrom = (ip: string, jobId: string, details?: string) =>
    app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': ip },
      payload: { job_id: jobId, reason: 'spam_or_scam', details },
    });

  it('alerts every configured channel exactly once when a job is hidden', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/api/webhooks/1/secret');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'bot-token');
    vi.stubEnv('TELEGRAM_CHAT_ID', '-100123');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
    const jobId = await seedJob({ title: 'Too Good To Be True', company: 'Scam Inc' });

    await reportFrom('192.168.2.1', jobId);
    await reportFrom('192.168.2.2', jobId);
    expect(fetchSpy).not.toHaveBeenCalled();

    await reportFrom('192.168.2.3', jobId, 'asks for a deposit @everyone');
    await reportFrom('192.168.2.4', jobId);
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    const calls = fetchSpy.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body)) }));
    const discord = calls.find((c) => c.url.startsWith('https://discord.test/'))!;
    const telegram = calls.find((c) => c.url === 'https://api.telegram.org/botbot-token/sendMessage')!;
    expect(discord.body.content).toContain('Too Good To Be True at Scam Inc');
    expect(discord.body.content).toContain(jobId);
    expect(discord.body.content).toContain('asks for a deposit');
    expect(discord.body.allowed_mentions).toEqual({ parse: [] });
    expect(telegram.body.chat_id).toBe('-100123');
    expect(telegram.body.text).toBe(discord.body.content);
    vi.unstubAllEnvs();
  });

  it('still records the report when the alert cannot be delivered', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/api/webhooks/1/secret');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const jobId = await seedJob({ title: 'Dead Job' });

    await reportFrom('192.168.3.1', jobId);
    await reportFrom('192.168.3.2', jobId);
    const res = await reportFrom('192.168.3.3', jobId);
    expect(res.statusCode).toBe(200);
    expect(res.json().job_flagged).toBe(true);
    vi.unstubAllEnvs();
  });

  it('counts every address in one IPv6 /64 as a single reporter', async () => {
    const jobId = await seedJob({ title: 'Real Job' });
    await reportFrom('2001:db8:aa:1::1', jobId);
    await reportFrom('2001:db8:aa:1::2', jobId);
    const third = await reportFrom('2001:db8:aa:1::3', jobId);

    expect(third.json().message).toMatch(/already reported/i);
    const job = await pool.query('SELECT is_flagged FROM jobs WHERE id = $1', [jobId]);
    expect(job.rows[0].is_flagged).toBe(false);
  });

  it('limits one client to 10 reports a minute', async () => {
    const unknownJob = '55555555-5555-4555-8555-555555555555';
    let last = await reportFrom('203.0.113.40', unknownJob);
    for (let i = 0; i < 10; i++) last = await reportFrom('203.0.113.40', unknownJob);
    expect(last.statusCode).toBe(429);
    expect(last.headers['retry-after']).toBe('60');
  });
});

describe('Processed Intelligence & Telemetry Network', () => {
  const jobFp = '1'.repeat(64);
  const funnel = (ip: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/v1/telemetry/funnel',
      headers: { 'x-trusted-client-ip': ip },
      payload: { job_fingerprint: jobFp, company_slug: 'stripe', applied_at: '2026-09-01T12:00:00Z', ...payload },
    });
  const intelligence = () => app.inject({ method: 'GET', url: '/v1/intelligence/company/stripe' });

  it('publishes company intelligence once three distinct reporters have contributed', async () => {
    const res1 = await funnel('192.168.5.1', { outcome: 'INTERVIEW', days_to_response: 4.0 });
    expect(res1.statusCode).toBe(201);
    await funnel('192.168.5.2', { outcome: 'GHOSTED' });
    expect((await intelligence()).statusCode).toBe(404);

    await funnel('192.168.5.3', { outcome: 'REJECTED', days_to_response: 10 });
    const intelRes = await intelligence();
    expect(intelRes.statusCode).toBe(200);
    const data = intelRes.json().intelligence;
    expect(data.company_slug).toBe('stripe');
    expect(data.total_applications).toBe(3);
    expect(data.interview_rate).toBe(0.33);
    expect(data.ghost_score).toBe(0.33);
    expect(data.median_response_days).toBe('7.0');
  });

  it('keeps one report per reporter per job, so repeating a request cannot set a score', async () => {
    for (let i = 0; i < 5; i++) await funnel('192.168.6.1', { outcome: 'GHOSTED' });
    // The outcome of an application changes over time: the last report wins.
    await funnel('192.168.6.1', { outcome: 'OFFER' });

    const rows = await pool.query('SELECT outcome FROM hiring_telemetry');
    expect(rows.rows).toEqual([{ outcome: 'OFFER' }]);
    expect((await intelligence()).statusCode).toBe(404);
  });

  it('answers 400 for a malformed fingerprint or an out-of-range value', async () => {
    const badFingerprint = await funnel('192.168.7.1', { outcome: 'GHOSTED', job_fingerprint: 'not-a-fingerprint' });
    expect(badFingerprint.statusCode).toBe(400);
    const outOfRange = await funnel('192.168.7.1', { outcome: 'GHOSTED', days_to_response: 123456 });
    expect(outOfRange.statusCode).toBe(400);
  });

  it('ingests discovered ATS boards into pending verify queue', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/boards/discover',
      payload: {
        ats_url: 'https://jobs.ashbyhq.com/novel-startup',
        provider: 'ashby',
      },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().success).toBe(true);

    const saved = await DB.prepare('SELECT * FROM discovered_boards WHERE ats_url = ?')
      .bind('https://jobs.ashbyhq.com/novel-startup')
      .first<any>();
    expect(saved).not.toBeNull();
    expect(saved.provider).toBe('ashby');
    expect(saved.status).toBe('PENDING_VERIFY');
  });

  it('rejects an over-long board URL with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/boards/discover',
      payload: { ats_url: 'https://jobs.ashbyhq.com/' + 'a'.repeat(6000), provider: 'ashby' },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /v1/companies - What the index covers', () => {
  const companies = (qs = '') => app.inject({ method: 'GET', url: `/v1/companies${qs}` });

  beforeEach(async () => {
    for (let i = 0; i < 3; i++) await seedJob({ company: 'Accenture', title: `Consultant ${i}` });
    await seedJob({ company: 'Stripe', title: 'Engineer A' });
    await seedJob({ company: ' stripe ', title: 'Engineer B' }); // same company, different spelling
    await seedJob({ company: 'Acme', title: 'Engineer C' });
    await seedJob({ company: 'Hidden Co', title: 'Flagged', is_flagged: true });
    await seedJob({ company: 'Closed Co', title: 'Expired', status: 'expired' });
  });

  it('lists every company with active jobs, largest first, with totals for the whole index', async () => {
    const res = await companies();
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=1800');
    expect(res.json()).toEqual({
      success: true,
      totals: { companies: 3, active_jobs: 6 },
      companies: [
        { name: 'Accenture', job_count: 3 },
        { name: 'Stripe', job_count: 2 },
        { name: 'Acme', job_count: 1 },
      ],
      total: 3,
      limit: 50,
      offset: 0,
      has_more: false,
    });
  });

  it('narrows by name with q while the totals still describe the whole index', async () => {
    const body = (await companies('?q=AC')).json();
    expect(body.companies.map((c: any) => c.name)).toEqual(['Accenture', 'Acme']);
    expect(body.total).toBe(2);
    expect(body.totals).toEqual({ companies: 3, active_jobs: 6 });
  });

  it('pages through the list', async () => {
    const first = (await companies('?limit=2')).json();
    expect(first.companies).toHaveLength(2);
    expect(first.has_more).toBe(true);
    const second = (await companies('?limit=2&offset=2')).json();
    expect(second.companies.map((c: any) => c.name)).toEqual(['Acme']);
    expect(second.has_more).toBe(false);
    expect((await companies('?limit=5000')).json().limit).toBe(50);
  });

  it('serves the cached list until it expires, so the database is not queried per request', async () => {
    await companies();
    await seedJob({ company: 'Newcomer', title: 'Role' });
    expect((await companies()).json().totals.companies).toBe(3);

    resetCompanyIndex();
    expect((await companies()).json().totals.companies).toBe(4);
  });
});

describe('read-volume alerts', () => {
  it('alerts the admins once when a client reaches the daily read threshold, without blocking it', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.test/api/webhooks/1/secret');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'));
    const jobId = await seedJob({ title: 'Popular Job' });
    const ip = '203.0.113.60';
    const read = () => app.inject({ method: 'GET', url: `/v1/jobs/${jobId}`, headers: { 'x-trusted-client-ip': ip } });
    // The client has already made 1,998 detail requests today.
    await redis.set(`ratelimit:reads-detail:${ip}`, 1998, 'EX', 60);

    expect((await read()).statusCode).toBe(200); // 1,999: below the threshold
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchSpy).not.toHaveBeenCalled();

    expect((await read()).statusCode).toBe(200); // 2,000: alert
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const text = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).content;
    expect(text).toContain('2000 job-detail requests');
    expect(text).not.toContain(ip); // a hash, never the address

    expect((await read()).statusCode).toBe(200); // 2,001: still served, no second alert
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await redis.del(`ratelimit:reads-detail:${ip}`);
    vi.unstubAllEnvs();
  });
});

describe('rate limiting', () => {
  const health = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: '/health', headers });

  // Distinct IPs per test so they cannot interfere through the shared Redis counters.
  it('blocks once the per-IP budget (100/60s) is exceeded', async () => {
    let last = 200;
    for (let i = 0; i < 101 && last !== 429; i++) {
      last = (await health({ 'x-trusted-client-ip': '203.0.113.7' })).statusCode;
    }
    expect(last).toBe(429);
  });

  it('is not applied when the trusted IP header is absent', async () => {
    for (let i = 0; i < 105; i++) {
      expect((await health()).statusCode).toBe(200);
    }
  });

  it('cannot be bypassed by spoofing x-forwarded-for', async () => {
    for (let i = 0; i < 101; i++) await health({ 'x-trusted-client-ip': '203.0.113.9' });
    const res = await health({ 'x-trusted-client-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' });
    expect(res.statusCode).toBe(429);
  });

  it('counts a multi-unit charge against the budget and always leaves the counter with an expiry', async () => {
    const key = `test-${crypto.randomUUID()}`;
    expect(await checkRateLimit(key, 10, 60, 'unit', 8)).toBe(true);
    expect(await checkRateLimit(key, 10, 60, 'unit', 8)).toBe(false);
    expect(await redis.ttl(`ratelimit:unit:${key}`)).toBeGreaterThan(0);
  });

  it('keeps serving when Redis is down, and reports it in /health', async () => {
    // Wait for the socket to actually close: reconnecting before that is refused.
    redis.disconnect();
    await once(redis, 'end');
    try {
      const res = await health({ 'x-trusted-client-ip': '203.0.113.11' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'degraded', database: 'ok', redis: 'unreachable' });
    } finally {
      await redis.connect();
    }
  });
});

describe('service endpoints', () => {
  it('reports database, Redis and the running build', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', database: 'ok', redis: 'ok' });
    expect(res.json()).toHaveProperty('commit');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns API metadata at the root', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: 'CareerAgent API', health: '/health' });
  });

  it('answers unknown routes in the same error shape as everything else', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Not found' });
  });
});

describe('CORS', () => {
  it('lets a browser send the reader JWT', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/jobs',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    // Case-insensitive on the wire, but the browser only sends Authorization
    // on the real request when the preflight lists it.
    expect(String(res.headers['access-control-allow-headers']).toLowerCase().split(/,\s*/)).toContain('authorization');
  });
});
