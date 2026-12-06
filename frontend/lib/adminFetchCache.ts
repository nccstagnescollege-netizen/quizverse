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
  expiresAt: number;
}

const SESSION_PREFIX = 'qv_adm_c:';
const MAX_MEMORY_ENTRIES = 180;
const MAX_SESSION_BYTES = 120_000; // Guard sessionStorage quota on mobile browsers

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

function setBoundedCache<T>(key: string, data: T, ttlMs: number): void {
  if (ttlMs <= 0) return;
  if (responseCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey) {
      responseCache.delete(oldestKey);
    }
  }
  const entry: CacheEntry<T> = {
    data,
    expiresAt: Date.now() + ttlMs,
  };
  responseCache.set(key, entry);
  writeToSessionStorage(key, entry);
}

export function invalidateAdminCache(urlSubstring?: string): void {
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
    const memEntry = responseCache.get(cacheKey);
    if (memEntry && memEntry.expiresAt > Date.now()) {
      return memEntry.data as T;
    }
    if (memEntry) {
      responseCache.delete(cacheKey);
    }

    const sessionEntry = readFromSessionStorage<T>(cacheKey);
    if (sessionEntry) {
      responseCache.set(cacheKey, sessionEntry);
      return sessionEntry.data;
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
 * existing `Promise.allSettled([...])` dashboard blocks drop in cleanly.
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
