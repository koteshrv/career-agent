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
  await pool.query('TRUNCATE TABLE job_reports, jobs, client_nodes CASCADE');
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
      url: '/v1/jobs?country_code=IN',
    });
    expect(resIndia.statusCode).toBe(200);
    expect(resIndia.json().jobs.length).toBe(1);
    expect(resIndia.json().jobs[0].company).toBe('Onsite Co');
  });

  it('strictly clamps limit to maximum 20 jobs', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?limit=5000',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().limit).toBe(20);
  });

  it('enforces maximum 100 search depth ceiling to prevent whole-database scraping', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/jobs?offset=100',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().jobs).toEqual([]);
    expect(res.json().has_more).toBe(false);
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

describe('POST /v1/jobs/report - Taxonomy & Trust Scoring', () => {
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

  it('flags job after 3 distinct reporter IPs and updates trust score', async () => {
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

    // Report 1
    await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.1' },
      payload: { job_id: job.id, reason: 'dead_link' },
    });

    // Report 2
    await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.2' },
      payload: { job_id: job.id, reason: 'already_closed' },
    });

    // Job should still be unflagged
    let currentJob = await DB.prepare('SELECT is_flagged FROM jobs WHERE id = ?')
      .bind(job.id)
      .first<any>();
    expect(currentJob.is_flagged).toBe(false);

    // Report 3 (Hits threshold)
    const res3 = await app.inject({
      method: 'POST',
      url: '/v1/jobs/report',
      headers: { 'x-trusted-client-ip': '192.168.1.3' },
      payload: { job_id: job.id, reason: 'dead_link' },
    });
    expect(res3.json().job_flagged).toBe(true);

    currentJob = await DB.prepare('SELECT is_flagged FROM jobs WHERE id = ?')
      .bind(job.id)
      .first<any>();
    expect(currentJob.is_flagged).toBe(true);

    // Verify it is excluded from search feed
    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/jobs?company=Flag+Test+Co',
    });
    expect(searchRes.json().jobs.length).toBe(0);
  });
});

