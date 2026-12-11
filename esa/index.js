import {
  handleFolders,
  handleMediaPage,
  handlePartDuration,
  handleSpeed,
  handleTicket,
  jsonResponse,
} from '../server/handlers.js';
import { resolveKvRiskBreaker } from '../server/risk-breaker.js';

/**
 * ESA Functions & Pages policy: full bootstrap with instance session cache,
 * 0 retries and 8s timeout under the ~10s gateway, plus optional EdgeKV
 * 10-minute global risk breaker (falling back to instance memory).
 */
const ESA_DEPS = Object.freeze({
  retries: 0,
  timeoutMs: 8000,
});

/**
 * Node.js 24 ESA Functions & Pages entry (ESM).
 * @param {Request} request
 * @param {Record<string, unknown>} [env]
 * @param {object} [deps] optional offline test seam merged over ESA_DEPS
 * @returns {Promise<Response>}
 */
export async function handleEsaRequest(request, env, deps) {
  const path = new URL(request.url).pathname.replace(/\/+$/u, '') || '/';
  if (path === '/api/speed') return handleSpeed(request);

  if (request.method !== 'GET') {
    return jsonResponse(
      { ok: false, error: { stage: 'input', code: 'method', message: '只支持 GET' } },
      405,
    );
  }

  const effective = {
    ...ESA_DEPS,
    riskBreaker: resolveKvRiskBreaker(env),
    ...deps,
    env,
  };
  if (path === '/api/ticket') return handleTicket(request, effective);
  if (path === '/api/folders') return handleFolders(request, effective);
  if (path === '/api/media-page') return handleMediaPage(request, effective);
  if (path === '/api/part-duration') return handlePartDuration(request, effective);

  return jsonResponse(
    { ok: false, error: { stage: 'input', code: 'not-found', message: '未找到接口' } },
    404,
  );
}

export default {
  /**
   * @param {Request} request
   * @param {unknown} [_context]
   * @param {Record<string, unknown>} [env]
   */
  async fetch(request, _context, env) {
    return handleEsaRequest(request, env);
  },
};
