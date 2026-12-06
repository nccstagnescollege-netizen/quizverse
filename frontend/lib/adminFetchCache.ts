/**
 * Lightweight client-side GET cache & in-flight request deduplicator for Admin pages.
 *
 * Reduces repeated Render / PostgreSQL traffic when navigating across sidebar tabs
 * and clicking back between dashboards, academic hierarchy, and analytics views.
 * - Never caches non-GET or non-2xx responses.
 * - Keys by URL + token suffix so switching accounts never leaks cached data.
 * - Auto-evicts entries on mutations via `invalidateAdminCache(prefix)`.
 */

interface CacheEntry<T = any> {
  data: T;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 160;
const responseCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<any>>();

function getHeaderValue(headers: HeadersInit | undefined, name: string): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(name) || '';
  }
  if (Array.isArray(headers)) {
    const pair = headers.find(([k]) => k.toLowerCase() === target);
    return pair ? pair[1] : '';
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === 'string') {
      return v;
    }
  }
  return '';
}

function buildKey(url: string, headers?: HeadersInit): string {
  const auth = getHeaderValue(headers, 'Authorization');
  // Last 16 chars distinguish active admin sessions without storing full JWTs in map keys
  const authScope = auth ? auth.slice(-16) : 'anon';
  return `${authScope}::${url}`;
}

function setBoundedCache<T>(key: string, data: T, ttlMs: number): void {
  if (ttlMs <= 0) return;
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) {
      responseCache.delete(oldestKey);
    }
  }
  responseCache.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateAdminCache(urlSubstring?: string): void {
  if (!urlSubstring) {
    responseCache.clear();
    return;
  }
  const needle = urlSubstring.toLowerCase();
  Array.from(responseCache.keys()).forEach((key) => {
    if (key.toLowerCase().includes(needle)) {
      responseCache.delete(key);
    }
  });
}

export async function cachedAdminFetchJson<T = any>(
  url: string,
  options: {
    headers?: HeadersInit;
    ttlMs?: number;
    forceRefresh?: boolean;
    errorMessage?: string;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const ttlMs = options.ttlMs ?? 60_000;
  const cacheKey = buildKey(url, options.headers);

  if (!options.forceRefresh && ttlMs > 0) {
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as T;
    }
    if (cached) {
      responseCache.delete(cacheKey);
    }
  }

  if (!options.forceRefresh) {
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const reqPromise = (async () => {
    const res = await fetch(url, {
      headers: options.headers,
      signal: options.signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const msg =
        err.error?.message ||
        err.detail ||
        options.errorMessage ||
        `Request failed with status ${res.status}`;
      const error: any = new Error(msg);
      error.status = res.status;
      throw error;
    }
    const data = (await res.json()) as T;
    setBoundedCache(cacheKey, data, ttlMs);
    return data;
  })().finally(() => {
    inFlightRequests.delete(cacheKey);
  });

  if (!options.forceRefresh) {
    inFlightRequests.set(cacheKey, reqPromise);
  }

  return reqPromise;
}

/**
 * Convenience wrapper returning a Response-like `{ ok, status, json }` object so
 * existing `Promise.allSettled([...])` dashboard blocks can drop in seamlessly.
 */
export async function cachedAdminFetchLikeResponse<T = any>(
  url: string,
  options: {
    headers?: HeadersInit;
    ttlMs?: number;
    forceRefresh?: boolean;
  } = {}
): Promise<{ ok: boolean; status: number; json: () => Promise<T> }> {
  try {
    const data = await cachedAdminFetchJson<T>(url, options);
    return {
      ok: true,
      status: 200,
      json: async () => data,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: err?.status || 500,
      json: async () => ({ detail: err?.message } as any),
    };
  }
}
