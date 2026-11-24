import { createBiliClient, BiliApiError } from './bili-client.js';
import { computeSummary } from './summary-service.js';
import { parsePositiveId, parseAllParts, parseBvid } from '../shared/validate.js';
import { buildCookie } from '../shared/fingerprint.js';
import { encodeSession, decodeSession, SESSION_HEADER } from '../shared/session.js';

// Re-exported so existing callers/tests keep the same import surface.
export { parsePositiveId, parseAllParts, parseBvid, SESSION_HEADER };

/** @param {unknown} body @param {number} [status] */
export function jsonResponse(body, status = 200) {
  // Response.json() is available in the Node.js Cloud Functions runtime.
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
 * @param {object} [deps]
 * @returns {ReturnType<typeof createBiliClient>}
 */
function makeClient(deps = {}) {
  if (deps.client) return deps.client;
  return createBiliClient({
    retries: deps.retries,
    timeoutMs: deps.timeoutMs,
  });
}

/**
 * Reuse a session token, or mint a cookie (network bootstrap unless
 * `localSessionOnly` is set, which only generates a local fingerprint).
 *
 * @param {Request} request
 * @param {number|null} mid
 * @param {object} deps
 * @returns {Promise<string>}
 */
async function resolveCookie(request, mid, deps) {
  const existing = decodeSession(request.headers.get(SESSION_HEADER));
  if (existing) return existing;
  if (deps.localSessionOnly) {
    const now = deps.now ?? (() => Date.now());
    const rng = deps.rng ?? Math.random;
    return buildCookie({}, { now: Math.floor(now() / 1000), rng });
  }
  return makeClient(deps).bootstrap(mid);
}

/** @param {Record<string, unknown>} body @param {string} cookie */
function withSession(body, cookie) {
  return { ...body, session: encodeSession(cookie) };
}

/**
 * GET /api/folders?mid=<mid> — list the user's public favorite folders.
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>, localSessionOnly?: boolean}} [deps]
 */
export async function handleFolders(request, deps = {}) {
  const url = new URL(request.url);
  const mid = parsePositiveId(url.searchParams.get('mid'));
  if (mid === null) return errorResponse(400, 'input', 'mid 必须是正整数');

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps);
    const { count, folders } = await client.fetchFolders(mid, cookie);
    return jsonResponse(withSession({ ok: true, mid, count, folders }, cookie));
  } catch (error) {
    return upstreamResponse(error);
  }
}

/**
 * GET /api/media-page?mediaId=<id>&pn=<n>&mid=<optional>
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>, localSessionOnly?: boolean}} [deps]
 */
export async function handleMediaPage(request, deps = {}) {
  const url = new URL(request.url);
  const mediaId = parsePositiveId(url.searchParams.get('mediaId'));
  if (mediaId === null) return errorResponse(400, 'input', 'mediaId 必须是正整数');
  const pn = parsePositiveId(url.searchParams.get('pn'));
  if (pn === null) return errorResponse(400, 'input', 'pn 必须是正整数');
  const mid = parsePositiveId(url.searchParams.get('mid'));

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps);
    const page = await client.fetchMediaPage(mediaId, pn, cookie, { mid });
    return jsonResponse(
      withSession(
        {
          ok: true,
          mediaId,
          pn,
          info: page.info,
          medias: page.medias,
          hasMore: page.hasMore,
        },
        cookie,
      ),
    );
  } catch (error) {
    return upstreamResponse(error);
  }
}

/**
 * GET /api/part-duration?bvid=<bvid>&mid=<optional>
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>, localSessionOnly?: boolean}} [deps]
 */
export async function handlePartDuration(request, deps = {}) {
  const url = new URL(request.url);
  const bvid = parseBvid(url.searchParams.get('bvid'));
  if (bvid === null) return errorResponse(400, 'input', 'bvid 格式不正确');
  const mid = parsePositiveId(url.searchParams.get('mid'));

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps);
    const duration = await client.fetchFirstPartDuration(bvid, cookie);
    return jsonResponse(withSession({ ok: true, bvid, duration }, cookie));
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
    const client = makeClient(deps);
    const summarize = deps.computeSummary ?? computeSummary;
    const summary = await summarize({ mediaId, allParts, mid }, { client });
    return jsonResponse(summary);
  } catch (error) {
    return upstreamResponse(error);
  }
}
