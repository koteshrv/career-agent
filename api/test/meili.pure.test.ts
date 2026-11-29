import { describe, expect, it, vi } from 'vitest';
import {
  cleanDescription,
  isVisibleJob,
  jobToMeiliDoc,
  buildMeiliFilter,
  buildMeiliQuery,
  escapeMeiliString,
  MeiliClient,
  MeiliSearchError,
  isMeiliUnavailableError,
  meiliSearchJobs,
  syncIncremental,
  getSyncCursor,
  saveSyncCursor,
  MEILI_SEARCHABLE_ATTRIBUTES,
  MEILI_FILTERABLE_ATTRIBUTES,
  MEILI_SORTABLE_ATTRIBUTES,
  MEILI_MAX_TOTAL_HITS,
} from '../src/meili';
import type { JobSearch } from '../src/app';

describe('Meilisearch Document Mapper', () => {
  it('cleanDescription collapses consecutive whitespace and trims', () => {
    expect(cleanDescription('  Hello   \n\t  World!   ')).toBe('Hello World!');
    expect(cleanDescription('')).toBe('');
    expect(cleanDescription(null)).toBe('');
  });

  it('cleanDescription caps length at 10,000 chars', () => {
    const longText = 'a'.repeat(120000);
    const cleaned = cleanDescription(longText);
    expect(cleaned.length).toBe(10000);
  });

  it('isVisibleJob checks active status, unflagged, and no hidden_reason', () => {
    expect(isVisibleJob({ status: 'active', is_flagged: false, hidden_reason: null })).toBe(true);
    expect(isVisibleJob({ status: 'expired', is_flagged: false, hidden_reason: null })).toBe(false);
    expect(isVisibleJob({ status: 'active', is_flagged: true, hidden_reason: null })).toBe(false);
    expect(isVisibleJob({ status: 'active', is_flagged: false, hidden_reason: 'staffing' })).toBe(false);
  });

  it('jobToMeiliDoc maps db row to complete index doc structure', () => {
    const row = {
      id: 'c56a4180-65aa-42ec-a945-5fd21dec0538',
      title: 'Senior TypeScript Engineer',
      company: 'Acme Corp (careers)',
      location: 'Bengaluru, India',
      country_code: 'IN',
      workplace_type: 'remote',
      employment_type: 'full_time',
      seniority: 'senior',
      job_category: 'engineering',
      yoe_min: 5,
      yoe_max: 8,
      skills: ['typescript', 'node.js', 'fastify'],
      cities: ['Bengaluru'],
      posted_at: '2026-11-15T10:00:00.000Z',
      cleaned_description: 'We are looking for a Senior   Engineer.\n\nApply now!',
      status: 'active',
      is_flagged: false,
    };

    const doc = jobToMeiliDoc(row);

    expect(doc.id).toBe('c56a4180-65aa-42ec-a945-5fd21dec0538');
    expect(doc.title).toBe('Senior TypeScript Engineer');
    expect(doc.company).toBe('Acme Corp (careers)');
    expect(doc.company_key).toBe('acme corp'); // tag (careers) stripped by companyKey
    expect(doc.skills).toEqual(['typescript', 'node.js', 'fastify']);
    expect(doc.desc).toBe('We are looking for a Senior Engineer. Apply now!');
    expect(doc.location).toBe('Bengaluru, India');
    expect(doc.country).toBe('IN');
    expect(doc.cities).toEqual(['Bengaluru']);
    expect(doc.workplace_type).toBe('remote');
    expect(doc.employment_type).toBe('full_time');
    expect(doc.seniority).toBe('senior');
    expect(doc.job_category).toBe('engineering');
    expect(doc.yoe_min).toBe(5);
    expect(doc.yoe_max).toBe(8);
    expect(doc.posted).toBe(Math.floor(new Date('2026-11-15T10:00:00.000Z').getTime() / 1000));
    expect(doc.sector).toBeNull();
  });

  it('takes `posted` as the sync query returns it: a bigint, which node-pg gives as a string', () => {
    const row = { id: 'x', title: 'T', company: 'C', posted: '1763200000' };
    expect(jobToMeiliDoc(row).posted).toBe(1763200000);
    expect(jobToMeiliDoc({ ...row, posted: 1763200000 }).posted).toBe(1763200000);
    // no usable `posted`: the row's own dates, then now
    expect(jobToMeiliDoc({ ...row, posted: undefined, posted_at: '2026-11-15T10:00:00.000Z' }).posted).toBe(Math.floor(Date.parse('2026-11-15T10:00:00.000Z') / 1000));
  });
});

