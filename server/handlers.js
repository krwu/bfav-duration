import { createBiliClient, BiliApiError, isRiskControlError } from './bili-client.js';
import { defaultAnonSessionCache } from './anon-session.js';
import { defaultRiskBreaker, RISK_MESSAGE } from './risk-breaker.js';
import { parsePositiveId, parseBvid } from '../shared/validate.js';
import { buildCookie } from '../shared/fingerprint.js';
import { encodeSession, decodeSession, SESSION_HEADER } from '../shared/session.js';
import {
  TICKET_COOKIE_NAME,
  createTicketPayload,
  extractClientIp,
  parseCookieHeader,
  randomId,
  resolveSecret,
  serializeTicketCookie,
  signTicket,
  verifyTicket,
} from './ticket.js';
import { defaultRateLimiter } from './rate-limit.js';

// Re-exported so existing callers/tests keep the same import surface.
export { parsePositiveId, parseBvid, SESSION_HEADER };

/**
 * @param {unknown} body
 * @param {number} [status]
 * @param {Record<string, string>} [extraHeaders]
 */
export function jsonResponse(body, status = 200, extraHeaders = {}) {
  // Response.json() is available in the Node.js Cloud Functions and Workers runtimes.
  return Response.json(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

/** @param {number} retryAfterSec @param {Record<string, unknown>} [extra] @param {Record<string, string>} [headers] */
function riskControlResponse(retryAfterSec, extra = {}, headers = {}) {
  return jsonResponse(
    {
      ok: false,
      error: {
        stage: 'risk-control',
        code: 'upstream-risk-control',
        message: RISK_MESSAGE,
        retryAfter: retryAfterSec,
        ...extra,
      },
    },
    503,
    {
      ...(retryAfterSec > 0 ? { 'retry-after': String(retryAfterSec) } : {}),
      ...headers,
    },
  );
}

/** @param {number} status @param {string} stage @param {string} message */
function errorResponse(status, stage, message, code = 'invalid-input', headers = {}) {
  return jsonResponse({ ok: false, error: { stage, code, message } }, status, headers);
}

/** @param {unknown} error @param {{auth: {now: number}, breaker: ReturnType<typeof breakerOf>, deps: object, headers?: Record<string, string>}} ctx */
async function handleUpstreamFailure(error, { auth, breaker, deps, headers = {} }) {
  if (isRiskControlError(error)) {
    console.error(
      '[fav-duration] upstream risk control',
      JSON.stringify({ stage: error.stage, code: error.code, message: error.message }),
    );
    const tripped = await breaker.trip(auth.now);
    anonCacheOf(deps).clear();
    return riskControlResponse(tripped.retryAfterSec, { upstreamCode: error.code }, headers);
  }
  return upstreamResponse(error, headers);
}

/** @param {unknown} error @param {Record<string, string>} [headers] */
function upstreamResponse(error, headers = {}) {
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
      headers,
    );
  }
  console.error('[fav-duration] internal error', String(error));
  return jsonResponse(
    { ok: false, error: { stage: 'internal', code: 'internal', message: '服务端内部错误' } },
    500,
    headers,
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

const nowOf = (deps) => (deps.now ?? (() => Date.now()))();
const limiterOf = (deps) => deps.rateLimiter ?? defaultRateLimiter;
const breakerOf = (deps) => deps.riskBreaker ?? defaultRiskBreaker;
const anonCacheOf = (deps) => deps.anonSessionCache ?? defaultAnonSessionCache;
const isSecure = (request) => new URL(request.url).protocol === 'https:';

/**
 * Reuse a session token, an instance-cached anonymous session (refreshing
 * `bili_ticket` when near expiry), or run a full upstream bootstrap.
 *
 * @param {Request} request
 * @param {number|null} mid
 * @param {object} deps
 * @param {ReturnType<typeof createBiliClient>} [client]
 * @returns {Promise<string>}
 */
async function resolveCookie(request, mid, deps, client = makeClient(deps)) {
  const existing = decodeSession(request.headers.get(SESSION_HEADER));
  if (existing) return existing;
  const now = nowOf(deps);
  if (deps.localSessionOnly) {
    const rng = deps.rng ?? Math.random;
    return buildCookie({}, { now: Math.floor(now / 1000), nowMs: now, rng });
  }
  const cache = anonCacheOf(deps);
  const cached = cache.get(now);
  if (cached) {
    if (cached.needsTicketRefresh && typeof client.refreshWebTicket === 'function') {
      const refreshed = await client.refreshWebTicket(cached.cookie);
      cache.set(refreshed, now);
      return refreshed;
    }
    return cached.cookie;
  }
  const cookie = await client.bootstrap(mid);
  cache.set(cookie, now);
  return cookie;
}

/** @param {Record<string, unknown>} body @param {string} cookie */
function withSession(body, cookie) {
  return { ...body, session: encodeSession(cookie) };
}

const AUTH_MESSAGES = {
  missing: '缺少访问凭据，请刷新页面后重试',
  malformed: '访问凭据无效，请刷新页面后重试',
  invalid: '访问凭据无效，请刷新页面后重试',
  expired: '访问凭据已过期，请刷新页面后重试',
};

/**
 * Verify the visit ticket cookie. Returns `{response}` to short-circuit with a
 * 403, or the verified context.
 *
 * @param {Request} request
 * @param {object} deps
 */
async function authenticate(request, deps) {
  const now = nowOf(deps);
  const secret = resolveSecret(deps.env);
  const token = parseCookieHeader(request.headers.get('cookie'), TICKET_COOKIE_NAME);
  const verified = await verifyTicket(token, secret, now);
  if (!verified.ok) {
    const code = verified.reason === 'missing' ? 'missing-ticket'
      : verified.reason === 'expired' ? 'expired-ticket' : 'invalid-ticket';
    return { response: errorResponse(403, 'auth', AUTH_MESSAGES[verified.reason], code) };
  }
  return { payload: verified.payload, now, secret, clientIp: extractClientIp(request) };
}

/** @param {{status: number, stage: string, code: string, message: string, retryAfterSec: number}} decision */
function limitResponse(decision) {
  const headers = decision.retryAfterSec > 0 ? { 'retry-after': String(decision.retryAfterSec) } : {};
  const body = {
    ok: false,
    error: {
      stage: decision.stage,
      code: decision.code,
      message: decision.message,
      ...(decision.retryAfterSec > 0 ? { retryAfter: decision.retryAfterSec } : {}),
    },
  };
  return jsonResponse(body, decision.status, headers);
}

/** `set-cookie` header for a changed ticket, otherwise nothing. */
async function ticketHeaders(request, auth, decision) {
  if (!decision.changed) return {};
  const token = await signTicket(decision.payload, auth.secret);
  return { 'set-cookie': serializeTicketCookie(token, { secure: isSecure(request) }) };
}

const SPEED_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': '*',
  'cache-control': 'no-cache',
});

