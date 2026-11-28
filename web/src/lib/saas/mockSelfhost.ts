/**
 * Mock of /v1/selfhost/* for VITE_SAAS_MOCK=1 builds (develop the self-host screens with no server).
 * State lives in localStorage so it survives reloads. A crawl "runs" for CRAWL_MS and then lands a run row.
 * Set localStorage `careeragent-selfhost-mock-password` to 1 to get 401 from login until the password is `hunter2`.
 */
import { ApiError } from './client';
import { ENRICH_DEFAULTS, type EmbedConfig, type EnrichConfig, type EnrichStatus } from '../enrichment';
import type { AiConfig, Board, BoardPreset, BoardQuery, BoardsPage, CrawlProgress, CrawlRun, SelfhostClient, SelfhostStatus } from '../selfhost';

const KEY = 'careeragent-selfhost-mock';
const CRAWL_MS = 14_000;
const FIRST = ['Acme', 'Northwind', 'Globex', 'Initech', 'Umbrella', 'Hooli', 'Stark', 'Wayne', 'Wonka', 'Soylent', 'Tyrell', 'Cyberdyne', 'Aperture', 'Massive', 'Vandelay', 'Pied Piper', 'Dunder', 'Oscorp', 'Gringotts', 'Monarch'];
const PROVIDERS = ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters'];
const COUNTRIES = ['IN', 'IN', 'US', 'GB', 'DE', 'SG'];
const PRESETS: { id: string; label: string; test: (b: Board, i: number) => boolean }[] = [
  { id: 'india-gccs', label: 'India GCCs', test: (b) => b.country === 'IN' },
  { id: 'product-startups', label: 'Product & startups', test: (_b, i) => i % 3 === 0 },
  { id: 'it-services', label: 'IT services', test: (_b, i) => i % 7 === 1 },
  { id: 'bfsi', label: 'BFSI', test: (_b, i) => i % 5 === 2 },
  { id: 'remote-first', label: 'Remote-first', test: (b) => b.provider === 'ashby' || b.provider === 'lever' },
];
const CATALOG: Board[] = Array.from({ length: 120 }, (_, i) => {
  const company = `${FIRST[i % FIRST.length]}${i >= FIRST.length ? ` ${Math.floor(i / FIRST.length) + 1}` : ''}`;
  const slug = company.toLowerCase().replace(/\s+/g, '');
  return { id: `b${i}`, company, provider: PROVIDERS[i % PROVIDERS.length], domain: `${slug}.example`, country: COUNTRIES[i % COUNTRIES.length], url: `https://${slug}.example/careers`, selected: false };
});

