import { createBiliClient, BiliApiError } from './bili-client.js';
import { computeSummary } from './summary-service.js';
import { parsePositiveId, parseAllParts } from '../shared/validate.js';

// Re-exported so existing callers/tests keep the same import surface.
export { parsePositiveId, parseAllParts };

/** @param {unknown} body @param {number} [status] */
export function jsonResponse(body, status = 200) {
  // Response.json() is available in the Node.js v20 Cloud Functions runtime.
  return Response.json(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/** @param {number} status @param {string} stage @param {string} message */
function errorResponse(status, stage, message, code = 'invalid-input') {
  return jsonResponse({ ok: false, error: { stage, code, message } }, status);
}

/** @param {unknown} error */
function upstreamResponse(error) {
  if (error instanceof BiliApiError) {
    // No cookies/credentials are logged — only the safe diagnostic fields.
    console.error(
      '[fav-duration] upstream error',
      JSON.stringify({ stage: error.stage, code: error.code, message: error.message }),
    );
    return jsonResponse(
      {
        ok: false,
        error: { stage: error.stage, code: error.code, message: error.message },
      },
      502,
    );
  }
  console.error('[fav-duration] internal error', String(error));
  return jsonResponse(
    { ok: false, error: { stage: 'internal', code: 'internal', message: '服务端内部错误' } },
    500,
  );
}

/**
 * GET /api/folders?mid=<mid> — list the user's public favorite folders.
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>}} [deps] test seam
 */
export async function handleFolders(request, deps = {}) {
  const url = new URL(request.url);
  const mid = parsePositiveId(url.searchParams.get('mid'));
  if (mid === null) return errorResponse(400, 'input', 'mid 必须是正整数');

  try {
    const client = deps.client ?? createBiliClient();
    const cookie = await client.bootstrap(mid);
    const { count, folders } = await client.fetchFolders(mid, cookie);
    return jsonResponse({ ok: true, mid, count, folders });
  } catch (error) {
    return upstreamResponse(error);
  }
}

/**
 * GET /api/summary?mediaId=<id>&allParts=0|1&mid=<optional>
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>, computeSummary?: typeof computeSummary}} [deps]
 */
export async function handleSummary(request, deps = {}) {
  const url = new URL(request.url);
  const mediaId = parsePositiveId(url.searchParams.get('mediaId'));
  if (mediaId === null) return errorResponse(400, 'input', 'mediaId 必须是正整数');
  const mid = parsePositiveId(url.searchParams.get('mid'));
  const allParts = parseAllParts(url.searchParams.get('allParts'));

  try {
    const client = deps.client ?? createBiliClient();
    const summarize = deps.computeSummary ?? computeSummary;
    const summary = await summarize({ mediaId, allParts, mid }, { client });
    return jsonResponse(summary);
  } catch (error) {
    return upstreamResponse(error);
  }
}
