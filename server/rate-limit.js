/**
 * Run-based rate limiter. A "run" is one folder statistic: the first
 * `media-page?pn=1` call starts it (counts once), and the following pages and
 * part lookups ride on the active run without consuming more quota.
 *
 * State lives in two places that are merged on every request:
 *  - the signed ticket cookie (survives cold starts / other instances),
 *  - instance memory (survives concurrent requests that carry a stale cookie).
 * There is no database or KV; everything is bounded and time-injected.
 */

export const DEFAULT_RATE_LIMIT_POLICY = Object.freeze({
  runWindowMs: 10 * 60 * 1000,
  maxRunsPerWindow: 5,
  activeRunTtlMs: 10 * 60 * 1000,
  maxPagesPerRun: 60,
  maxPartsPerRun: 500,
  foldersBurstWindowMs: 10_000,
  maxFoldersPerBurst: 4,
  foldersWindowMs: 10 * 60 * 1000,
  maxFoldersPerWindow: 15,
  ipTicketWindowMs: 10 * 60 * 1000,
  maxNewTicketsPerIp: 5,
  ipRunWindowMs: 10 * 60 * 1000,
  maxRunsPerIpWindow: 10,
  ipBurstWindowMs: 10_000,
  maxRequestsPerIpBurst: 80,
});

/** @param {number} ms */
const seconds = (ms) => Math.max(1, Math.ceil(ms / 1000));

/** @param {string} what @param {number} retryAfterSec */
const waitText = (what, retryAfterSec) => {
  const minutes = Math.ceil(retryAfterSec / 60);
  const wait = retryAfterSec > 60 ? `${minutes} 分钟` : `${retryAfterSec} 秒`;
  return `${what}，请约 ${wait}后再试`;
};

/**
 * @param {{policy?: Partial<typeof DEFAULT_RATE_LIMIT_POLICY>, maxEntries?: number}} [options]
 */
