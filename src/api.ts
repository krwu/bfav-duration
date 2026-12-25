import type { Folder } from './reducer';
import { SESSION_HEADER } from '../shared/session.js';
import {
  RISK_COOLDOWN_MS,
  loadRiskBlockedUntil,
  saveRiskBlockedUntil,
  type KeyValueStore,
} from './storage';

export const RISK_LIMIT_MESSAGE = '上游限频，请10分钟后再尝试';

export class RiskControlError extends Error {
  retryAfterSec: number;
  blockedUntil: number;

  constructor(message: string, retryAfterSec: number, blockedUntil: number) {
    super(message);
    this.name = 'RiskControlError';
    this.retryAfterSec = retryAfterSec;
    this.blockedUntil = blockedUntil;
  }
}

export function isRiskControlError(error: unknown): error is RiskControlError {
  return error instanceof RiskControlError;
}

interface ApiErrorBody {
  ok?: boolean;
  message?: string;
  error?: { stage?: string; code?: string | number; message?: string; retryAfter?: number };
  session?: string | null;
}

function isRiskControlPayload(status: number, body: unknown): boolean {
  const err = body && typeof body === 'object' ? (body as ApiErrorBody).error : undefined;
  const stage = err?.stage;
  const code = err?.code;
  if (stage === 'risk-control' || code === 'upstream-risk-control') return true;
  if (stage === 'bootstrap') return false;
  return status === 412 || code === -352 || code === -412 || code === 412;
}