/**
 * GET /api/speed — public latency probe. No ticket, no upstream call.
 * OPTIONS answers the CORS preflight for any origin.
 *
 * @param {Request} request
 * @returns {Response}
 */
export function handleSpeed(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: SPEED_HEADERS });
  }
  if (request.method !== 'GET') {
    return jsonResponse(
      { ok: false, error: { stage: 'input', code: 'method', message: '只支持 GET' } },
      405,
      SPEED_HEADERS,
    );
  }
  return jsonResponse({ status: 'ok' }, 200, SPEED_HEADERS);
}

/**
 * GET /api/ticket — issue (or reuse) the visit ticket cookie.
 * Reusing keeps the used quota, so a page refresh never resets the rate limit.
 *
 * @param {Request} request
 * @param {object} [deps]
 */
export async function handleTicket(request, deps = {}) {
  const now = nowOf(deps);
  const secret = resolveSecret(deps.env);
  const limiter = limiterOf(deps);
  const risk = await breakerOf(deps).check(now);
  const riskMeta = risk.blocked
    ? { riskBlocked: true, riskRetryAfter: risk.retryAfterSec }
    : { riskBlocked: false };
  const token = parseCookieHeader(request.headers.get('cookie'), TICKET_COOKIE_NAME);
  const verified = await verifyTicket(token, secret, now);

  if (verified.ok) {
    return jsonResponse({
      ok: true,
      reused: true,
      expiresAt: verified.payload.exp,
      remainingRuns: limiter.remainingRuns(verified.payload, now),
      ...riskMeta,
    });
  }

  const issue = limiter.checkAndRecordIssue(extractClientIp(request), now);
  if (!issue.allowed) return limitResponse(issue);

  const payload = createTicketPayload({ now, randomBytes: deps.randomBytes });
  const signed = await signTicket(payload, secret);
  return jsonResponse(
    {
      ok: true,
      reused: false,
      expiresAt: payload.exp,
      remainingRuns: limiter.remainingRuns(payload, now),
      ...riskMeta,
    },
    200,
    { 'set-cookie': serializeTicketCookie(signed, { secure: isSecure(request) }) },
  );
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

  const auth = await authenticate(request, deps);
  if (auth.response) return auth.response;
  const breaker = breakerOf(deps);
  const risk = await breaker.check(auth.now);
  if (risk.blocked) return riskControlResponse(risk.retryAfterSec);

  const decision = limiterOf(deps).consumeFolders({
    payload: auth.payload,
    clientIp: auth.clientIp,
    now: auth.now,
  });
  if (!decision.allowed) return limitResponse(decision);
  const headers = await ticketHeaders(request, auth, decision);

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps, client);
    const { count, folders } = await client.fetchFolders(mid, cookie);
    return jsonResponse(withSession({ ok: true, mid, count, folders }, cookie), 200, headers);
  } catch (error) {
    return handleUpstreamFailure(error, { auth, breaker, deps, headers });
  }
}

