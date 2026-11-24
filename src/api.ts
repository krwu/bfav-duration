import type { Folder, Summary } from './reducer';

interface ApiErrorBody {
  ok?: boolean;
  message?: string;
  error?: { stage?: string; code?: string | number; message?: string };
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

async function request(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url);
  } catch {
    throw new Error('网络请求失败，请稍后重试');
  }
  const body = await readJson(res);
  const failed =
    !res.ok || (body !== null && typeof body === 'object' && (body as ApiErrorBody).ok === false);
  if (failed) throw new Error(normalizeError(res.status, body));
  return body;
}

export async function getFolders(
  mid: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ count: number; folders: Folder[] }> {
  const body = (await request(`/api/folders?mid=${encodeURIComponent(String(mid))}`, fetchImpl)) as {
    count: number;
    folders: Folder[];
  };
  return { count: body.count ?? 0, folders: Array.isArray(body.folders) ? body.folders : [] };
}

export interface SummaryParams {
  mediaId: number;
  allParts: boolean;
  mid?: number | null;
}

export async function getSummary(
  params: SummaryParams,
  fetchImpl: typeof fetch = fetch,
): Promise<Summary> {
  const query = new URLSearchParams({
    mediaId: String(params.mediaId),
    allParts: params.allParts ? '1' : '0',
  });
  if (params.mid) query.set('mid', String(params.mid));
  return (await request(`/api/summary?${query.toString()}`, fetchImpl)) as Summary;
}
