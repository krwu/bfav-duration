import {
  ORIGIN_SPACE,
  buildApiHeaders,
  buildNavHeaders,
  buildCookie,
  parseSetCookie,
} from '../shared/fingerprint.js';
import { biliUrl } from '../shared/bili-query.js';

/** Structured upstream error, safe to map to an HTTP response. */
export class BiliApiError extends Error {
  constructor(stage, code, message) {
    super(String(message));
    this.name = 'BiliApiError';
    this.stage = stage;
    this.code = code;
  }
}

export const DEFAULT_LIMITS = Object.freeze({
  ps: 36,
  maxPages: 60,
  maxMedias: 2000,
  /** Cross-region (global) functions reaching a CN site need more headroom. */
  timeoutMs: 15000,
  retries: 2,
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
   * GET with retry on transport/HTTP failures only. Business `code != 0`
   * errors are handled by `requestJson` and are never retried.
   *
   * `bootstrap` passes `requireOk: false` (captcha / 412 pages may still carry
   * Set-Cookie), `attempts: 1` and a short timeout, then degrades locally.
   *
   * @param {{requireOk?: boolean, attempts?: number, timeout?: number}} [options]
   */
  async function transport(url, headers, stage, options = {}) {
    const {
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
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (requireOk && !response.ok) {
          throw new BiliApiError(stage, response.status, `HTTP ${response.status}`);
        }
        return response;
      } catch (error) {
        lastError = error;
        if (attempt < attempts - 1) await sleep(100 * 2 ** attempt);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (lastError instanceof BiliApiError) throw lastError;
    throw new BiliApiError(stage, 'network', `网络请求失败: ${String(lastError?.message ?? lastError)}`);
  }

  /** @param {Response} response */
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
      throw new BiliApiError(stage, body.code, body.message || 'B站接口返回错误');
    }
    return body;
  }

  async function requestJson(url, headers, stage) {
    const response = await transport(url, headers, stage);
    return readJson(response, stage);
  }

  /**
   * Initialization request. Only headers matter — the response body is often a
   * captcha page, but B站 still sets `buvid3` / `b_nut` there.
   *
   * @param {number|string|null} mid
   * @returns {Promise<string>} the anonymous Cookie header
   */
  async function bootstrap(mid) {
    const url = mid ? `${ORIGIN_SPACE}/${mid}` : `${ORIGIN_SPACE}/`;
    /** @type {Record<string, string>} */
    let harvested = {};
    // Best-effort, single short attempt. Datacenter/overseas egress IPs are
    // frequently blocked by B站 here; the API calls below still work with
    // locally generated anonymous fingerprints, so never fail the feature.
    try {
      const response = await transport(url, buildNavHeaders({ cookie: '' }), 'bootstrap', {
        requireOk: false,
        attempts: 1,
        timeout: 6000,
      });
      harvested = parseSetCookie(response?.headers);
    } catch (error) {
      console.error(
        '[fav-duration] bootstrap unavailable, using local fingerprints',
        JSON.stringify({ message: String(error?.message ?? error) }),
      );
    }
    return buildCookie(harvested, { now: Math.floor(now() / 1000), rng });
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
   * Supplement interface — first part (P1) duration for a multi-part video.
   * @param {string} bvid
   * @param {string} cookie
   * @returns {Promise<number>} seconds
   */
  async function fetchFirstPartDuration(bvid, cookie) {
    const url = biliUrl('/x/player/pagelist', { bvid }, false);
    const body = await requestJson(
      url,
      buildApiHeaders({ cookie, bvid, pagelist: true }),
      'pagelist',
    );
    const first = Array.isArray(body.data) ? body.data[0] : null;
    const duration = first?.duration;
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      throw new BiliApiError('pagelist', 'invalid-pagelist', 'pagelist 缺少有效的第 1P 时长');
    }
    return Math.floor(duration);
  }

  return {
    bootstrap,
    fetchFolders,
    fetchMediaPage,
    fetchAllMediaPages,
    fetchFirstPartDuration,
  };
}
