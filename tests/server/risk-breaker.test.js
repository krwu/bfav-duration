import { describe, it, expect, vi } from 'vitest';
import {
  RISK_COOLDOWN_MS,
  RISK_MESSAGE,
  RISK_KV_KEY,
  RISK_CACHE_URL,
  createMemoryBreakerStore,
  createKvBreakerStore,
  createCacheApiBreakerStore,
  createRiskBreaker,
  resolveKvBinding,
} from '../../server/risk-breaker.js';

const NOW = 1_700_000_000_000;

describe('risk-breaker stores & createRiskBreaker', () => {
  it('trips for 10 minutes, blocks subsequent checks, and recovers on expiry', async () => {
    const breaker = createRiskBreaker({ store: createMemoryBreakerStore() });
    expect(await breaker.check(NOW)).toEqual({ blocked: false, until: 0, retryAfterSec: 0 });

    const tripped = await breaker.trip(NOW);
    expect(tripped).toEqual({
      blocked: true,
      until: NOW + RISK_COOLDOWN_MS,
      retryAfterSec: 600,
    });
    expect(RISK_MESSAGE).toBe('上游限频，请10分钟后再尝试');

    expect(await breaker.check(NOW + 60_000)).toEqual({
      blocked: true,
      until: NOW + RISK_COOLDOWN_MS,
      retryAfterSec: 540,
    });
    expect(await breaker.check(NOW + RISK_COOLDOWN_MS)).toEqual({
      blocked: false,
      until: 0,
      retryAfterSec: 0,
    });
  });

  it('persists cooldown in KV and survives cold instances', async () => {
    const map = new Map();
    const kv = {
      get: vi.fn(async (key) => map.get(key) ?? null),
      put: vi.fn(async (key, val) => {
        map.set(key, val);
      }),
    };

    const warm = createRiskBreaker({ store: createKvBreakerStore(kv) });
    await warm.trip(NOW);
    expect(kv.put).toHaveBeenCalledWith(RISK_KV_KEY, String(NOW + RISK_COOLDOWN_MS), {
      expirationTtl: 600,
    });

    const cold = createRiskBreaker({ store: createKvBreakerStore(kv) });
    expect(await cold.check(NOW + 120_000)).toEqual({
      blocked: true,
      until: NOW + RISK_COOLDOWN_MS,
      retryAfterSec: 480,
    });
  });

  it('falls back to ESA ttl option or plain put when expirationTtl is rejected, and ignores store errors', async () => {
    const map = new Map();
    const esaKv = {
      get: vi.fn(async (key) => map.get(key) ?? null),
      put: vi.fn(async (key, val, opts) => {
        if (opts && 'expirationTtl' in opts) throw new Error('unknown option expirationTtl');
        map.set(key, val);
      }),
    };
    const breaker = createRiskBreaker({ store: createKvBreakerStore(esaKv) });
    await breaker.trip(NOW);
    expect(esaKv.put).toHaveBeenCalledWith(RISK_KV_KEY, String(NOW + RISK_COOLDOWN_MS), {
      ttl: 600,
    });

    const brokenKv = {
      get: vi.fn(async () => {
        throw new Error('kv down');
      }),
      put: vi.fn(async () => {
        throw new Error('kv down');
      }),
    };
    const coldBroken = createRiskBreaker({ store: createKvBreakerStore(brokenKv) });
    expect(await coldBroken.check(NOW)).toEqual({ blocked: false, until: 0, retryAfterSec: 0 });
    await expect(coldBroken.trip(NOW)).resolves.toMatchObject({ blocked: true });
    expect(await coldBroken.check(NOW + 1000)).toMatchObject({ blocked: true });
  });

  it('persists cooldown in Cloudflare Cache API (caches.default)', async () => {
    const stored = new Map();
    const cache = {
      match: vi.fn(async (url) => {
        const res = stored.get(url);
        return res ? res.clone() : undefined;
      }),
      put: vi.fn(async (url, res) => {
        stored.set(url, res);
      }),
    };

    const warm = createRiskBreaker({ store: createCacheApiBreakerStore(cache) });
    await warm.trip(NOW);
    expect(cache.put).toHaveBeenCalledWith(RISK_CACHE_URL, expect.any(Response));
    const putRes = cache.put.mock.calls[0][1];
    expect(putRes.headers.get('cache-control')).toBe('public, max-age=600');

    const cold = createRiskBreaker({ store: createCacheApiBreakerStore(cache) });
    expect(await cold.check(NOW + 300_000)).toEqual({
      blocked: true,
      until: NOW + RISK_COOLDOWN_MS,
      retryAfterSec: 300,
    });
  });

  it('resolveKvBinding detects BFAV_RISK_KV object or ESA EdgeKV namespace', () => {
    const kv = { get: () => null, put: () => {} };
    expect(resolveKvBinding({ BFAV_RISK_KV: kv })).toBe(kv);
    expect(resolveKvBinding({})).toBeNull();

    vi.stubGlobal('BFAV_RISK_KV', kv);
    try {
      expect(resolveKvBinding({})).toBe(kv);
    } finally {
      vi.unstubAllGlobals();
    }

    class FakeEdgeKV {
      constructor(opts) {
        this.opts = opts;
      }
      get() {
        return null;
      }
      put() {}
    }
    vi.stubGlobal('EdgeKV', FakeEdgeKV);
    try {
      const resolvedFromEnv = resolveKvBinding({ BFAV_RISK_KV: 'bfav' });
      expect(resolvedFromEnv).toBeInstanceOf(FakeEdgeKV);
      expect(resolvedFromEnv.opts).toEqual({ namespace: 'bfav' });

      process.env.BFAV_RISK_KV = 'bfav-proc';
      try {
        const resolvedFromProcess = resolveKvBinding({});
        expect(resolvedFromProcess).toBeInstanceOf(FakeEdgeKV);
        expect(resolvedFromProcess.opts).toEqual({ namespace: 'bfav-proc' });
      } finally {
        delete process.env.BFAV_RISK_KV;
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