/** Turn an upstream failure into a short, user-facing Chinese message. */
export function normalizeError(status: number, body: unknown): string {
  const parsed =
    body && typeof body === 'object' ? (body as ApiErrorBody) : null;
  const err = parsed?.error;
  const stage = err?.stage;
  const code = err?.code;
  const message = err?.message ?? parsed?.message ?? '';

  if (status === 400) return message || '输入有误，请检查 mid / 收藏夹 id';
  // Rate limit: the server already words the wait time; keep it verbatim.
  if (status === 429) {
    const retryAfter = err?.retryAfter;
    return (
      message ||
      (retryAfter ? `操作过于频繁，请约 ${retryAfter} 秒后再试` : '操作过于频繁，请稍后再试')
    );
  }
  if (status === 403 && stage === 'auth') return '访问凭据无效或已过期，请刷新页面后重试';
  if (status === 403 && stage === 'run') return message || '统计会话已失效，请重新开始统计';
  if (isRiskControlPayload(status, body)) return RISK_LIMIT_MESSAGE;
  // Keep the upstream detail visible — a datacenter IP can fail the init
  // request for many different reasons and a generic message hides the cause.
  if (stage === 'bootstrap') {
    return message ? `无法初始化 B 站会话：${message}` : '无法初始化 B 站会话，请稍后重试';
  }
  if (code === -404) {
    // A pagelist -404 means the video itself is gone, not the folder.
    return stage === 'pagelist' ? message || '稿件不存在或已失效' : '收藏夹不存在或为私密收藏夹';
  }
  if (stage === 'media' || stage === 'pagelist' || stage === 'folders') {
    return message || '获取数据失败，请稍后重试';
  }
  return message || '请求失败，请稍后重试';
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function sessionInit(session?: string | null): RequestInit {
  const headers: Record<string, string> = {};
  if (session) headers[SESSION_HEADER] = session;
  // The visit ticket is an HttpOnly cookie; send it on every API call.
  return { headers, credentials: 'same-origin' };
}

async function send(
  url: string,
  fetchImpl: typeof fetch,
  session?: string | null,
): Promise<{ res: Response; body: unknown }> {
  let res: Response;
  try {
    res = await fetchImpl(url, sessionInit(session));
  } catch {
    throw new Error('网络请求失败，请稍后重试');
  }
  return { res, body: await readJson(res) };
}

function isAuthFailure(res: Response, body: unknown): boolean {
  return res.status === 403 && (body as ApiErrorBody | null)?.error?.stage === 'auth';
}

export interface ApiClientOptions {
  now?: () => number;
  store?: KeyValueStore | null;
}

/**
 * Request (or reuse) the visit ticket cookie. Reusing keeps the used quota, so
 * calling this on every page load never resets the rate limit.
 */
export async function acquireTicket(
  fetchImpl: typeof fetch = fetch,
  opts: ApiClientOptions = {},
): Promise<{ reused: boolean; remainingRuns: number; riskBlocked: boolean; riskRetryAfter?: number }> {
  const now = opts.now ?? (() => Date.now());
  let res: Response;
  try {
    res = await fetchImpl('/api/ticket', { credentials: 'same-origin' });
  } catch {
    throw new Error('网络请求失败，请稍后重试');
  }
  const body = await readJson(res);
  const parsed = body && typeof body === 'object' ? (body as ApiErrorBody & Record<string, unknown>) : null;
  if (!res.ok || parsed?.ok === false) throw new Error(normalizeError(res.status, body));
  const riskBlocked = Boolean(parsed?.riskBlocked);
  const riskRetryAfter =
    typeof parsed?.riskRetryAfter === 'number' && Number.isFinite(parsed.riskRetryAfter)
      ? parsed.riskRetryAfter
      : undefined;
  if (riskBlocked) {
    const waitMs = riskRetryAfter && riskRetryAfter > 0 ? riskRetryAfter * 1000 : RISK_COOLDOWN_MS;
    saveRiskBlockedUntil(now() + waitMs, opts.store);
  }
  return {
    reused: Boolean(parsed?.reused),
    remainingRuns: Number(parsed?.remainingRuns) || 0,
    riskBlocked,
    ...(riskRetryAfter !== undefined ? { riskRetryAfter } : {}),
  };
}

async function request(
  url: string,
  fetchImpl: typeof fetch,
  session?: string | null,
  opts: ApiClientOptions = {},
): Promise<unknown> {
  const now = opts.now ?? (() => Date.now());
  const blockedUntil = loadRiskBlockedUntil(now(), opts.store);
  if (blockedUntil !== null) {
    const retryAfterSec = Math.max(1, Math.ceil((blockedUntil - now()) / 1000));
    throw new RiskControlError(RISK_LIMIT_MESSAGE, retryAfterSec, blockedUntil);
  }

  let { res, body } = await send(url, fetchImpl, session);
  // Missing / expired ticket (e.g. a tab left open past its lifetime): get a
  // fresh one and retry once. Rate-limit (429) and risk-control responses are never retried.
  if (isAuthFailure(res, body)) {
    await acquireTicket(fetchImpl, opts).catch(() => undefined);
    ({ res, body } = await send(url, fetchImpl, session));
  }
  const failed =
    !res.ok || (body !== null && typeof body === 'object' && (body as ApiErrorBody).ok === false);
  if (failed) {
    if (isRiskControlPayload(res.status, body)) {
      const retryAfterRaw = Number((body as ApiErrorBody | null)?.error?.retryAfter);
      const retryAfterSec =
        Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
          ? Math.ceil(retryAfterRaw)
          : Math.ceil(RISK_COOLDOWN_MS / 1000);
      const until = now() + retryAfterSec * 1000;
      saveRiskBlockedUntil(until, opts.store);
      throw new RiskControlError(RISK_LIMIT_MESSAGE, retryAfterSec, until);
    }
    throw new Error(normalizeError(res.status, body));
  }
  return body;
}

export async function getFolders(
  mid: number,
  fetchImpl: typeof fetch = fetch,
  session?: string | null,
  opts: ApiClientOptions = {},
): Promise<{ count: number; folders: Folder[]; session: string | null }> {
  const body = (await request(
    `/api/folders?mid=${encodeURIComponent(String(mid))}`,
    fetchImpl,
    session,
    opts,
  )) as {
    count: number;
    folders: Folder[];
    session?: string | null;
  };
  return {
    count: body.count ?? 0,
    folders: Array.isArray(body.folders) ? body.folders : [],
    session: typeof body.session === 'string' ? body.session : null,
  };
}

export interface MediaPage {
  info: { id: number | string; fid: number | null; mid: number | null; title: string; cover: string; mediaCount: number };
  medias: Array<Record<string, unknown>>;
  hasMore: boolean;
  pn: number;
  session: string | null;
}

export async function getMediaPage(
  params: { mediaId: number; pn: number; mid?: number | null; session?: string | null },
  fetchImpl: typeof fetch = fetch,
  opts: ApiClientOptions = {},
): Promise<MediaPage> {
  const query = new URLSearchParams({
    mediaId: String(params.mediaId),
    pn: String(params.pn),
  });
  if (params.mid) query.set('mid', String(params.mid));
  const body = (await request(`/api/media-page?${query.toString()}`, fetchImpl, params.session, opts)) as MediaPage & {
    session?: string | null;
  };
  return {
    info: body.info,
    medias: Array.isArray(body.medias) ? (body.medias as Array<Record<string, unknown>>) : [],
    hasMore: Boolean(body.hasMore),
    pn: body.pn,
    session: typeof body.session === 'string' ? body.session : params.session ?? null,
  };
}

export interface PartInfo {
  index: number;
  title: string;
  duration: number | null;
}

export async function getPartList(
  params: { bvid: string; mid?: number | null; session?: string | null },
  fetchImpl: typeof fetch = fetch,
  opts: ApiClientOptions = {},
): Promise<{ bvid: string; parts: PartInfo[]; session: string | null }> {
  const query = new URLSearchParams({ bvid: params.bvid });
  if (params.mid) query.set('mid', String(params.mid));
  const body = (await request(`/api/part-duration?${query.toString()}`, fetchImpl, params.session, opts)) as {
    bvid?: string;
    parts?: unknown;
    session?: string | null;
  };
  const parts = Array.isArray(body.parts)
    ? (body.parts as Array<Record<string, unknown>>)
        .filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === 'object')
        .map((part) => ({
          index: Number(part.index),
          title: typeof part.title === 'string' ? part.title : '',
          duration:
            typeof part.duration === 'number' && Number.isFinite(part.duration) && part.duration > 0
              ? Math.floor(part.duration)
              : null,
        }))
    : [];
  return {
    bvid: body.bvid ?? params.bvid,
    parts,
    session: typeof body.session === 'string' ? body.session : params.session ?? null,
  };
}
