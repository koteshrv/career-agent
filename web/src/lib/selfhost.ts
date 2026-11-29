/**
 * Self-hosted API (/v1/selfhost/*, contract: SELFHOST_CONTRACT.md section 4). Only the self-hosted build calls it.
 * `selfhost()` is swappable (setSelfhostClient) so the mock layer (VITE_SAAS_MOCK=1) can stand in for a server.
 */
import { ApiError, call } from './saas/client';
import type { AiKind } from './selfhostAi';
import type { CrawlProgress } from './crawlProgress';
import type { EmbedTestResult, EnrichmentInput, EnrichmentSettings, EnrichStatus } from './enrichment';
export type { AiKind, CrawlProgress, EnrichStatus };

export interface AiConfig { kind: AiKind; base_url: string | null; model: string | null; has_key: boolean }
export interface AiInput { kind: AiKind; base_url?: string; model?: string; api_key?: string }
export interface AiTestResult { ok: boolean; ms?: number; error?: string }
/** GET/POST /v1/selfhost/ai/bridge: the CLI bridge on this computer (the API probes a fixed address). */
export interface BridgeProbe { found: boolean; version: string | null; base_url: string; models: string[] | null; key_ok: boolean | null }

export type CrawlerState = 'idle' | 'running' | 'error';
export interface SelfhostStatus {
  version: string;
  ai: { kind: AiKind; model: string | null; configured: boolean };
  crawler: {
    state: CrawlerState; last_run_at: string | null; next_run_at: string | null; boards_selected: number; jobs_active: number;
    /** Not in the contract's status yet; read when the API sends it. */ every_hours?: number;
    /** What a running crawl is doing (null when none; absent from an older API). */ progress?: CrawlProgress | null;
  };
  extension?: { token_hint?: string };
  /** Optional enrichment and embeddings (absent from an older API). */
  enrichment?: EnrichStatus;
}

export interface Board { id: string; company: string; provider: string; domain: string | null; country: string | null; url?: string; selected: boolean }
export interface BoardsPage { rows: Board[]; selected: number; total?: number; next_cursor?: string | null }
export interface BoardQuery { q?: string; country?: string; provider?: string; domain?: string; selected?: boolean; limit?: number; cursor?: string }
export interface BoardPreset { id: string; label: string; count: number }
export interface CrawlRun { id: string; started_at: string; finished_at: string | null; boards: number; jobs_seen: number; jobs_new: number; jobs_expired: number; errors: unknown[] }
export const SCHEDULE_HOURS = [0, 3, 6, 12, 24] as const;
export type ScheduleHours = (typeof SCHEDULE_HOURS)[number];

export interface SelfhostClient {
  /** POST /v1/selfhost/login: sets the session cookie. 401 when a SELFHOST_PASSWORD is set and `password` is missing or wrong. */
  login(password?: string): Promise<void>;
  status(): Promise<SelfhostStatus>;
  getAi(): Promise<AiConfig>;
  putAi(input: AiInput): Promise<AiConfig | void>;
  testAi(): Promise<AiTestResult>;
  /** `apiKey`: a key just pasted (else the server uses the saved bridge key, if any). */
  bridge(apiKey?: string): Promise<BridgeProbe>;
  getToken(): Promise<string>;
  rotateToken(): Promise<string>;
  boards(q?: BoardQuery): Promise<BoardsPage>;
  presets(): Promise<BoardPreset[]>;
  putBoards(change: { select?: string[]; unselect?: string[]; preset?: string }): Promise<void>;
  crawl(boardIds?: string[]): Promise<{ request_id: string }>;
  runs(): Promise<CrawlRun[]>;
  putSchedule(everyHours: ScheduleHours): Promise<void>;
  getEnrichment(): Promise<EnrichmentSettings>;
  /** Cookie only on the server (it can hold an embedding key). */
  putEnrichment(input: EnrichmentInput): Promise<EnrichmentSettings>;
  runEnrichment(): Promise<void>;
  testEmbeddings(): Promise<EmbedTestResult>;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });
const qs = (q: BoardQuery) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const tokenOf = (r: unknown) => (typeof r === 'string' ? r : (r as { token?: string } | null)?.token ?? '');

const http: SelfhostClient = {
  login: (password) => call('/v1/selfhost/login', { method: 'POST', ...json(password ? { password } : {}) }),
  status: () => call('/v1/selfhost/status'),
  getAi: () => call('/v1/selfhost/ai'),
  putAi: (input) => call('/v1/selfhost/ai', { method: 'PUT', ...json(input) }),
  testAi: () => call('/v1/selfhost/ai/test', { method: 'POST' }),
  bridge: (apiKey) => (apiKey ? call('/v1/selfhost/ai/bridge', { method: 'POST', ...json({ api_key: apiKey }) }) : call('/v1/selfhost/ai/bridge')),
  getToken: () => call<unknown>('/v1/selfhost/token').then(tokenOf),
  rotateToken: () => call<unknown>('/v1/selfhost/token/rotate', { method: 'POST' }).then(tokenOf),
  boards: (q = {}) => call<BoardsPage | Board[]>(`/v1/selfhost/boards${qs(q)}`).then((r) => (Array.isArray(r) ? { rows: r, selected: r.filter((b) => b.selected).length } : { ...r, rows: r.rows ?? [] })),
  presets: () => call('/v1/selfhost/boards/presets'),
  putBoards: (change) => call('/v1/selfhost/boards', { method: 'PUT', ...json(change) }),
  crawl: (boardIds) => call('/v1/selfhost/crawl', { method: 'POST', ...json(boardIds ? { board_ids: boardIds } : {}) }),
  runs: () => call('/v1/selfhost/crawl/runs'),
  putSchedule: (every_hours) => call('/v1/selfhost/schedule', { method: 'PUT', ...json({ every_hours }) }),
  getEnrichment: () => call('/v1/selfhost/enrichment'),
  putEnrichment: (input) => call('/v1/selfhost/enrichment', { method: 'PUT', ...json(input) }),
  runEnrichment: () => call('/v1/selfhost/enrichment/run', { method: 'POST' }),
  testEmbeddings: () => call('/v1/selfhost/embeddings/test', { method: 'POST' }),
};

let client: SelfhostClient = http;
export const selfhost = () => client;
export const setSelfhostClient = (c: SelfhostClient) => { client = c; };

/** The server has nothing yet: no AI, no boards, no jobs. The setup wizard is for this state. */
export const needsSetup = (s: SelfhostStatus) => !s.ai.configured && s.crawler.boards_selected === 0 && s.crawler.jobs_active === 0;

export const isAuthError = (e: unknown) => e instanceof ApiError && e.status === 401;

/** The crawl is on its way: queued by the API or running in the crawler. */
export const crawling = (s: SelfhostStatus | undefined) => s?.crawler.state === 'running';
