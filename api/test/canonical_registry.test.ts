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

describe('POST /v1/jobs - Ingestion & Upsert Consensus', () => {
  it('accepts legacy jobs and auto-computes canonical fingerprint', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Stripe',
            title: 'Staff Engineer',
            url: 'https://boards.greenhouse.io/stripe/jobs/9991',
            location: 'Remote',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.jobs_accepted).toBe(1);

    const saved = await DB.prepare('SELECT * FROM jobs WHERE company = ?')
      .bind('Stripe')
      .first<any>();
    expect(saved).not.toBeNull();
    expect(saved.job_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.verification_count).toBe(1);
    expect(saved.ats_provider).toBe('greenhouse');
  });

  it('accepts enriched jobs with structured metadata, raw description, and provenance', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      headers: {
        'x-node-id': '33333333-3333-4333-8333-333333333333',
        'x-app-type': 'docker',
        'x-app-version': '1.4.2',
        'cf-ipcountry': 'US',
      },
      payload: {
        jobs: [
          {
            company: 'Figma',
            title: 'Frontend Engineer',
            url: 'https://jobs.lever.co/figma/abc123',
            apply_url: 'https://jobs.lever.co/figma/abc123/apply',
            ats_provider: 'lever',
            external_job_id: 'abc123',
            workplace_type: 'remote',
            country_code: 'US',
            employment_type: 'full_time',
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

    expect(res.statusCode).toBe(200);
    expect(res.json().jobs_accepted).toBe(1);

    // Verify client node recorded
    const node = await DB.prepare('SELECT * FROM client_nodes WHERE node_id = ?')
      .bind('33333333-3333-4333-8333-333333333333')
      .first<any>();
    expect(node).not.toBeNull();
    expect(node.app_type).toBe('docker');
    expect(node.total_jobs_pushed).toBe(1);

    // Verify job attributes
    const saved = await DB.prepare('SELECT * FROM jobs WHERE company = ?')
      .bind('Figma')
      .first<any>();
    expect(saved.workplace_type).toBe('remote');
    expect(saved.country_code).toBe('US');
    expect(saved.structured_metadata.tech_stack).toEqual(['TypeScript', 'WebGL', 'React']);
    expect(saved.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('performs consensus upsert: increments verification_count and merges metadata', async () => {
    const jobUrl = 'https://jobs.lever.co/figma/consensus-test';
    const jobTitle = 'Infrastructure Engineer';

    // First push: minimal metadata
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Figma',
            title: jobTitle,
            url: jobUrl,
          },
        ],
      },
    });

    // Second push: enriched metadata for same posting
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Figma',
            title: jobTitle,
            url: jobUrl,
            raw_description: 'Manage Kubernetes clusters across multi-cloud regions.',
            structured_metadata: {
              tech_stack: ['Kubernetes', 'Terraform', 'Go'],
            },
          },
        ],
      },
    });

    const saved = await DB.prepare('SELECT * FROM jobs WHERE url = ?')
      .bind(jobUrl)
      .first<any>();

    expect(saved.verification_count).toBe(2);
    expect(saved.raw_description).toBe('Manage Kubernetes clusters across multi-cloud regions.');
    expect(saved.structured_metadata.tech_stack).toEqual(['Kubernetes', 'Terraform', 'Go']);
  });

  it('skips jobs with raw description exceeding 64 KB cap', async () => {
    const hugeDescription = 'A'.repeat(70 * 1024); // 70 KB
    const res = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Acme',
            title: 'Engineer',
            url: 'https://boards.greenhouse.io/acme/jobs/1',
            raw_description: hugeDescription,
          },
        ],
      },
    });

    expect(res.statusCode).toBe(400); // All jobs invalid
  });
});

describe('POST /v1/jobs/check - Bulk Fingerprint Lookup', () => {
  it('correctly partitions indexed jobs from missing fingerprints', async () => {
    // Ingest one job
    const pushRes = await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Stripe',
            title: 'Product Engineer',
            url: 'https://boards.greenhouse.io/stripe/jobs/check-test',
            workplace_type: 'remote',
            structured_metadata: { seniority: 'Lead' },
          },
        ],
      },
    });
    expect(pushRes.statusCode).toBe(200);

    const saved = await DB.prepare('SELECT job_fingerprint FROM jobs WHERE company = ?')
      .bind('Stripe')
      .first<any>();
    const existingFp = saved.job_fingerprint;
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
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      payload: {
        jobs: [
          {
            company: 'Remote Co',
            title: 'Backend Dev',
            url: 'https://boards.greenhouse.io/remoteco/jobs/1',
            workplace_type: 'remote',
            country_code: 'US',
            ats_provider: 'greenhouse',
          },
          {
            company: 'Onsite Co',
            title: 'Backend Dev',
            url: 'https://jobs.lever.co/onsiteco/jobs/2',
            workplace_type: 'onsite',
            country_code: 'IN',
            ats_provider: 'lever',
          },
        ],
      },
    });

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
    const uploaderNodeId = '66666666-6666-4666-8666-666666666666';
    // Ingest job
    await app.inject({
      method: 'POST',
      url: '/v1/jobs',
      headers: {
        'x-node-id': uploaderNodeId,
        'x-trusted-client-ip': '10.0.0.1',
      },
      payload: {
        jobs: [
          {
            company: 'Flag Test Co',
            title: 'Dead Job',
            url: 'https://boards.greenhouse.io/flagtest/jobs/1',
          },
        ],
      },
    });

    const job = await DB.prepare('SELECT id FROM jobs WHERE company = ?')
      .bind('Flag Test Co')
      .first<any>();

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

