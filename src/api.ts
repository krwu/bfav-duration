import type { Folder } from './reducer';
import { SESSION_HEADER } from '../shared/session.js';

interface ApiErrorBody {
  ok?: boolean;
  message?: string;
  error?: { stage?: string; code?: string | number; message?: string; retryAfter?: number };
  session?: string | null;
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
  // Keep the upstream detail visible — a datacenter IP can fail the init
  // request for many different reasons and a generic message hides the cause.
  if (stage === 'bootstrap') {
    return message ? `无法初始化 B 站会话：${message}` : '无法初始化 B 站会话，请稍后重试';
  }
  if (code === -352 || code === -412 || code === 412) return 'B 站触发风控校验，请稍后重试';
  if (code === -404) return '收藏夹不存在或为私密收藏夹';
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

/**
 * Request (or reuse) the visit ticket cookie. Reusing keeps the used quota, so
 * calling this on every page load never resets the rate limit.
 */
export async function acquireTicket(
  fetchImpl: typeof fetch = fetch,
): Promise<{ reused: boolean; remainingRuns: number }> {
  let res: Response;
  try {
    res = await fetchImpl('/api/ticket', { credentials: 'same-origin' });
  } catch {
    throw new Error('网络请求失败，请稍后重试');
  }
  const body = await readJson(res);
  const parsed = body && typeof body === 'object' ? (body as ApiErrorBody & Record<string, unknown>) : null;
  if (!res.ok || parsed?.ok === false) throw new Error(normalizeError(res.status, body));
  return { reused: Boolean(parsed?.reused), remainingRuns: Number(parsed?.remainingRuns) || 0 };
}

async function request(url: string, fetchImpl: typeof fetch, session?: string | null): Promise<unknown> {
  let { res, body } = await send(url, fetchImpl, session);
  // Missing / expired ticket (e.g. a tab left open past its lifetime): get a
  // fresh one and retry once. Rate-limit (429) responses are never retried.
  if (isAuthFailure(res, body)) {
    await acquireTicket(fetchImpl).catch(() => undefined);
    ({ res, body } = await send(url, fetchImpl, session));
  }
  const failed =
    !res.ok || (body !== null && typeof body === 'object' && (body as ApiErrorBody).ok === false);
  if (failed) throw new Error(normalizeError(res.status, body));
  return body;
}

export async function getFolders(
  mid: number,
  fetchImpl: typeof fetch = fetch,
  session?: string | null,
): Promise<{ count: number; folders: Folder[]; session: string | null }> {
  const body = (await request(
    `/api/folders?mid=${encodeURIComponent(String(mid))}`,
    fetchImpl,
    session,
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
): Promise<MediaPage> {
  const query = new URLSearchParams({
    mediaId: String(params.mediaId),
    pn: String(params.pn),
  });
  if (params.mid) query.set('mid', String(params.mid));
  const body = (await request(`/api/media-page?${query.toString()}`, fetchImpl, params.session)) as MediaPage & {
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

export async function getPartDuration(
  params: { bvid: string; mid?: number | null; session?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<{ bvid: string; duration: number; session: string | null }> {
  const query = new URLSearchParams({ bvid: params.bvid });
  if (params.mid) query.set('mid', String(params.mid));
  const body = (await request(`/api/part-duration?${query.toString()}`, fetchImpl, params.session)) as {
    bvid?: string;
    duration: number;
    session?: string | null;
  };
  return {
    bvid: body.bvid ?? params.bvid,
    duration: body.duration,
    session: typeof body.session === 'string' ? body.session : params.session ?? null,
  };
}
