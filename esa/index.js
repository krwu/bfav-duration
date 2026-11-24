import {
  handleFolders,
  handleMediaPage,
  handlePartDuration,
  jsonResponse,
} from '../server/handlers.js';

/** One B站 hop per request: no network bootstrap, no retries, timeout under the ~10s gateway. */
const ESA_DEPS = Object.freeze({
  localSessionOnly: true,
  retries: 0,
  timeoutMs: 8000,
});

/**
 * Node.js 24 ESA Functions & Pages entry (ESM).
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export async function handleEsaRequest(request) {
  if (request.method !== 'GET') {
    return jsonResponse(
      { ok: false, error: { stage: 'input', code: 'method', message: '只支持 GET' } },
      405,
    );
  }

  const path = new URL(request.url).pathname.replace(/\/+$/u, '') || '/';
  if (path === '/api/folders') return handleFolders(request, ESA_DEPS);
  if (path === '/api/media-page') return handleMediaPage(request, ESA_DEPS);
  if (path === '/api/part-duration') return handlePartDuration(request, ESA_DEPS);

  return jsonResponse(
    { ok: false, error: { stage: 'input', code: 'not-found', message: '未找到接口' } },
    404,
  );
}

export default {
  /**
   * @param {Request} request
   * @param {unknown} [_context]
   * @param {unknown} [_env]
   */
  async fetch(request, _context, _env) {
    return handleEsaRequest(request);
  },
};
