import { getMeiliConfig, type MeiliConfig } from './config';

export class MeiliSearchError extends Error {
  code: string;
  statusCode: number;

  constructor(message: string, code = 'search_unavailable', statusCode = 503) {
    super(message);
    this.name = 'MeiliSearchError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function isMeiliUnavailableError(err: unknown): boolean {
  if (err instanceof MeiliSearchError) return true;
  const e = err as { code?: unknown; name?: unknown; message?: unknown };
  return (
    e?.code === 'search_unavailable' ||
    e?.name === 'MeiliSearchError' ||
    /meili/i.test(String(e?.message ?? ''))
  );
}

export interface MeiliSearchParams {
  q?: string;
  filter?: string | string[];
  sort?: string[];
  limit?: number;
  offset?: number;
  attributesToRetrieve?: string[];
  matchingStrategy?: 'all' | 'last';
  facets?: string[];
  attributesToSearchOn?: string[];
  rankingScoreThreshold?: number;
}

export interface MeiliSearchResponse<T = { id: string }> {
  hits: T[];
  query: string;
  processingTimeMs: number;
  limit: number;
  offset: number;
  estimatedTotalHits?: number;
  totalHits?: number;
  facetDistribution?: Record<string, Record<string, number>>;
}

export interface MeiliTaskResponse {
  taskUid: number;
  indexUid?: string;
  status: string;
  type?: string;
  enqueuedAt?: string;
}

export interface MeiliStatsResponse {
  numberOfDocuments: number;
  isIndexing: boolean;
  fieldDistribution: Record<string, number>;
}

export interface MeiliTasksListResponse {
  results: Array<{ uid: number; indexUid?: string; status: string; type?: string }>;
  total: number;
  limit: number;
  from: number;
  next: number | null;
}

export class MeiliClient {
  readonly url: string;
  readonly key: string;
  readonly index: string;
  readonly defaultTimeoutMs: number;

  constructor(opts?: Partial<MeiliConfig> & { timeoutMs?: number }) {
    const cfg = getMeiliConfig();
    this.url = (opts?.url ?? cfg.url).replace(/\/+$/, '');
    this.key = opts?.key ?? cfg.key;
    this.index = opts?.index ?? cfg.index;
    this.defaultTimeoutMs = opts?.timeoutMs ?? 5000;
  }

  private async request<T>(
    path: string,
    options: RequestInit & { timeoutMs?: number } = {}
  ): Promise<T> {
    const { timeoutMs = this.defaultTimeoutMs, headers: customHeaders, ...init } = options;
    const url = `${this.url}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.key ? { Authorization: `Bearer ${this.key}` } : {}),
      ...(customHeaders as Record<string, string>),
    };

    try {
      const response = await fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        let errBody = '';
        try {
          errBody = await response.text();
        } catch {}
        throw new MeiliSearchError(
          `Meilisearch request failed (${response.status}): ${errBody.slice(0, 300)}`,
          'search_unavailable',
          response.status >= 500 ? 503 : response.status
        );
      }

      return (await response.json()) as T;
    } catch (err: any) {
      if (err instanceof MeiliSearchError) throw err;
      const isTimeout = err?.name === 'TimeoutError' || /timeout/i.test(err?.message || '');
      const msg = isTimeout
        ? `Meilisearch request timed out after ${timeoutMs}ms`
        : `Meilisearch connection error: ${err?.message || String(err)}`;
      throw new MeiliSearchError(msg, 'search_unavailable', 503);
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      const res = await this.request<{ status: string }>('/health', { method: 'GET', timeoutMs: 2000 });
      return res.status === 'available';
    } catch {
      return false;
    }
  }

  async search<T = { id: string }>(
    index = this.index,
    params: MeiliSearchParams = {}
  ): Promise<MeiliSearchResponse<T>> {
    const body: Record<string, unknown> = {
      q: params.q ?? '',
      matchingStrategy: params.matchingStrategy ?? 'last',
    };
    if (params.filter) body.filter = params.filter;
    if (params.sort && params.sort.length > 0) body.sort = params.sort;
    if (params.limit !== undefined) body.limit = params.limit;
    if (params.offset !== undefined) body.offset = params.offset;
    if (params.attributesToRetrieve) body.attributesToRetrieve = params.attributesToRetrieve;
    if (params.facets && params.facets.length > 0) body.facets = params.facets;
    if (params.attributesToSearchOn && params.attributesToSearchOn.length > 0) body.attributesToSearchOn = params.attributesToSearchOn;

    if (params.rankingScoreThreshold !== undefined) body.rankingScoreThreshold = params.rankingScoreThreshold;

    return this.request<MeiliSearchResponse<T>>(`/indexes/${encodeURIComponent(index)}/search`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  async addDocuments<T>(
    index = this.index,
    documents: T[],
    primaryKey = 'id'
  ): Promise<MeiliTaskResponse> {
    return this.request<MeiliTaskResponse>(
      `/indexes/${encodeURIComponent(index)}/documents?primaryKey=${encodeURIComponent(primaryKey)}`,
      {
        method: 'POST',
        body: JSON.stringify(documents),
      }
    );
  }

  async deleteDocuments(index = this.index, documentIds: string[]): Promise<MeiliTaskResponse> {
    return this.request<MeiliTaskResponse>(
      `/indexes/${encodeURIComponent(index)}/documents/delete-batch`,
      {
        method: 'POST',
        body: JSON.stringify(documentIds),
      }
    );
  }

  /** Page through document ids only (fields=id). */
  async listDocumentIds(index = this.index, offset: number, limit: number): Promise<string[]> {
    const r = await this.request<{ results: { id: string }[] }>(
      `/indexes/${encodeURIComponent(index)}/documents?fields=id&offset=${offset}&limit=${limit}`,
      { method: 'GET', timeoutMs: 30000 }
    );
    return r.results.map((d) => String(d.id));
  }

  async getSettings(index = this.index): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(`/indexes/${encodeURIComponent(index)}/settings`, {
      method: 'GET',
    });
  }

  async updateSettings(
    index = this.index,
    settings: Record<string, unknown>
  ): Promise<MeiliTaskResponse> {
    return this.request<MeiliTaskResponse>(`/indexes/${encodeURIComponent(index)}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(settings),
    });
  }

  async getStats(index = this.index): Promise<MeiliStatsResponse> {
    return this.request<MeiliStatsResponse>(`/indexes/${encodeURIComponent(index)}/stats`, {
      method: 'GET',
    });
  }

  async getEnqueuedTaskCount(): Promise<number> {
    try {
      const res = await this.request<MeiliTasksListResponse>('/tasks?statuses=enqueued&limit=1', {
        method: 'GET',
        timeoutMs: 3000,
      });
      return typeof res.total === 'number' ? res.total : res.results?.length ?? 0;
    } catch {
      return 0;
    }
  }

  async createIndexIfNotExists(index = this.index, primaryKey = 'id'): Promise<void> {
    try {
      await this.request('/indexes', {
        method: 'POST',
        body: JSON.stringify({ uid: index, primaryKey }),
      });
    } catch (err: any) {
      if (err?.statusCode === 409 || /already exists/i.test(err?.message ?? '')) {
        return;
      }
      throw err;
    }
  }
}

let defaultClient: MeiliClient | null = null;

export function getMeiliClient(): MeiliClient {
  if (!defaultClient) {
    defaultClient = new MeiliClient();
  }
  return defaultClient;
}

export function resetMeiliClient(): void {
  defaultClient = null;
}