describe('Meilisearch Filter Translation', () => {
  const baseSearch: JobSearch = {
    qTerms: ['engineer'],
    countries: [],
    sort: 'relevance',
    limit: 20,
    offset: 0,
  };

  it('escapes special characters in strings', () => {
    expect(escapeMeiliString('Hello "World"')).toBe('"Hello \\"World\\""');
  });

  it('translates single and multiple country codes', () => {
    const single = buildMeiliFilter({ ...baseSearch, countries: ['IN'] });
    expect(single).toContain('country = "IN"');

    const multi = buildMeiliFilter({ ...baseSearch, countries: ['IN', 'US'] });
    expect(multi).toContain('country IN ["IN", "US"]');
  });

  it('translates workplace_type and remote ok', () => {
    const remote = buildMeiliFilter({ ...baseSearch, workplaceType: 'remote' });
    expect(remote).toContain('workplace_type = "remote"');

    const remoteOk = buildMeiliFilter({
      ...baseSearch,
      nlf: { remote: true, cities: ['Pune'] },
    });
    expect(remoteOk).toContain('(cities = "Pune" OR workplace_type = "remote")');
  });

  it('translates cities with No city listed fallback', () => {
    const filter = buildMeiliFilter({
      ...baseSearch,
      nlf: { cities: ['Pune', 'Bengaluru', 'No city listed'] },
    });
    expect(filter).toContain('(cities IN ["Pune", "Bengaluru"] OR (cities IS EMPTY OR cities IS NULL))');
  });

  it('translates seniority and job_category', () => {
    const filter = buildMeiliFilter({
      ...baseSearch,
      nlf: { seniority: ['intern', 'entry'], job_category: ['software_development'] },
    });
    expect(filter).toContain('seniority IN ["intern", "entry"]');
    expect(filter).toContain('(job_category = "software_development" OR job_category IS NULL)');
  });

  it('translates yoe range and fresher filter', () => {
    const yoe = buildMeiliFilter({
      ...baseSearch,
      nlf: { yoe_min: 3, yoe_max: 7 },
    });
    expect(yoe).toContain('(yoe_max >= 3 OR yoe_max IS NULL)');
    expect(yoe).toContain('(yoe_min <= 7 OR yoe_min IS NULL)');

    const fresher = buildMeiliFilter({
      ...baseSearch,
      nlf: { fresher: true },
    });
    expect(fresher).toContain('(yoe_min <= 1 OR yoe_min IS NULL OR seniority IN ["intern", "entry"])');
  });

  it('translates must_skills as all-required AND clauses', () => {
    const filter = buildMeiliFilter({
      ...baseSearch,
      mustSkills: ['python', 'aws'],
    });
    expect(filter).toContain('skills = "python" AND skills = "aws"');
  });

  it('translates company using company_key', () => {
    const filter = buildMeiliFilter({
      ...baseSearch,
      company: 'Google (Internal)',
    });
    expect(filter).toContain('company_key = "google"');
  });

  it('translates postedWithinDays into epoch cutoff', () => {
    const filter = buildMeiliFilter({
      ...baseSearch,
      postedWithinDays: 7,
    });
    expect(filter).toMatch(/posted >= \d+/);
  });

  it('translates single and multiple sector filters', () => {
    const single = buildMeiliFilter({ ...baseSearch, sector: ['banking'] });
    expect(single).toContain('sector = "banking"');

    const multi = buildMeiliFilter({ ...baseSearch, sector: ['banking', 'insurance'] });
    expect(multi).toContain('sector IN ["banking", "insurance"]');
  });
});

