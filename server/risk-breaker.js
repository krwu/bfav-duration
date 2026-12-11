/**
 * Global upstream risk-control circuit breaker (10-minute cooldown).
 *
 * Pure Web Standard (no `node:*`), compatible with Node 24 (EdgeOne / ESA)
 * and Cloudflare `workerd`:
 *  - Cloudflare Workers uses `caches.default` (Cache API) + L1 isolate memory.
 *  - EdgeOne / ESA uses optional KV (`BFAV_RISK_KV` binding or EdgeKV namespace)
 *    when configured, falling back seamlessly to module-level instance memory.
 */

export const RISK_COOLDOWN_MS = 10 * 60 * 1000;
export const RISK_MESSAGE = '上游限频，请10分钟后再尝试';
export const RISK_KV_KEY = 'bfav:risk-cooldown-until';
export const RISK_CACHE_URL = 'https://bfav-duration.internal/risk-cooldown-until';

/** Parse stored value (plain number string or `{ blockedUntil }`). */
function parseBlockedUntil(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0;
  if (raw && typeof raw === 'object') {
    const num = Number(/** @type {Record<string, unknown>} */ (raw).blockedUntil);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  const direct = Number(raw);
  if (Number.isFinite(direct) && direct > 0) return direct;
  try {
    const parsed = JSON.parse(raw);
    const num = Number(parsed?.blockedUntil);
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

/** Module/instance in-memory store (fallback when no KV/Cache is configured). */
export function createMemoryBreakerStore() {
  let until = 0;
  return {
    async get() {
      return until;
    },
    async set(nextUntil) {
      until = nextUntil;
    },
    reset() {
      until = 0;
    },
  };
}

/**
 * KV-backed store compatible with Workers/EdgeOne KV (`expirationTtl`)
 * and Aliyun ESA EdgeKV (`ttl` or plain `put`).
 * @param {{get: Function, put: Function}} kv
 */
export function createKvBreakerStore(kv) {
  return {
    async get() {
      try {
        const raw = await kv.get(RISK_KV_KEY);
        return parseBlockedUntil(raw);
      } catch {
        return 0;
      }
    },
    async set(untilMs, ttlSec) {
      const value = String(untilMs);
      try {
        await kv.put(RISK_KV_KEY, value, { expirationTtl: ttlSec });
        return;
      } catch {
        // Retry with ESA EdgeKV option shape or plain put.
      }
      try {
        await kv.put(RISK_KV_KEY, value, { ttl: ttlSec });
        return;
      } catch {
        // Fallback to plain put without options.
      }
      try {
        await kv.put(RISK_KV_KEY, value);
      } catch {
        // Storage failures must not break API responses; L1 memory still protects the instance.
      }
    },
  };
}

/**
 * Cloudflare Cache API store (`caches.default`), persisting cooldown across
 * cold starts within the same PoP without requiring a KV binding.
 * @param {{match: Function, put: Function}} cache
 */
export function createCacheApiBreakerStore(cache) {
  return {
    async get() {
      try {
        const response = await cache.match(RISK_CACHE_URL);
        if (!response) return 0;
        const body = await response.json();
        return parseBlockedUntil(body);
      } catch {
        return 0;
      }
    },
    async set(untilMs, ttlSec) {
      try {
        const response = new Response(JSON.stringify({ blockedUntil: untilMs }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'cache-control': `public, max-age=${ttlSec}`,
          },
        });
        await cache.put(RISK_CACHE_URL, response);
      } catch {
        // Cache write errors degrade gracefully to L1 memory.
      }
    },
  };
}

/**
 * Detect an optional KV binding from platform `env`, `process.env`, or `globalThis`.
 * Uses unified name `BFAV_RISK_KV` across platforms:
 *  - KV binding object (`env.BFAV_RISK_KV` or `globalThis.BFAV_RISK_KV`) for EdgeOne / Workers;
 *  - Namespace string (`env.BFAV_RISK_KV` / `process.env.BFAV_RISK_KV` / `globalThis.BFAV_RISK_KV`)
 *    instantiated via `new EdgeKV({ namespace })` on Aliyun ESA.
 * @param {Record<string, any>|null|undefined} [env]
 */
export function resolveKvBinding(env) {
  const envObj = env && typeof env === 'object' ? env : null;
  const g = /** @type {Record<string, any>} */ (globalThis);
  const candidates = [envObj?.BFAV_RISK_KV, g.BFAV_RISK_KV];
  for (const candidate of candidates) {
    if (candidate && typeof candidate.get === 'function' && typeof candidate.put === 'function') {
      return candidate;
    }
  }
  const rawNamespace = [
    envObj?.BFAV_RISK_KV,
    globalThis.process?.env?.BFAV_RISK_KV,
    g.BFAV_RISK_KV,
  ].find((value) => typeof value === 'string' && value.trim());
  const namespace = typeof rawNamespace === 'string' ? rawNamespace.trim() : '';
  if (namespace && typeof g.EdgeKV === 'function') {
    try {
      const edgeKv = new g.EdgeKV({ namespace });
      if (edgeKv && typeof edgeKv.get === 'function' && typeof edgeKv.put === 'function') {
        return edgeKv;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Create a global risk-control circuit breaker with L1 instance memory and
 * optional external store synchronization.
 *
 * @param {{store?: {get: () => Promise<number>, set: (untilMs: number, ttlSec: number) => Promise<void>, reset?: () => void}, cooldownMs?: number}} [options]
 */
export function createRiskBreaker(options = {}) {
  const { store = createMemoryBreakerStore(), cooldownMs = RISK_COOLDOWN_MS } = options;
  let memoryUntil = 0;

  return {
    cooldownMs,

    /** @param {number} [now] */
    async check(now = Date.now()) {
      if (memoryUntil > now) {
        return {
          blocked: true,
          until: memoryUntil,
          retryAfterSec: Math.max(1, Math.ceil((memoryUntil - now) / 1000)),
        };
      }
      if (memoryUntil > 0 && memoryUntil <= now) {
        memoryUntil = 0;
      }
      if (store) {
        const storedUntil = await store.get();
        if (Number.isFinite(storedUntil) && storedUntil > now) {
          memoryUntil = storedUntil;
          return {
            blocked: true,
            until: storedUntil,
            retryAfterSec: Math.max(1, Math.ceil((storedUntil - now) / 1000)),
          };
        }
      }
      return { blocked: false, until: 0, retryAfterSec: 0 };
    },

    /** @param {number} [now] */
    async trip(now = Date.now()) {
      const until = now + cooldownMs;
      const ttlSec = Math.max(1, Math.ceil(cooldownMs / 1000));
      memoryUntil = until;
      if (store) {
        await store.set(until, ttlSec);
      }
      return { blocked: true, until, retryAfterSec: ttlSec };
    },

    reset() {
      memoryUntil = 0;
      store?.reset?.();
    },
  };
}

/** Shared per-instance fallback breaker when no KV/Cache store is configured. */
export const defaultRiskBreaker = createRiskBreaker();

const kvBreakerCache = new WeakMap();

/**
 * Resolve a KV-backed breaker when configured in `env` / `globalThis`,
 * falling back to `defaultRiskBreaker` (module memory) when unconfigured.
 * @param {Record<string, any>|null|undefined} [env]
 */
export function resolveKvRiskBreaker(env) {
  const kv = resolveKvBinding(env);
  if (!kv) return defaultRiskBreaker;
  let breaker = kvBreakerCache.get(kv);
  if (!breaker) {
    breaker = createRiskBreaker({ store: createKvBreakerStore(kv) });
    kvBreakerCache.set(kv, breaker);
  }
  return breaker;
}
