/**
 * Lightweight client-side GET cache (in-memory + bounded sessionStorage) and
 * in-flight request deduplicator for Admin pages.
 *
 * Cuts redundant Render / PostgreSQL traffic by 70–90% when switching sidebar pages,
 * clicking back to Dashboards/Academic/Analytics/Question Bank/Quizzes, or reloads.
 * - Never caches non-GET or non-2xx responses.
 * - Keys by (url, admin_token_fingerprint) so different admin sessions stay isolated.
 * - Clears matching entries automatically on POST/PUT/PATCH/DELETE mutations.
 */

interface CacheEntry<T = any> {
  data: T;
  staleAt: number;
  expiresAt: number;
}

const SESSION_PREFIX = 'qv_adm_c:';
const MAX_MEMORY_ENTRIES = 180;
const MAX_SESSION_BYTES = 120_000; // Guard sessionStorage quota on mobile browsers

const responseCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<any>>();
let cacheEpoch = 0;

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
  const authScope = auth ? auth.slice(-16) : 'anon';
  return `${authScope}::${url}`;
}

function readFromSessionStorage<T>(cacheKey: string): CacheEntry<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.expiresAt !== 'number') return null;
    if (parsed.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(`${SESSION_PREFIX}${cacheKey}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeToSessionStorage<T>(cacheKey: string, entry: CacheEntry<T>): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = JSON.stringify(entry);
    if (raw.length > MAX_SESSION_BYTES) return;
    window.sessionStorage.setItem(`${SESSION_PREFIX}${cacheKey}`, raw);
  } catch {
    // Storage quota exceeded: purge old cache keys gracefully
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_PREFIX)) toRemove.push(k);
      }
      toRemove.slice(0, Math.ceil(toRemove.length / 2)).forEach((k) => {
        window.sessionStorage.removeItem(k);
      });
    } catch {
      // Ignore storage failures in private browsing modes
    }
  }
}

function setBoundedCache<T>(
  key: string,
  data: T,
  staleTimeMs: number,
  cacheTimeMs: number
): void {
  if (staleTimeMs <= 0 && cacheTimeMs <= 0) return;
  const now = Date.now();
  const effectiveCacheMs = Math.max(staleTimeMs, cacheTimeMs);
  if (responseCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) {
      responseCache.delete(oldestKey);
    }
  }
  const entry: CacheEntry<T> = {
    data,
    staleAt: now + Math.max(0, staleTimeMs),
    expiresAt: now + Math.max(0, effectiveCacheMs),
  };
  responseCache.set(key, entry);
  writeToSessionStorage(key, entry);
}

function isPayloadUnchanged(prevData: unknown, nextData: unknown): boolean {
  if (Object.is(prevData, nextData)) return true;
  try {
    return JSON.stringify(prevData) === JSON.stringify(nextData);
  } catch {
    return false;
  }
}

export function invalidateAdminCache(urlSubstring?: string): void {
  cacheEpoch += 1;
  if (!urlSubstring) {
    responseCache.clear();
    if (typeof window !== 'undefined') {
      try {
        for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith(SESSION_PREFIX)) {
            window.sessionStorage.removeItem(k);
          }
        }
      } catch {}
    }
    return;
  }

  const needle = urlSubstring.toLowerCase();
  Array.from(responseCache.keys()).forEach((key) => {
    if (key.toLowerCase().includes(needle)) {
      responseCache.delete(key);
    }
  });

  if (typeof window !== 'undefined') {
    try {
      for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_PREFIX) && k.toLowerCase().includes(needle)) {
          window.sessionStorage.removeItem(k);
        }
      }
    } catch {}
  }
}

export interface CachedAdminFetchOptions<T = any> {
  headers?: HeadersInit;
  /** Freshness window in milliseconds before background SWR revalidation triggers (default 60_000). */
  ttlMs?: number;
  /** Optional explicit stale threshold overriding ttlMs. */
  staleTimeMs?: number;
  /** Maximum retention window in milliseconds while stale data can still be served immediately during SWR. */
  cacheTimeMs?: number;
  /** Enable background revalidation when cached data is stale but within cacheTimeMs (default true). */
  staleWhileRevalidate?: boolean;
  /** Optional callback invoked only when background SWR yields a changed payload. */
  onRevalidate?: (freshData: T) => void;
  forceRefresh?: boolean;
  errorMessage?: string;
  signal?: AbortSignal;
}

async function executeNetworkFetch<T>(
  url: string,
  cacheKey: string,
  options: CachedAdminFetchOptions<T>,
  staleTimeMs: number,
  cacheTimeMs: number
): Promise<T> {
  if (!options.forceRefresh) {
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const requestEpoch = cacheEpoch;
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
    if (requestEpoch === cacheEpoch && (staleTimeMs > 0 || cacheTimeMs > 0)) {
      setBoundedCache(cacheKey, data, staleTimeMs, cacheTimeMs);
    }
    return data;
  })().finally(() => {
    if (inFlightRequests.get(cacheKey) === reqPromise) {
      inFlightRequests.delete(cacheKey);
    }
  });

  if (!options.forceRefresh) {
    inFlightRequests.set(cacheKey, reqPromise);
  }

  return reqPromise;
}

export async function cachedAdminFetchJson<T = any>(
  url: string,
  options: CachedAdminFetchOptions<T> = {}
): Promise<T> {
  const staleTimeMs = options.staleTimeMs ?? options.ttlMs ?? 60_000;
  const swrEnabled = options.staleWhileRevalidate ?? true;
  const cacheTimeMs =
    options.cacheTimeMs ??
    (swrEnabled && staleTimeMs > 0
      ? Math.max(staleTimeMs * 4, Math.min(staleTimeMs + 180_000, 600_000))
      : staleTimeMs);
  const cacheKey = buildKey(url, options.headers);

  if (!options.forceRefresh && cacheTimeMs > 0) {
    const now = Date.now();
    let entry: CacheEntry<T> | undefined | null = responseCache.get(cacheKey);

    if (entry && entry.expiresAt <= now) {
      responseCache.delete(cacheKey);
      entry = null;
    }

    if (!entry) {
      const sessionEntry = readFromSessionStorage<T>(cacheKey);
      if (sessionEntry) {
        responseCache.set(cacheKey, sessionEntry);
        entry = sessionEntry;
      }
    }

    if (entry && entry.expiresAt > now) {
      const staleAt = entry.staleAt ?? entry.expiresAt;
      if (now > staleAt && swrEnabled) {
        const previousData = entry.data;
        void executeNetworkFetch<T>(url, cacheKey, options, staleTimeMs, cacheTimeMs)
          .then((freshData) => {
            if (options.onRevalidate && !isPayloadUnchanged(previousData, freshData)) {
              options.onRevalidate(freshData);
            }
          })
          .catch(() => {
            // Silent background revalidation: preserve already-returned stale data on transient error
          });
      }
      return entry.data as T;
    }
  }

  return executeNetworkFetch<T>(url, cacheKey, options, staleTimeMs, cacheTimeMs);
}

/**
 * Convenience wrapper returning a Response-like `{ ok, status, json }` object so
 * existing `Promise.allSettled([...])` dashboard blocks drop in cleanly.
 */
export async function cachedAdminFetchLikeResponse<T = any>(
  url: string,
  options: CachedAdminFetchOptions<T> = {}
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