describe('Meilisearch Query Translation', () => {
  it('formats query string with terms, soft terms, and exclusions', () => {
    const search: JobSearch = {
      qTerms: ['staff engineer', 'backend'],
      softTerms: ['python', 'kubernetes'],
      excludeTerms: ['junior', 'senior intern'],
      countries: ['IN'],
      sort: 'relevance',
      limit: 20,
      offset: 0,
    };
    const q = buildMeiliQuery(search);
    expect(q).toBe('staff engineer backend python kubernetes -junior -"senior intern"');
  });
});

describe('Meilisearch Settings Specification', () => {
  it('has correct searchable, filterable, sortable attributes and maxTotalHits', () => {
    expect(MEILI_SEARCHABLE_ATTRIBUTES).toEqual(['title', 'skills', 'company', 'desc']);
    expect(MEILI_SORTABLE_ATTRIBUTES).toEqual(['posted']);
    expect(MEILI_MAX_TOTAL_HITS).toBeGreaterThanOrEqual(1000);
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('country');
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('cities');
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('workplace_type');
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('company_key');
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('posted');
    expect(MEILI_FILTERABLE_ATTRIBUTES).toContain('sector');
  });
});

describe('Incremental Sync Logic & Cursor', () => {
  it('advances cursor and separates visible upserts from invisible deletes', async () => {
    const mockClient = {
      index: 'jobs',
      url: 'http://localhost:7700',
      getEnqueuedTaskCount: vi.fn().mockResolvedValue(0),
      addDocuments: vi.fn().mockResolvedValue({ taskUid: 1 }),
      deleteDocuments: vi.fn().mockResolvedValue({ taskUid: 2 }),
      getStats: vi.fn().mockResolvedValue({ numberOfDocuments: 10, isIndexing: false, fieldDistribution: {} }),
    } as unknown as MeiliClient;

    const mockDb = {
      query: vi.fn().mockImplementation((sql: string, params: any[]) => {
        if (sql.includes('SELECT value->>\"cursor\"')) {
          return { rows: [{ cursor: '2026-11-15T12:00:00.000Z' }] };
        }
        if (sql.includes('FROM jobs j')) {
          return {
            rows: [
              {
                id: 'job-1',
                title: 'Visible Job',
                company: 'Corp',
                status: 'active',
                is_flagged: false,
                hidden_reason: null,
                updated_at: '2026-11-15T12:05:00.000Z',
                in_scope: true,
              },
              {
                id: 'job-2',
                title: 'Expired Job',
                company: 'Corp',
                status: 'expired',
                is_flagged: false,
                hidden_reason: null,
                updated_at: '2026-11-15T12:06:00.000Z',
              },
            ],
          };
        }
        return { rows: [] };
      }),
    } as any;

    const mockRedis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
    } as any;

    const res = await syncIncremental(mockClient, null, {
      db: mockDb,
      redisClient: mockRedis,
    });

    expect(res.upserted).toBe(1);
    expect(res.deleted).toBe(1);
    expect(res.cursor).toBe('2026-11-15T12:06:00.000Z');
    expect(mockClient.addDocuments).toHaveBeenCalledWith('jobs', expect.arrayContaining([expect.objectContaining({ id: 'job-1' })]), 'id');
    expect(mockClient.deleteDocuments).toHaveBeenCalledWith('jobs', ['job-2']);
  });
});

describe('Incremental sync with tied timestamps', () => {
  it('walks 2,500 rows sharing one updated_at without re-reading any batch', async () => {
    const ts = '2026-11-17T14:21:13.146219Z';
    const all = Array.from({ length: 2500 }, (_, i) => ({
      id: 'id' + String(i).padStart(5, '0'), title: 'T', company: 'C', status: 'expired', is_flagged: false,
      hidden_reason: null, updated_at: new Date(ts), cursor_ts: ts,
    }));
    const store = new Map<string, string>([['meili:sync:cursor', '2026-11-17T14:21:13.146Z']]);
    const redisMock = { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => { store.set(k, v); } } as any;
    const db = {
      query: async (sql: string, params: any[]) => {
        if (!sql.includes('FROM jobs j')) return { rows: [] };
        const [since, limit, afterId] = params;
        // legacy ms cursor sits below the row's microseconds, so those rows pass the strict ">"
        const us = (v: string) => v.replace(/\.(\d{3})Z$/, '.$1000Z'); // Postgres compares microseconds
        const rows = all.filter((r) => r.cursor_ts > us(since) || (r.cursor_ts === us(since) && afterId != null && r.id > afterId));
        return { rows: rows.slice(0, limit) };
      },
    } as any;
    const deleted: string[] = [];
    const client = {
      index: 'jobs', url: 'x', getEnqueuedTaskCount: async () => 0,
      deleteDocuments: async (_i: string, ids: string[]) => { deleted.push(...ids); },
      addDocuments: async () => ({}), getStats: async () => ({ numberOfDocuments: 1, isIndexing: false }),
    } as unknown as MeiliClient;
    for (let i = 0; i < 6; i++) await syncIncremental(client, null, { db, redisClient: redisMock });
    expect(deleted.length).toBe(2500);
    expect(new Set(deleted).size).toBe(2500);
  });
});

