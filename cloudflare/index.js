import {
  handleFolders,
  handleMediaPage,
  handlePartDuration,
  handleSpeed,
  handleTicket,
  jsonResponse,
} from '../server/handlers.js';
import {
  createCacheApiBreakerStore,
  createRiskBreaker,
  defaultRiskBreaker,
} from '../server/risk-breaker.js';

/**
 * Cloudflare Workers policy: full upstream bootstrap with instance session
 * cache, 1 retry for cross-region network/5xx blips (0 retries on 4xx/risk),
 * and global 10-minute cooldown backed by Cloudflare Cache API (`caches.default`).
 */
export const CF_DEPS = Object.freeze({
  retries: 1,
  timeoutMs: 15000,
});

/** @type {unknown} */
let cachedCacheRef = null;
/** @type {ReturnType<typeof createRiskBreaker>|null} */
let cachedCfBreaker = null;

function getCfRiskBreaker() {
  const cacheStorage = /** @type {{default?: {match: Function, put: Function}}|undefined} */ (
    /** @type {unknown} */ (globalThis.caches)
  );
  const cache = cacheStorage?.default;
  if (!cache || typeof cache.match !== 'function' || typeof cache.put !== 'function') {
    return defaultRiskBreaker;
  }
  if (!cachedCfBreaker || cachedCacheRef !== cache) {
    cachedCacheRef = cache;
    cachedCfBreaker = createRiskBreaker({ store: createCacheApiBreakerStore(cache) });
  }
  return cachedCfBreaker;
}

const apiError = (status, code, message) =>
  jsonResponse({ ok: false, error: { stage: 'input', code, message } }, status);

/**
 * Cloudflare Workers router (Web Standard ESM, `workerd`).
 *
 * `/api/*` never falls through to static assets: an unknown API path must be a
 * JSON 404, not the SPA's index.html.
 *
 * @param {Request} request
 * @param {{ASSETS?: {fetch: (request: Request) => Promise<Response>}, RATE_LIMIT_SECRET?: string}} [env]
 * @param {object} [deps] optional offline test seam merged over CF_DEPS
 * @returns {Promise<Response>}
 */
export async function handleCloudflareRequest(request, env, deps) {
  const path = new URL(request.url).pathname.replace(/\/+$/u, '') || '/';
  const isApi = path === '/api' || path.startsWith('/api/');

  if (!isApi) {
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') return env.ASSETS.fetch(request);
    return apiError(404, 'not-found', '未找到资源');
  }
  if (path === '/api/speed') return handleSpeed(request);
  if (request.method !== 'GET') return apiError(405, 'method', '只支持 GET');

  const effective = { ...CF_DEPS, riskBreaker: getCfRiskBreaker(), ...deps, env };
  if (path === '/api/ticket') return handleTicket(request, effective);
  if (path === '/api/folders') return handleFolders(request, effective);
  if (path === '/api/media-page') return handleMediaPage(request, effective);
  if (path === '/api/part-duration') return handlePartDuration(request, effective);
  return apiError(404, 'not-found', '未找到接口');
}

export default {
  /**
   * @param {Request} request
   * @param {Record<string, unknown>} [env]
   * @param {unknown} [_ctx]
   */
  async fetch(request, env, _ctx) {
    return handleCloudflareRequest(request, env);
  },
};
