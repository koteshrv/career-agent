import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app, {
  computeJobFingerprint,
  computeContentHash,
  escapeLike,
  sanitizeText,
  hashClientIp,
} from '../src/app';
import { DB, pool } from '../src/db';

beforeAll(async () => {
  await app.ready();
});

beforeEach(async () => {
  await pool.query('TRUNCATE TABLE job_reports, jobs, client_nodes, hiring_telemetry, company_intelligence, discovered_boards CASCADE');
  // Seed default allowed domains if empty
  await DB.prepare(
    `INSERT INTO allowed_domains (domain) VALUES ('greenhouse.io'), ('lever.co'), ('myworkdayjobs.com'), ('ashbyhq.com') ON CONFLICT DO NOTHING`
  ).run();
});

describe('Canonical Registry & Security Utilities', () => {
  it('computes deterministic job fingerprint', () => {
    const fp1 = computeJobFingerprint('https://boards.greenhouse.io/stripe/jobs/123/', '  Senior Backend Engineer  ');
    const fp2 = computeJobFingerprint('https://boards.greenhouse.io/stripe/jobs/123', 'senior backend engineer');
    expect(fp1).toBe(fp2);
    expect(fp1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('computes deterministic content hash', () => {
    const hash = computeContentHash('This is a test job description.');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sanitizes null bytes to protect PostgreSQL C-strings', () => {
    const dangerous = 'Senior Engineer\0 with malicious null-byte';
    expect(sanitizeText(dangerous)).toBe('Senior Engineer with malicious null-byte');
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
});

describe('POST /v1/jobs/check - Bulk Fingerprint Lookup', () => {
  it('correctly partitions indexed jobs from missing fingerprints', async () => {
    // Seed one job directly into DB
    const existingFp = computeJobFingerprint('https://boards.greenhouse.io/stripe/jobs/check-test', 'Product Engineer');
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
      computeJobFingerprint('https://boards.greenhouse.io/remoteco/jobs/1', 'Backend Dev'),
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
      computeJobFingerprint('https://jobs.lever.co/onsiteco/jobs/2', 'Backend Dev'),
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
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j1', 'Java Architect'), 'Company A', 'Java Architect', 'https://boards.greenhouse.io/j1', '{}',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j2', 'Data Scientist'), 'Company B', 'Data Scientist', 'https://boards.greenhouse.io/j2', JSON.stringify({ tech_stack: ['Python', 'Pandas'] }),
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/j3', 'Frontend Dev'), 'Company C', 'Frontend Dev', 'https://boards.greenhouse.io/j3', JSON.stringify({ tech_stack: ['React', 'CSS'] })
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
    const fp = computeJobFingerprint('https://boards.greenhouse.io/stripe/deep-job', 'Staff Engineer');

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
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/in1', 'Dev 1'), 'A', 'Dev 1', 'https://boards.greenhouse.io/in1', 'IN',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/in2', 'Dev 2'), 'B', 'Dev 2', 'https://boards.greenhouse.io/in2', 'IN',
      crypto.randomUUID(), computeJobFingerprint('https://boards.greenhouse.io/us1', 'Dev 3'), 'C', 'Dev 3', 'https://boards.greenhouse.io/us1', 'US'
    ).run();

    const res = await app.inject({
      method: 'GET',
      url: '/v1/countries',
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=1800');
    const { countries } = res.json();
    expect(countries.length).toBe(2);
    expect(countries[0].code).toBe('IN');
    expect(countries[0].name).toBe('India');
    expect(countries[0].count).toBeUndefined();
    expect(countries[1].code).toBe('US');
    expect(countries[1].name).toBe('United States');
    expect(countries[1].count).toBeUndefined();
  });

  it('strictly clamps limit to maximum 20 jobs', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?limit=5000',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().limit).toBe(20);
  });

  it('enforces maximum 100 search depth ceiling and rejects deeper pagination with HTTP 400', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?offset=90&limit=20', // 90 + 20 = 110 > 100
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('Search depth limit reached');
  });

  it('serves diverse curated feed with at most 1 job per company when no search filters are provided', async () => {
    // Seed 3 Capgemini jobs and 1 Stripe job
    const fp1 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job1', 'Developer 1');
    const fp2 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job2', 'Developer 2');
    const fp3 = computeJobFingerprint('https://boards.greenhouse.io/capgemini/job3', 'Developer 3');
    const fp4 = computeJobFingerprint('https://boards.greenhouse.io/stripe/job1', 'Software Engineer');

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
});

describe('POST /v1/jobs/report - Taxonomy & Auto-Expiration', () => {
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
    expect(res.json().error).toContain('Invalid reason');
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

  it('flags job and sets status to expired after 3 distinct reporter IPs', async () => {
    const jobId = crypto.randomUUID();
    const fp = computeJobFingerprint('https://boards.greenhouse.io/flagtest/jobs/1', 'Dead Job');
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

    // Report 3 - hits 3-report threshold, flags & marks expired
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
    expect(currentJob.status).toBe('expired');

    // Verify it is excluded from search feed
    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/jobs?company=Flag+Test+Co',
    });
    expect(searchRes.json().jobs.length).toBe(0);
  });
});

describe('Processed Intelligence & Telemetry Network', () => {
  it('records funnel telemetry and calculates company ghost intelligence', async () => {
    const jobFp = '1111111111111111111111111111111111111111111111111111111111111111';

    // Submit an interview outcome
    const res1 = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/funnel',
      payload: {
        job_fingerprint: jobFp,
        company_slug: 'stripe',
        applied_at: '2026-09-01T12:00:00Z',
        response_at: '2026-09-05T12:00:00Z',
        outcome: 'INTERVIEW',
        days_to_response: 4.0,
      },
    });
    expect(res1.statusCode).toBe(201);
    expect(res1.json().success).toBe(true);

    // Submit a ghosted outcome
    const res2 = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/funnel',
      payload: {
        job_fingerprint: jobFp,
        company_slug: 'stripe',
        applied_at: '2026-08-01T12:00:00Z',
        outcome: 'GHOSTED',
      },
    });
    expect(res2.statusCode).toBe(201);

    // Retrieve company intelligence
    const intelRes = await app.inject({
      method: 'GET',
      url: '/v1/intelligence/company/stripe',
    });
    expect(intelRes.statusCode).toBe(200);
    const data = intelRes.json().intelligence;
    expect(data.company_slug).toBe('stripe');
    expect(data.total_applications).toBe(2);
    expect(data.interview_rate).toBe(0.5);
    expect(data.ghost_score).toBe(0.5);
    expect(data.median_response_days).toBe('4.0');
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
});