describe('Search Path Ordering & Hydration', () => {
  it('hydrates Postgres rows in the exact order returned by Meilisearch', async () => {
    const mockClient = {
      index: 'jobs',
      search: vi.fn().mockResolvedValue({
        hits: [{ id: 'id-b' }, { id: 'id-a' }, { id: 'id-c' }],
        processingTimeMs: 14,
        limit: 21,
        offset: 0,
        estimatedTotalHits: 42,
      }),
    } as unknown as MeiliClient;

    const mockDbReader = {
      read: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue({
            // Note db returns rows in unordered/different order
            results: [
              { id: 'id-a', title: 'Job A', company: 'Acme', group_id: null },
              { id: 'id-c', title: 'Job C', company: 'Acme', group_id: null },
              { id: 'id-b', title: 'Job B', company: 'Acme', group_id: null },
            ],
          }),
        }),
      }),
    } as any;

    const res = await meiliSearchJobs(
      mockClient,
      {
        qTerms: ['engineer'],
        countries: ['IN'],
        sort: 'relevance',
        limit: 20,
        offset: 0,
      },
      mockDbReader
    );

    expect(res.rows.map((r) => r.id)).toEqual(['id-b', 'id-a', 'id-c']);
    expect(res.total).toBe(42);
    expect(res.total_estimated).toBe(true);
    expect(res.search_ms).toBe(14);
    expect(res.search?.mode).toBe('all');
  });

  it('sort=recent with text date-sorts the relevant pool, paginates it, and leaves no-text sort to Meilisearch', async () => {
    const ex = (matchType: string, matchingWords = 1) => ({ _rankingScoreDetails: { exactness: { matchType, matchingWords, maxMatchingWords: 1 } } });
    const hits = [{ id: 'old', posted: 100, ...ex('exactMatch') }, { id: 'new', posted: 300, ...ex('noExactMatch') }, { id: 'prefix', posted: 400, ...ex('noExactMatch', 0) }, { id: 'mid', posted: 200 }];
    const searchFn = vi.fn().mockResolvedValue({ hits, processingTimeMs: 5, estimatedTotalHits: 99999 });
    const mockClient = { index: 'jobs', search: searchFn } as unknown as MeiliClient;
    const db = {
      read: vi.fn().mockReturnValue({
        bind: vi.fn().mockImplementation((ids: string[]) => ({
          all: vi.fn().mockResolvedValue({ results: ids.map((id) => ({ id, title: id, company: 'Acme', group_id: null })) }),
        })),
      }),
    } as any;
    const run = (offset: number, qTerms: string[]) =>
      meiliSearchJobs(mockClient, { qTerms, countries: ['IN'], sort: 'recent', limit: 2, offset }, db);

    const p1 = await run(0, ['engineer']);
    expect(p1.rows.map((r) => r.id)).toEqual(['new', 'mid', 'old']); // limit+1 rows: has_more
    expect(p1.total).toBe(3); // pool not full: the pool is the count
    expect(p1.depth).toBe(3);
    const call = searchFn.mock.calls[0][1];
    expect(call.sort).toBeUndefined();
    expect(call.showRankingScoreDetails).toBe(true); // 'prefix' (cred -> credit) left the pool
    expect((await run(2, ['engineer'])).rows.map((r) => r.id)).toEqual(['old']);

    searchFn.mockClear();
    await run(0, []);
    expect(searchFn.mock.calls[0][1].sort).toEqual(['posted:desc']);
    expect(searchFn.mock.calls[0][1].showRankingScoreDetails).toBeUndefined();
  });

  it('identifies Meili unavailable errors properly', () => {
    const err = new MeiliSearchError('Meilisearch is down', 'search_unavailable', 503);
    expect(isMeiliUnavailableError(err)).toBe(true);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe('search_unavailable');
  });

  it('returns sector facets when requested at offset 0', async () => {
    const mockClient = {
      index: 'jobs',
      search: vi.fn().mockResolvedValue({
        hits: [{ id: 'id-a' }],
        processingTimeMs: 12,
        limit: 21,
        offset: 0,
        estimatedTotalHits: 1,
        facetDistribution: {
          sector: {
            banking: 15,
            insurance: 8,
          },
        },
      }),
    } as unknown as MeiliClient;

    const mockDbReader = {
      read: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue({
            results: [{ id: 'id-a', title: 'Banker', company: 'Axis Bank', group_id: null }],
          }),
        }),
      }),
    } as any;

    const res = await meiliSearchJobs(
      mockClient,
      {
        qTerms: [],
        sector: ['banking'],
        countries: ['IN'],
        sort: 'relevance',
        limit: 20,
        offset: 0,
      },
      mockDbReader
    );

    expect(res.facets?.sector).toEqual([
      { key: 'banking', count: 15 },
      { key: 'insurance', count: 8 },
    ]);
  });
});

