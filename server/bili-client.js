import {
  ORIGIN_WWW,
  buildApiHeaders,
  buildNavHeaders,
  buildXhrHeaders,
  buildCookie,
  parseCookieMap,
  parseSetCookie,
  serializeCookieMap,
} from '../shared/fingerprint.js';
import {
  GEN_WEB_TICKET_URL,
  WEB_TICKET_KEY_ID,
  parseWebTicket,
  webTicketHexSign,
} from '../shared/bili-ticket.js';
import { biliUrl } from '../shared/bili-query.js';

export const SPI_URL = 'https://api.bilibili.com/x/frontend/finger/spi';
export const RISK_HTTP_STATUSES = new Set([412, 429]);
export const RISK_BILI_CODES = new Set([-352, -412]);

/**
 * Check whether an HTTP status or Bilibili business code indicates upstream risk control.
 * @param {unknown} code
 * @returns {boolean}
 */
export function isRiskControlCode(code) {
  return typeof code === 'number' && (RISK_HTTP_STATUSES.has(code) || RISK_BILI_CODES.has(code));
}

/** Structured upstream error, safe to map to an HTTP response. */
export class BiliApiError extends Error {
  /**
   * @param {string} stage
   * @param {number|string} code
   * @param {string} message
   * @param {{riskControl?: boolean, httpStatus?: number|null}} [meta]
   */
  constructor(stage, code, message, meta = {}) {
    super(String(message));
    this.name = 'BiliApiError';
    this.stage = stage;
    this.code = code;
    this.isRiskControl = Boolean(meta.riskControl);
    this.httpStatus = meta.httpStatus ?? null;
  }
}

/** @param {unknown} error @returns {error is BiliApiError} */
export function isRiskControlError(error) {
  return error instanceof BiliApiError && error.isRiskControl === true;
}

export const DEFAULT_LIMITS = Object.freeze({
  ps: 36,
  maxPages: 60,
  maxMedias: 2000,
  /** Cross-region (global) functions reaching a CN site need more headroom. */
  timeoutMs: 15000,
  retries: 1,
});

/**
 * The only network boundary of the application. Everything that talks to
 * Bilibili goes through `fetchImpl`, which tests replace with a contract mock.
 *
 * @param {object} [deps]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now]          wall clock in ms (injectable)
 * @param {() => number} [deps.rng]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {number} [deps.timeoutMs]          0 disables the abort timer (tests)
 * @param {number} [deps.retries]
 */
