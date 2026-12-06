import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type * as AdminFetchCacheModule from '../lib/adminFetchCache';

function createMockSessionStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
    removeItem(k: string) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

// Provide minimal browser globals before importing adminFetchCache
const mockStorage = createMockSessionStorage();
(globalThis as any).window = { sessionStorage: mockStorage };

describe('adminFetchCache (SWR, token isolation, dedup, invalidation)', () => {
  let cachedAdminFetchJson: typeof AdminFetchCacheModule.cachedAdminFetchJson;
  let invalidateAdminCache: typeof AdminFetchCacheModule.invalidateAdminCache;

  before(async () => {
    const cacheModulePath: string = '../lib/adminFetchCache.ts';
    const mod = (await import(cacheModulePath)) as typeof AdminFetchCacheModule;
    cachedAdminFetchJson = mod.cachedAdminFetchJson;
    invalidateAdminCache = mod.invalidateAdminCache;
  });

  beforeEach(() => {
    mockStorage.clear();
    invalidateAdminCache();
  });

  it('caches fresh GET responses and isolates by admin Authorization token', async () => {
    let fetchCount = 0;
    (globalThis as any).fetch = async (_url: string, init?: RequestInit) => {
      fetchCount += 1;
      const auth = (init?.headers as Record<string, string>)?.Authorization || '';
      return {
        ok: true,
        status: 200,
        json: async () => ({ call: fetchCount, user: auth.slice(-6) }),
      };
    };

    const a1 = await cachedAdminFetchJson('https://api.test/analytics/overview', {
      headers: { Authorization: 'Bearer token_admin_alpha1' },
      ttlMs: 60_000,
    });
    const a2 = await cachedAdminFetchJson('https://api.test/analytics/overview', {
      headers: { Authorization: 'Bearer token_admin_alpha1' },
      ttlMs: 60_000,
    });
    assert.deepEqual(a1, a2);
    assert.equal(fetchCount, 1);

    const b1 = await cachedAdminFetchJson('https://api.test/analytics/overview', {
      headers: { Authorization: 'Bearer token_admin_bravo2' },
      ttlMs: 60_000,
    });
    assert.equal(b1.call, 2);
    assert.equal(fetchCount, 2);
  });

  it('deduplicates concurrent in-flight requests to the same endpoint', async () => {
    let fetchCount = 0;
    (globalThis as any).fetch = async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 20));
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [1, 2, 3], call: fetchCount }),
      };
    };

    const [p1, p2, p3] = await Promise.all([
      cachedAdminFetchJson('https://api.test/questions?page=1', { ttlMs: 60_000 }),
      cachedAdminFetchJson('https://api.test/questions?page=1', { ttlMs: 60_000 }),
      cachedAdminFetchJson('https://api.test/questions?page=1', { ttlMs: 60_000 }),
    ]);

    assert.equal(fetchCount, 1);
    assert.equal(p1.call, 1);
    assert.equal(p2.call, 1);
    assert.equal(p3.call, 1);
  });

  it('serves stale data immediately via SWR and triggers background revalidation', async () => {
    let fetchCount = 0;
    (globalThis as any).fetch = async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: fetchCount }),
      };
    };

    const first = await cachedAdminFetchJson('https://api.test/quizzes/manage', {
      staleTimeMs: 20,
      cacheTimeMs: 5_000,
    });
    assert.equal(first.version, 1);

    // Wait past first entry's staleTimeMs (20ms) while still within cacheTimeMs (5000ms)
    await new Promise((r) => setTimeout(r, 35));

    let revalidatedPayload: any = null;
    const second = await cachedAdminFetchJson('https://api.test/quizzes/manage', {
      staleTimeMs: 5_000,
      cacheTimeMs: 5_000,
      onRevalidate: (fresh) => {
        revalidatedPayload = fresh;
      },
    });

    // Returns stale cached value immediately before background fetch completes
    assert.equal(second.version, 1);

    // Wait for background SWR request to resolve
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(fetchCount, 2);
    assert.deepEqual(revalidatedPayload, { version: 2 });

    // Subsequent call gets fresh v2 from cache with no additional network call
    const third = await cachedAdminFetchJson('https://api.test/quizzes/manage', {
      staleTimeMs: 5_000,
      cacheTimeMs: 5_000,
    });
    assert.equal(third.version, 2);
    assert.equal(fetchCount, 2);
  });

  it('skips onRevalidate when background SWR returns unchanged payload', async () => {
    let fetchCount = 0;
    (globalThis as any).fetch = async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      return {
        ok: true,
        status: 200,
        json: async () => ({ stable: true, items: ['a', 'b'] }),
      };
    };

    await cachedAdminFetchJson('https://api.test/academic/subjects', {
      staleTimeMs: 15,
      cacheTimeMs: 5_000,
    });
    await new Promise((r) => setTimeout(r, 30));

    let callbackCalls = 0;
    const cached = await cachedAdminFetchJson('https://api.test/academic/subjects', {
      staleTimeMs: 5_000,
      cacheTimeMs: 5_000,
      onRevalidate: () => {
        callbackCalls += 1;
      },
    });
    assert.equal(cached.stable, true);

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fetchCount, 2);
    assert.equal(callbackCalls, 0);
  });

  it('clears matching keys on invalidateAdminCache and blocks stale in-flight writes', async () => {
    let fetchCount = 0;
    (globalThis as any).fetch = async () => {
      fetchCount += 1;
      const callNo = fetchCount;
      if (callNo === 1) {
        await new Promise((r) => setTimeout(r, 40));
        return { ok: true, status: 200, json: async () => ({ state: 'stale-in-flight' }) };
      }
      return { ok: true, status: 200, json: async () => ({ state: 'post-mutation' }) };
    };

    // Start slow pre-mutation GET, then invalidate mid-flight
    const slowPreMutation = cachedAdminFetchJson('https://api.test/invitations', { ttlMs: 60_000 });
    await new Promise((r) => setTimeout(r, 5));
    invalidateAdminCache('/invitations');
    await slowPreMutation;

    // Next fetch must NOT read the stale pre-invalidation value
    const afterMutation = await cachedAdminFetchJson('https://api.test/invitations', { ttlMs: 60_000 });
    assert.equal(afterMutation.state, 'post-mutation');
    assert.equal(fetchCount, 2);
  });
});