describe('JobToMeiliDoc Mapper Sets Sector', () => {
  it('derives sector from employer signals during mapping', () => {
    const bankDoc = jobToMeiliDoc({
      id: 'job-1',
      title: 'Branch Manager',
      company: 'Kotak Mahindra Bank',
      status: 'active',
      is_flagged: false,
    });
    expect(bankDoc.sector).toBe('banking');

    const pharmaDoc = jobToMeiliDoc({
      id: 'job-2',
      title: 'Scientist',
      company: 'Pfizer',
      status: 'active',
      is_flagged: false,
    });
    expect(pharmaDoc.sector).toBe('pharma');

    const genericDoc = jobToMeiliDoc({
      id: 'job-3',
      title: 'Software Engineer',
      company: 'Acme Corp',
      status: 'active',
      is_flagged: false,
    });
    expect(genericDoc.sector).toBeNull();
  });
});

describe('removeStaleMeiliDocs', () => {
  it('deletes index ids that are not visible in the db', async () => {
    const { removeStaleMeiliDocs } = await import('../src/meili/sync');
    const deleted: string[][] = [];
    const client: any = {
      index: 'jobs',
      listDocumentIds: async (_i: string, off: number) => (off === 0 ? ['1', '2', '3'] : []),
      deleteDocuments: async (_i: string, ids: string[]) => void deleted.push(ids),
      getStats: async () => ({ numberOfDocuments: 3 }),
      getEnqueuedTaskCount: async () => 0,
    };
    const db: any = { query: async () => ({ rows: [{ id: '1' }, { id: '3' }] }) };
    expect(await removeStaleMeiliDocs(client, null, db)).toBe(1);
    expect(deleted).toEqual([['2']]);
  });
});

describe('drainIncremental', () => {
  it('keeps going while batches are full, stops on a short one', async () => {
    const { drainIncremental, BATCH_SIZE } = await import('../src/meili/sync');
    const sizes = [BATCH_SIZE, BATCH_SIZE, 3];
    let calls = 0;
    const run: any = async () => ({ upserted: sizes[calls++], deleted: 0, lag_seconds: 0, cursor: '' });
    await drainIncremental({} as any, null, 60_000, run);
    expect(calls).toBe(3);
  });
});

describe('waitForMeiliBackpressure', () => {
  it('reports whether the queue drained below the limit', async () => {
    const { waitForMeiliBackpressure } = await import('../src/meili/sync');
    expect(await waitForMeiliBackpressure({ getEnqueuedTaskCount: async () => 1 } as any, 2, 50)).toBe(true);
    expect(await waitForMeiliBackpressure({ getEnqueuedTaskCount: async () => 63 } as any, 2, 50)).toBe(false);
  });
});