export function createBiliClient(deps = {}) {
  const {
    fetchImpl = fetch,
    now = () => Date.now(),
    rng = Math.random,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timeoutMs = DEFAULT_LIMITS.timeoutMs,
    retries = DEFAULT_LIMITS.retries,
  } = deps;

  /**
   * HTTP request with retry ONLY on transport/network errors and HTTP 5xx.
   * All HTTP 4xx (including 412/429 risk control) and business errors are
   * never retried.
   *
   * @param {string} url
   * @param {Record<string, string>} headers
   * @param {string} stage
   * @param {{method?: string, requireOk?: boolean, attempts?: number, timeout?: number}} [options]
   */
  async function transport(url, headers, stage, options = {}) {
    const {
      method = 'GET',
      requireOk = true,
      attempts = retries + 1,
      timeout = timeoutMs,
    } = options;
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = timeout > 0 ? setTimeout(() => controller.abort(), timeout) : null;
      try {
        const response = await fetchImpl(url, {
          method,
          headers,
          signal: controller.signal,
        });
        if (requireOk && !response.ok) {
          throw new BiliApiError(stage, response.status, `HTTP ${response.status}`, {
            riskControl: RISK_HTTP_STATUSES.has(response.status),
            httpStatus: response.status,
          });
        }
        return response;
      } catch (error) {
        lastError = error;
        // Never retry HTTP 4xx (including 412/429) or non-HTTP BiliApiErrors.
        if (error instanceof BiliApiError && (error.httpStatus === null || error.httpStatus < 500)) {
          throw error;
        }
        if (attempt < attempts - 1) await sleep(100 * 2 ** attempt);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (lastError instanceof BiliApiError) throw lastError;
    throw new BiliApiError(stage, 'network', `网络请求失败: ${String(lastError?.message ?? lastError)}`);
  }

  /** @param {Response} response @param {string} stage */
  async function readJson(response, stage) {
    let body;
    try {
      body = await response.json();
    } catch (error) {
      throw new BiliApiError(stage, 'invalid-json', `响应不是合法 JSON: ${String(error)}`);
    }
    if (!body || typeof body !== 'object') {
      throw new BiliApiError(stage, 'invalid-json', '响应不是对象');
    }
    if (body.code !== 0) {
      throw new BiliApiError(stage, body.code, body.message || 'B站接口返回错误', {
        riskControl: RISK_BILI_CODES.has(body.code),
        httpStatus: response.status ?? null,
      });
    }
    return body;
  }

  async function requestJson(url, headers, stage, options = {}) {
    const response = await transport(url, headers, stage, options);
    return readJson(response, stage);
  }

  /**
   * Fetch a fresh `bili_ticket` via GenWebTicket.
   * Degrades to null on any failure (including risk control) so bootstrap-stage
   * blocks on datacenter egress IPs never trip the global circuit breaker.
   * @param {string} cookie
   * @returns {Promise<{ticket: string, expiresAt: number, setCookies: Record<string, string>}|null>}
   */
  async function requestWebTicket(cookie) {
    const ts = Math.floor(now() / 1000);
    const hexsign = await webTicketHexSign(ts);
    const url = `${GEN_WEB_TICKET_URL}?key_id=${WEB_TICKET_KEY_ID}&hexsign=${hexsign}&context%5Bts%5D=${ts}&csrf=`;
    const timeout = timeoutMs > 0 ? Math.min(timeoutMs, 6000) : 0;
    try {
      const response = await transport(
        url,
        buildXhrHeaders({ cookie }),
        'web-ticket',
        { method: 'POST', attempts: 1, timeout },
      );
      const setCookies = parseSetCookie(response?.headers);
      const payload = await response.json().catch((error) => {
        throw new BiliApiError('web-ticket', 'invalid-json', `响应不是合法 JSON: ${String(error)}`);
      });
      if (payload && typeof payload === 'object' && payload.code !== 0) {
        throw new BiliApiError(
          'web-ticket',
          payload.code,
          payload.message || `GenWebTicket code=${String(payload.code)}`,
          { riskControl: RISK_BILI_CODES.has(payload.code), httpStatus: response.status ?? null },
        );
      }
      const parsed = parseWebTicket(payload);
      return { ticket: parsed.ticket, expiresAt: parsed.expiresAt, setCookies };
    } catch (error) {
      console.error(
        '[fav-duration] web-ticket unavailable, continuing without ticket',
        JSON.stringify({
          message: String(error?.message ?? error),
          ...(isRiskControlError(error) ? { riskControl: true, code: error.code } : {}),
        }),
      );
      return null;
    }
  }

  /**
   * Full anonymous initialization matching `re-xxm`:
   *  1. Best-effort `GET https://www.bilibili.com/` to harvest Set-Cookie
   *     (412 here is expected on datacenter IPs and NEVER trips risk control).
   *  2. `GET /x/frontend/finger/spi` for server-issued `buvid3`/`buvid4`
   *     (any failure, including risk control, degrades to local fingerprints).
   *  3. `POST GenWebTicket` for `bili_ticket` + `bili_ticket_expires`
   *     (any failure, including risk control, degrades to no ticket).
   *  4. Fill any missing device fingerprints locally.
   *
   * @param {number|string|null} [_mid]
   * @returns {Promise<string>} the anonymous Cookie header
   */
  async function bootstrap(_mid = null) {
    /** @type {Record<string, string>} */
    const harvested = {};
    const homeTimeout = timeoutMs > 0 ? Math.min(timeoutMs, 5000) : 0;
    const apiTimeout = timeoutMs > 0 ? Math.min(timeoutMs, 6000) : 0;

    // 1. Home navigation (best-effort; 412 never trips circuit breaker)
    try {
      const homeRes = await transport(`${ORIGIN_WWW}/`, buildNavHeaders({ cookie: '' }), 'bootstrap', {
        requireOk: false,
        attempts: 1,
        timeout: homeTimeout,
      });
      Object.assign(harvested, parseSetCookie(homeRes?.headers));
      if (homeRes && !homeRes.ok) {
        console.error(
          '[fav-duration] bootstrap home degraded',
          JSON.stringify({ status: homeRes.status }),
        );
      }
    } catch (error) {
      console.error(
        '[fav-duration] bootstrap unavailable, using local fingerprints',
        JSON.stringify({ message: String(error?.message ?? error) }),
      );
    }

    // 2. finger/spi for server-issued buvid3 / buvid4
    try {
      const spiRes = await transport(
        SPI_URL,
        buildXhrHeaders({ cookie: serializeCookieMap(harvested) }),
        'spi',
        { attempts: 1, timeout: apiTimeout },
      );
      Object.assign(harvested, parseSetCookie(spiRes?.headers));
      const spiBody = await readJson(spiRes, 'spi');
      const data = spiBody.data;
      if (data && typeof data === 'object') {
        if (typeof data.b_3 === 'string' && data.b_3) harvested.buvid3 = data.b_3;
        if (typeof data.b_4 === 'string' && data.b_4) harvested.buvid4 = data.b_4;
      }
    } catch (error) {
      console.error(
        '[fav-duration] finger/spi unavailable, using local fingerprints',
        JSON.stringify({
          message: String(error?.message ?? error),
          ...(isRiskControlError(error) ? { riskControl: true, code: error.code } : {}),
        }),
      );
    }

    // 3. GenWebTicket for bili_ticket
    const ticket = await requestWebTicket(serializeCookieMap(harvested));
    if (ticket) {
      Object.assign(harvested, ticket.setCookies);
      harvested.bili_ticket = ticket.ticket;
      harvested.bili_ticket_expires = String(ticket.expiresAt);
    }

    const nowMs = now();
    return buildCookie(harvested, { now: Math.floor(nowMs / 1000), nowMs, rng });
  }

  /**
   * Refresh only `bili_ticket` on an existing anonymous cookie string.
   * Degrades to returning `cookie` on any failure, including risk control.
   * @param {string} cookie
   * @returns {Promise<string>}
   */
  async function refreshWebTicket(cookie) {
    const ticket = await requestWebTicket(cookie);
    if (!ticket) return cookie;
    const map = {
      ...parseCookieMap(cookie),
      ...ticket.setCookies,
      bili_ticket: ticket.ticket,
      bili_ticket_expires: String(ticket.expiresAt),
    };
    return serializeCookieMap(map);
  }

  /**
   * Interface 1 — list public favorite folders of a user.
   * @param {number|string} mid
   * @param {string} cookie
   */
  async function fetchFolders(mid, cookie) {
    const url = biliUrl('/x/v3/fav/folder/created/list-all', { up_mid: mid });
    const body = await requestJson(url, buildApiHeaders({ cookie, mid }), 'folders');
    const data = body.data;
    if (!data || typeof data !== 'object' || !Array.isArray(data.list)) {
      throw new BiliApiError('folders', 'invalid-data', '收藏夹列表缺少 data.list');
    }
    return {
      count: typeof data.count === 'number' ? data.count : data.list.length,
      folders: data.list.map((folder) => ({
        mediaId: folder?.id ?? null,
        fid: folder?.fid ?? null,
        title: folder?.title ?? '',
        mediaCount: folder?.media_count ?? 0,
      })),
    };
  }

  /**
   * Interface 3 — one page of a folder's videos.
   * @param {number|string} mediaId
   * @param {number} pn
   * @param {string} cookie
   * @param {{mid?: number|string|null, fid?: number|string|null}} [ctx]
   */
  async function fetchMediaPage(mediaId, pn, cookie, ctx = {}) {
    const url = biliUrl('/x/v3/fav/resource/list', {
      media_id: mediaId,
      pn,
      ps: DEFAULT_LIMITS.ps,
      keyword: '',
      order: 'mtime',
      type: 0,
      tid: 0,
      platform: 'web',
    });
    const headers = buildApiHeaders({ cookie, mid: ctx.mid, fid: ctx.fid });
    const body = await requestJson(url, headers, 'media');
    const data = body.data;
    if (!data || typeof data !== 'object') {
      throw new BiliApiError('media', 'invalid-data', '收藏夹视频列表缺少 data');
    }
    const rawInfo = data.info ?? {};
    return {
      info: {
        id: rawInfo.id ?? mediaId,
        fid: rawInfo.fid ?? null,
        mid: rawInfo.mid ?? null,
        title: rawInfo.title ?? '',
        cover: rawInfo.cover ?? '',
        mediaCount: rawInfo.media_count ?? 0,
      },
      medias: Array.isArray(data.medias) ? data.medias : [],
      hasMore: Boolean(data.has_more),
    };
  }

  /**
   * Follow `has_more` until the folder is exhausted or a safety limit hits.
   * @param {number|string} mediaId
   * @param {string} cookie
   * @param {{mid?: number|string|null, fid?: number|string|null, maxPages?: number,
   *          maxMedias?: number, shouldStop?: (pn: number) => boolean}} [opts]
   */
  async function fetchAllMediaPages(mediaId, cookie, opts = {}) {
    const {
      mid = null,
      fid = null,
      maxPages = DEFAULT_LIMITS.maxPages,
      maxMedias = DEFAULT_LIMITS.maxMedias,
      shouldStop = () => false,
    } = opts;
    const pages = [];
    let truncated = false;
    let total = 0;
    // The folder's `fid` is only known after the first page; carry it into the
    // Referer of subsequent pages to match a real browser request.
    let effectiveFid = fid;

    for (let pn = 1; pn <= maxPages; pn += 1) {
      if (shouldStop(pn)) {
        truncated = true;
        break;
      }
      const page = await fetchMediaPage(mediaId, pn, cookie, { mid, fid: effectiveFid });
      pages.push(page);
      if (effectiveFid == null && page.info?.fid != null) effectiveFid = page.info.fid;
      total += page.medias.length;
      if (!page.hasMore) break;
      if (total >= maxMedias || pn === maxPages) {
        truncated = true;
        break;
      }
    }
    return { pages, truncated };
  }

  /**
   * Supplement interface — the full part list of a video.
   *
   * Every entry is normalized to `{index, title, duration}`; a part whose
   * duration is missing / non-numeric / non-positive keeps `duration: null`
   * so the browser can render it as "时长无效" instead of dropping the video.
   *
   * @param {string} bvid
   * @param {string} cookie
   * @returns {Promise<Array<{index: number, title: string, duration: number|null}>>}
   */
  async function fetchPartList(bvid, cookie) {
    const url = biliUrl('/x/player/pagelist', { bvid }, false);
    const body = await requestJson(
      url,
      buildApiHeaders({ cookie, bvid, pagelist: true }),
      'pagelist',
    );
    const data = body.data;
    if (!Array.isArray(data) || data.length === 0) {
      throw new BiliApiError('pagelist', 'invalid-pagelist', 'pagelist 未返回任何分P');
    }
    const parts = data.map((raw, position) => {
      const rawIndex = raw?.page;
      const index =
        typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 1
          ? Math.floor(rawIndex)
          : position + 1;
      const rawTitle = raw?.part;
      const title =
        typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : `P${index}`;
      const rawDuration = raw?.duration;
      const duration =
        typeof rawDuration === 'number' && Number.isFinite(rawDuration) && rawDuration > 0
          ? Math.floor(rawDuration)
          : null;
      return { index, title, duration };
    });
    parts.sort((a, b) => a.index - b.index);
    return parts;
  }

  return {
    bootstrap,
    refreshWebTicket,
    fetchFolders,
    fetchMediaPage,
    fetchAllMediaPages,
    fetchPartList,
  };
}