export function createRateLimiter({ policy = {}, maxEntries = 5000 } = {}) {
  const cfg = { ...DEFAULT_RATE_LIMIT_POLICY, ...policy };
  /** @type {Map<string, any>} */
  const tickets = new Map();
  /** @type {Map<string, number[]>} */
  const ipIssues = new Map();
  /** @type {Map<string, number[]>} */
  const ipRuns = new Map();
  /** @type {Map<string, number[]>} */
  const ipBursts = new Map();

  /** @param {Map<string, unknown>} map */
  function bound(map) {
    while (map.size > maxEntries) map.delete(map.keys().next().value);
  }

  /** Newest `windowMs` of a time list. */
  const recent = (list, now, windowMs) => list.filter((t) => t > now - windowMs);

  /** @param {Map<string, number[]>} map */
  function listOf(map, key, now, windowMs) {
    const list = recent(map.get(key) ?? [], now, windowMs);
    map.set(key, list);
    return list;
  }

  const deny = (status, stage, code, message, retryAfterSec) => ({
    allowed: false,
    status,
    stage,
    code,
    message,
    retryAfterSec,
  });

  /** @param {number[]} list oldest first */
  const retryFor = (list, now, windowMs) => seconds(list[0] + windowMs - now);

  function checkIpBurst(clientIp, now) {
    if (!clientIp) return null;
    const list = listOf(ipBursts, clientIp, now, cfg.ipBurstWindowMs);
    if (list.length >= cfg.maxRequestsPerIpBurst) {
      const retryAfterSec = retryFor(list, now, cfg.ipBurstWindowMs);
      return deny(429, 'rate-limit', 'ip-rate-limited', waitText('当前网络请求过于频繁', retryAfterSec), retryAfterSec);
    }
    list.push(now);
    bound(ipBursts);
    return null;
  }

  /** Merge cookie state with instance memory; the cookie is never trusted to reset anything. */
  function merge(payload, now) {
    const mem = tickets.get(payload.id);
    // Multiset union: the cookie and the memory copy normally describe the same
    // sequence (one a stale prefix of the other), so keep the larger count per
    // timestamp. A plain Set would fold two events in the same millisecond.
    const union = (a, b, windowMs) => {
      const counts = new Map();
      for (const list of [a ?? [], b ?? []]) {
        const local = new Map();
        for (const t of list) local.set(t, (local.get(t) ?? 0) + 1);
        for (const [t, c] of local) counts.set(t, Math.max(counts.get(t) ?? 0, c));
      }
      const out = [];
      for (const [t, c] of counts) if (t > now - windowMs) for (let i = 0; i < c; i += 1) out.push(t);
      return out.sort((x, y) => x - y);
    };
    const runs = union(payload.runs, mem?.runs, cfg.runWindowMs);
    const folders = union(payload.folders, mem?.folders, cfg.foldersWindowMs);
    const memRunNewer = mem && (mem.runExp ?? 0) > (payload.runExp ?? 0);
    const run = memRunNewer
      ? { runId: mem.runId, runMedia: mem.runMedia, runExp: mem.runExp }
      : { runId: payload.runId ?? null, runMedia: payload.runMedia ?? null, runExp: payload.runExp ?? 0 };
    const sameRun = mem && mem.runId === run.runId;
    return {
      payload: { ...payload, runs, folders, ...run },
      pages: sameRun ? mem.pages ?? 0 : 0,
      parts: sameRun ? mem.parts ?? 0 : 0,
    };
  }

  function remember(state) {
    tickets.delete(state.payload.id);
    tickets.set(state.payload.id, {
      runs: state.payload.runs,
      folders: state.payload.folders,
      runId: state.payload.runId,
      runMedia: state.payload.runMedia,
      runExp: state.payload.runExp,
      pages: state.pages,
      parts: state.parts,
    });
    bound(tickets);
  }

  const hasActiveRun = (payload, now) => Boolean(payload.runId) && payload.runExp > now;

  return {
    policy: cfg,

    /** Quota left in the current window (for `/api/ticket` responses). */
    remainingRuns(payload, now) {
      const { payload: merged } = merge(payload, now);
      return Math.max(0, cfg.maxRunsPerWindow - merged.runs.length);
    },

    /** @param {string|null} clientIp @param {number} now */
    checkAndRecordIssue(clientIp, now) {
      if (!clientIp) return { allowed: true };
      const list = listOf(ipIssues, clientIp, now, cfg.ipTicketWindowMs);
      if (list.length >= cfg.maxNewTicketsPerIp) {
        const retryAfterSec = retryFor(list, now, cfg.ipTicketWindowMs);
        return deny(429, 'rate-limit', 'ip-ticket-limit', waitText('当前网络领取访问凭据过于频繁', retryAfterSec), retryAfterSec);
      }
      list.push(now);
      bound(ipIssues);
      return { allowed: true };
    },

    /** `/api/folders`: burst + window limits. Always changes the cookie. */
    consumeFolders({ payload, clientIp = null, now }) {
      const burst = checkIpBurst(clientIp, now);
      if (burst) return burst;
      const state = merge(payload, now);
      const inBurst = recent(state.payload.folders, now, cfg.foldersBurstWindowMs);
      if (inBurst.length >= cfg.maxFoldersPerBurst) {
        const retryAfterSec = retryFor(inBurst, now, cfg.foldersBurstWindowMs);
        return deny(429, 'rate-limit', 'rate-limited', waitText('查询收藏夹过于频繁', retryAfterSec), retryAfterSec);
      }
      if (state.payload.folders.length >= cfg.maxFoldersPerWindow) {
        const retryAfterSec = retryFor(state.payload.folders, now, cfg.foldersWindowMs);
        return deny(429, 'rate-limit', 'rate-limited', waitText('查询收藏夹过于频繁', retryAfterSec), retryAfterSec);
      }
      state.payload = { ...state.payload, folders: [...state.payload.folders, now] };
      remember(state);
      return { allowed: true, changed: true, payload: state.payload };
    },

    /** `/api/media-page`: `pn=1` starts (and counts) a run; later pages ride on it. */
    consumeMediaPage({ payload, mediaId, pn, clientIp = null, now, nextRunId }) {
      const burst = checkIpBurst(clientIp, now);
      if (burst) return burst;
      const state = merge(payload, now);

      if (pn === 1) {
        if (state.payload.runs.length >= cfg.maxRunsPerWindow) {
          const retryAfterSec = retryFor(state.payload.runs, now, cfg.runWindowMs);
          return deny(
            429,
            'rate-limit',
            'run-limit',
            waitText(`统计过于频繁（${cfg.runWindowMs / 60000} 分钟内最多统计 ${cfg.maxRunsPerWindow} 次）`, retryAfterSec),
            retryAfterSec,
          );
        }
        if (clientIp) {
          const list = listOf(ipRuns, clientIp, now, cfg.ipRunWindowMs);
          if (list.length >= cfg.maxRunsPerIpWindow) {
            const retryAfterSec = retryFor(list, now, cfg.ipRunWindowMs);
            return deny(429, 'rate-limit', 'ip-run-limit', waitText('当前网络统计过于频繁', retryAfterSec), retryAfterSec);
          }
          list.push(now);
          bound(ipRuns);
        }
        state.payload = {
          ...state.payload,
          runs: [...state.payload.runs, now],
          runId: nextRunId,
          runMedia: mediaId,
          runExp: now + cfg.activeRunTtlMs,
        };
        state.pages = 1;
        state.parts = 0;
        remember(state);
        return { allowed: true, changed: true, payload: state.payload };
      }

      if (!hasActiveRun(state.payload, now) || state.payload.runMedia !== mediaId) {
        return deny(403, 'run', 'missing-run', '请先开始统计该收藏夹后再翻页', 0);
      }
      if (pn > cfg.maxPagesPerRun || state.pages >= cfg.maxPagesPerRun) {
        return deny(429, 'rate-limit', 'run-too-large', '本次统计的收藏夹分页过多，已达到上限', 0);
      }
      state.pages += 1;
      remember(state);
      return { allowed: true, changed: false, payload: state.payload };
    },

    /** `/api/part-duration`: needs an active run, never consumes run quota. */
    consumePartDuration({ payload, clientIp = null, now }) {
      const burst = checkIpBurst(clientIp, now);
      if (burst) return burst;
      const state = merge(payload, now);
      if (!hasActiveRun(state.payload, now)) {
        return deny(403, 'run', 'missing-run', '请先开始统计收藏夹后再查询多 P 时长', 0);
      }
      if (state.parts >= cfg.maxPartsPerRun) {
        return deny(429, 'rate-limit', 'run-too-large', '本次统计的多 P 查询过多，已达到上限', 0);
      }
      state.parts += 1;
      remember(state);
      return { allowed: true, changed: false, payload: state.payload };
    },
  };
}

/** Shared per-instance limiter; tests inject their own via `deps.rateLimiter`. */
export const defaultRateLimiter = createRateLimiter();