interface State { enrich?: EnrichConfig; embed?: EmbedConfig; enrichStart?: number | null; enrichedTotal?: number; ai: AiConfig; selected: string[]; every: number; token: string; crawlStart: number | null; crawlBoards: number; runs: CrawlRun[]; jobs: number; lastRun: string | null }
const fresh = (): State => ({ ai: { kind: 'none', base_url: null, model: null, has_key: false }, selected: [], every: 12, token: newToken(), crawlStart: null, crawlBoards: 0, runs: [], jobs: 0, lastRun: null });
const newToken = () => `cas_${Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
const load = (): State => { try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) return { ...fresh(), ...s }; } catch { /* fresh */ } return fresh(); };
const save = (s: State) => localStorage.setItem(KEY, JSON.stringify(s));
const delay = <T,>(v: T, ms = 250) => new Promise<T>((r) => setTimeout(() => r(v), ms));

/** Lands a finished crawl as a run row, once. */
function settle(s: State): State {
  if (s.crawlStart === null || Date.now() - s.crawlStart < CRAWL_MS) return s;
  const seen = s.crawlBoards * 37;
  const finished = new Date(s.crawlStart + CRAWL_MS).toISOString();
  s.runs = [{ id: `run${s.runs.length + 1}`, started_at: new Date(s.crawlStart).toISOString(), finished_at: finished, boards: s.crawlBoards, jobs_seen: seen, jobs_new: seen, jobs_expired: 0, errors: s.crawlBoards > 3 ? [{ board: 'b0', company: 'Acme', error: 'HTTP 429 Too Many Requests' }] : [] }, ...s.runs].slice(0, 20);
  s.jobs += seen;
  s.lastRun = finished;
  s.crawlStart = null;
  save(s);
  return s;
}

/** What the crawler would report CRAWL_MS into a run (selfhost_state.crawl_progress through the status route). */
function mockProgress(s: State): CrawlProgress {
  const t = Date.now() - s.crawlStart!;
  const total = s.crawlBoards;
  const done = Math.min(total, Math.floor((t / CRAWL_MS) * total));
  const at = (ms: number) => new Date(s.crawlStart! + ms).toISOString();
  const boards = s.selected.map((id) => CATALOG.find((b) => b.id === id)).filter((b): b is Board => !!b);
  const cur = boards[done];
  const phase = t < 1500 ? 'queued' as const : (t / 1000) % 3 < 2 ? 'fetching_listings' as const : 'fetching_descriptions' as const;
  return {
    phase, run_id: null, started_at: at(0), updated_at: new Date().toISOString(), boards_total: total, boards_done: done,
    current: cur && phase !== 'queued' ? [{ company: cur.company, provider: cur.provider, phase, since: at(Math.floor(t / 1000) * 1000 - 1200), jobs: 37, pages_done: phase === 'fetching_descriptions' ? 4 : null, pages_total: phase === 'fetching_descriptions' ? 12 : null }] : [],
    jobs_seen: done * 37, jobs_new: done * 30, jobs_expired: 0, errors: done > 3 ? 1 : 0,
    events: boards.slice(0, done).slice(-10).map((b, i) => ({ at: at((i + 1) * (CRAWL_MS / Math.max(1, total))), text: `Fetched 37 jobs from ${b.company}` })),
  };
}

const ENRICH_MS = 10_000;
const embedDefaults = (): EmbedConfig => ({ enabled: false, kind: 'same', base_url: null, model: '', has_key: false, dims: 768 });
/** Enrichment of the mock: a run takes ENRICH_MS and enriches up to one batch of the jobs the crawls landed. */
function mockEnrich(s: State): EnrichStatus {
  const cfg = s.enrich ?? ENRICH_DEFAULTS;
  const left = Math.max(0, s.jobs - (s.enrichedTotal ?? 0));
  const running = s.enrichStart != null && Date.now() - s.enrichStart < ENRICH_MS;
  if (s.enrichStart != null && !running) { s.enrichedTotal = (s.enrichedTotal ?? 0) + Math.min(left, cfg.batch_size); s.enrichStart = null; save(s); }
  const total = Math.min(left, cfg.batch_size);
  const done = running ? Math.floor(((Date.now() - s.enrichStart!) / ENRICH_MS) * total) : 0;
  return {
    enabled: cfg.enabled, daily_cap: cfg.daily_cap, batch_size: cfg.batch_size, scope: cfg.scope,
    pending: cfg.enabled ? Math.max(0, s.jobs - (s.enrichedTotal ?? 0) - done) : s.jobs, done_today: (s.enrichedTotal ?? 0) + done, needs_roles: false,
    embed_enabled: !!s.embed?.enabled, embed_pending: s.embed?.enabled ? 0 : null, problem: null,
    progress: running ? { phase: 'enriching', started_at: new Date(s.enrichStart!).toISOString(), done, total, tokens_in: done * 3400, tokens_out: done * 380, backoff_until: null, errors: [] } : null,
  };
}

const matches = (b: Board, q: BoardQuery, sel: Set<string>) =>
  (!q.q || `${b.company} ${b.domain}`.toLowerCase().includes(q.q.toLowerCase()))
  && (!q.country || b.country === q.country) && (!q.provider || b.provider === q.provider) && (!q.domain || b.domain === q.domain)
  && (q.selected === undefined || sel.has(b.id) === q.selected);

export const mockSelfhost: SelfhostClient = {
  login: async (password) => {
    if (localStorage.getItem('careeragent-selfhost-mock-password') === '1' && password !== 'hunter2') throw new ApiError(401, 'Wrong password.');
    return delay(undefined, 80);
  },
  status: () => {
    const s = settle(load());
    const running = s.crawlStart !== null;
    const st: SelfhostStatus = {
      version: '1.0.0-mock',
      ai: { kind: s.ai.kind, model: s.ai.model, configured: s.ai.kind !== 'none' },
      crawler: { state: running ? 'running' : 'idle', progress: running ? mockProgress(s) : null, last_run_at: s.lastRun, next_run_at: s.every && s.lastRun ? new Date(Date.parse(s.lastRun) + s.every * 3600_000).toISOString() : null, boards_selected: s.selected.length, jobs_active: s.jobs },
      extension: { token_hint: `${s.token.slice(0, 6)}…${s.token.slice(-2)}` },
      enrichment: mockEnrich(s),
    };
    return delay(st, 120);
  },
  getAi: () => delay(load().ai, 100),
  // localStorage careeragent-selfhost-mock-bridge=1: a bridge is running (key "cab_mockmockmock" matches it).
  bridge: (apiKey) => {
    const on = localStorage.getItem('careeragent-selfhost-mock-bridge') === '1';
    const key = apiKey ?? (load().ai.has_key ? 'cab_mockmockmock' : undefined);
    return delay({ found: on, version: on ? '0.1.0' : null, base_url: 'http://host.docker.internal:8765/v1',
      models: on && key === 'cab_mockmockmock' ? ['claude-cli', 'agy-cli'] : null, key_ok: on && key ? key === 'cab_mockmockmock' : null }, 150);
  },
  putAi: (input) => {
    const s = load();
    s.ai = { kind: input.kind, base_url: input.kind === 'openai_compat' ? input.base_url ?? null : null, model: input.kind === 'none' ? null : input.model ?? null, has_key: input.api_key ? true : input.kind === 'none' ? false : s.ai.has_key };
    save(s);
    return delay(s.ai);
  },
  testAi: () => {
    const s = load();
    if (s.ai.kind === 'none') return delay({ ok: false, error: 'No AI provider is set.' }, 300);
    if (s.ai.kind === 'openai_compat' && /fail/.test(s.ai.base_url ?? '')) return delay({ ok: false, error: 'connect ECONNREFUSED 127.0.0.1:11434' }, 900);
    return delay({ ok: true, ms: 640 }, 900);
  },
  getToken: () => delay(load().token, 80),
  rotateToken: () => { const s = load(); s.token = newToken(); save(s); return delay(s.token); },
  boards: (q = {}) => {
    const s = load();
    const sel = new Set(s.selected);
    const all = CATALOG.filter((b) => matches(b, q, sel));
    const start = q.cursor ? Number(q.cursor) : 0;
    const limit = q.limit ?? 50;
    const page: BoardsPage = { rows: all.slice(start, start + limit).map((b) => ({ ...b, selected: sel.has(b.id) })), selected: s.selected.length, total: all.length, next_cursor: start + limit < all.length ? String(start + limit) : null };
    return delay(page, 150);
  },
  presets: () => {
    const out: BoardPreset[] = PRESETS.map((p) => ({ id: p.id, label: p.label, count: CATALOG.filter(p.test).length }));
    return delay(out, 100);
  },
  putBoards: ({ select, unselect, preset }) => {
    const s = load();
    const set = new Set(s.selected);
    select?.forEach((i) => set.add(i));
    unselect?.forEach((i) => set.delete(i));
    const p = PRESETS.find((x) => x.id === preset);
    if (p) CATALOG.forEach((b, i) => { if (p.test(b, i)) set.add(b.id); });
    s.selected = [...set];
    save(s);
    return delay(undefined, 150);
  },
  crawl: () => {
    const s = load();
    if (!s.selected.length) return Promise.reject(new ApiError(409, 'Pick at least one board first.'));
    s.crawlStart = Date.now();
    s.crawlBoards = s.selected.length;
    save(s);
    return delay({ request_id: 'req1' }, 150);
  },
  getEnrichment: () => { const s = load(); return delay({ enrich: s.enrich ?? ENRICH_DEFAULTS, embed: s.embed ?? embedDefaults(), status: mockEnrich(s) }, 120); },
  putEnrichment: (input) => {
    const s = load();
    if (input.enrich) s.enrich = { ...(s.enrich ?? ENRICH_DEFAULTS), ...input.enrich };
    if (input.embed) {
      const old = s.embed ?? embedDefaults();
      s.embed = { ...old, ...input.embed, base_url: input.embed.base_url ?? old.base_url, model: input.embed.model ?? old.model, has_key: Boolean(input.embed.api_key) || (old.has_key && (input.embed.kind ?? old.kind) === old.kind) };
    }
    if (s.enrich?.enabled && s.enrichStart == null) s.enrichStart = Date.now();
    save(s);
    return delay({ enrich: s.enrich ?? ENRICH_DEFAULTS, embed: s.embed ?? embedDefaults(), status: mockEnrich(s) }, 150);
  },
  runEnrichment: () => { const s = load(); if (s.enrichStart == null) s.enrichStart = Date.now(); save(s); return delay(undefined, 100); },
  testEmbeddings: () => { const s = load(); return delay(s.embed?.kind === 'same' && s.ai.kind === 'anthropic' ? { ok: false, ms: 4, error: 'Your AI provider (anthropic) has no embeddings endpoint.' } : { ok: true, ms: 85, model: s.embed?.kind === 'gemini' ? 'gemini-embedding-2' : `${s.embed?.kind ?? 'same'}:${s.embed?.model || 'nomic-embed-text'}`, dims: 768 }, 300); },
  runs: () => {
    const s = settle(load());
    if (s.crawlStart === null) return delay(s.runs, 120);
    const frac = Math.min(1, (Date.now() - s.crawlStart) / CRAWL_MS);
    const live: CrawlRun = { id: 'live', started_at: new Date(s.crawlStart).toISOString(), finished_at: null, boards: Math.round(s.crawlBoards * frac), jobs_seen: Math.round(s.crawlBoards * 37 * frac), jobs_new: 0, jobs_expired: 0, errors: [] };
    return delay([live, ...s.runs], 120);
  },
  putSchedule: (h) => { const s = load(); s.every = h; save(s); return delay(undefined, 120); },
};