/**
 * GET /api/media-page?mediaId=<id>&pn=<n>&mid=<optional>
 * `pn=1` starts (and counts) one statistic run; later pages ride on it.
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

  const auth = await authenticate(request, deps);
  if (auth.response) return auth.response;
  const breaker = breakerOf(deps);
  const risk = await breaker.check(auth.now);
  if (risk.blocked) return riskControlResponse(risk.retryAfterSec);

  const decision = limiterOf(deps).consumeMediaPage({
    payload: auth.payload,
    mediaId,
    pn,
    clientIp: auth.clientIp,
    now: auth.now,
    nextRunId: randomId(deps.randomBytes),
  });
  if (!decision.allowed) return limitResponse(decision);
  const headers = await ticketHeaders(request, auth, decision);

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps, client);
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
      200,
      headers,
    );
  } catch (error) {
    return handleUpstreamFailure(error, { auth, breaker, deps, headers });
  }
}

/**
 * GET /api/part-duration?bvid=<bvid>&mid=<optional> — the full part list of a
 * video (`{index, title, duration}`; `duration` is null when upstream gives no
 * usable value). Needs an active run.
 * @param {Request} request
 * @param {{client?: ReturnType<typeof createBiliClient>, localSessionOnly?: boolean}} [deps]
 */
export async function handlePartDuration(request, deps = {}) {
  const url = new URL(request.url);
  const bvid = parseBvid(url.searchParams.get('bvid'));
  if (bvid === null) return errorResponse(400, 'input', 'bvid 格式不正确');
  const mid = parsePositiveId(url.searchParams.get('mid'));

  const auth = await authenticate(request, deps);
  if (auth.response) return auth.response;
  const breaker = breakerOf(deps);
  const risk = await breaker.check(auth.now);
  if (risk.blocked) return riskControlResponse(risk.retryAfterSec);

  const decision = limiterOf(deps).consumePartDuration({
    payload: auth.payload,
    clientIp: auth.clientIp,
    now: auth.now,
  });
  if (!decision.allowed) return limitResponse(decision);

  try {
    const client = makeClient(deps);
    const cookie = await resolveCookie(request, mid, deps, client);
    const parts = await client.fetchPartList(bvid, cookie);
    return jsonResponse(withSession({ ok: true, bvid, parts }, cookie));
  } catch (error) {
    return handleUpstreamFailure(error, { auth, breaker, deps });
  }
}
