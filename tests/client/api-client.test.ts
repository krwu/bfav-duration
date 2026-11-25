import { describe, it, expect, vi } from 'vitest';
import { acquireTicket, getFolders, getMediaPage, getPartDuration, normalizeError } from '../../src/api';
import { SESSION_HEADER } from '../../shared/session.js';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('normalizeError', () => {
  it('maps risk-control codes to a friendly message', () => {
    for (const code of [-352, -412, 412]) {
      expect(normalizeError(502, { ok: false, error: { stage: 'media', code, message: 'raw' } })).toContain(
        '风控',
      );
    }
  });

  it('maps -404 to a private/missing folder message', () => {
    expect(normalizeError(502, { error: { stage: 'folders', code: -404, message: '啥都木有' } })).toContain(
      '私密',
    );
  });

  it('maps a bootstrap stage to a session message and keeps the upstream detail', () => {
    const text = normalizeError(502, { error: { stage: 'bootstrap', code: 412, message: 'HTTP 412' } });
    expect(text).toContain('初始化');
    expect(text).toContain('HTTP 412');
    // bootstrap must not be swallowed by the generic 412 risk-control branch
    expect(text).not.toContain('触发风控');
  });

  it('falls back to a generic bootstrap message when upstream gives none', () => {
    expect(normalizeError(502, { error: { stage: 'bootstrap', code: 'network' } })).toContain('初始化');
  });

  it('maps 400 to an input message', () => {
    expect(normalizeError(400, { error: { stage: 'input', code: 'invalid-input', message: 'mid 必须是正整数' } })).toContain(
      'mid',
    );
  });

  it('falls back to the upstream message and then to a generic message', () => {
    expect(normalizeError(502, { error: { stage: 'media', code: 'network', message: '连接超时' } })).toBe(
      '连接超时',
    );
    expect(normalizeError(500, null)).toContain('请求失败');
  });
});

describe('getFolders', () => {
  it('calls /api/folders?mid=… and returns the folder list', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: true, mid: 100000001, count: 2, folders: [{ mediaId: 1, fid: 1, title: 'A', mediaCount: 2 }] }),
    );
    const result = await getFolders(100000001, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/api/folders?mid=100000001', { headers: {}, credentials: 'same-origin' });
    expect(result.count).toBe(2);
    expect(result.folders[0].title).toBe('A');
    expect(result.session).toBeNull();
  });

  it('throws a friendly message on a 502', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { stage: 'folders', code: -352, message: 'raw' } }, 502));
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).rejects.toThrow('风控');
  });

  it('throws a friendly message on a network error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).rejects.toThrow('网络');
  });
});

describe('getMediaPage / getPartDuration', () => {
  it('sends the session header and returns medias', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        pn: 1,
        hasMore: false,
        info: { title: '示例UP主' },
        medias: [],
        session: 'tok',
      }),
    );
    const result = await getMediaPage(
      { mediaId: 900000001, pn: 1, mid: 100000001, session: 'tok' },
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledWith('/api/media-page?mediaId=900000001&pn=1&mid=100000001', {
      headers: { [SESSION_HEADER]: 'tok' },
      credentials: 'same-origin',
    });
    expect(result.session).toBe('tok');
    expect(result.hasMore).toBe(false);
  });

  it('requests a single pagelist duration', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, bvid: 'BV1TG411W7yx', duration: 289 }));
    const result = await getPartDuration(
      { bvid: 'BV1TG411W7yx' },
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledWith('/api/part-duration?bvid=BV1TG411W7yx', { headers: {}, credentials: 'same-origin' });
    expect(result.duration).toBe(289);
  });
});

describe('normalizeError — rate limit and auth', () => {
  it('keeps the server worded 429 message verbatim', () => {
    const message = '统计过于频繁（10 分钟内最多统计 5 次），请约 9 分钟后再试';
    expect(normalizeError(429, { error: { stage: 'rate-limit', code: 'run-limit', message, retryAfter: 540 } })).toBe(
      message,
    );
  });

  it('falls back to retryAfter, then to a generic 429 message', () => {
    expect(normalizeError(429, { error: { stage: 'rate-limit', retryAfter: 30 } })).toContain('30 秒');
    expect(normalizeError(429, null)).toContain('过于频繁');
  });

  it('maps a 403 auth failure to a refresh hint and a 403 run failure to a restart hint', () => {
    expect(normalizeError(403, { error: { stage: 'auth', code: 'expired-ticket', message: 'x' } })).toContain('刷新页面');
    expect(normalizeError(403, { error: { stage: 'run', code: 'missing-run', message: '请先开始统计' } })).toBe(
      '请先开始统计',
    );
    expect(normalizeError(403, { error: { stage: 'run' } })).toContain('重新开始统计');
  });
});

describe('acquireTicket', () => {
  it('requests /api/ticket with same-origin credentials', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, reused: false, remainingRuns: 5 }));
    const result = await acquireTicket(fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/api/ticket', { credentials: 'same-origin' });
    expect(result).toEqual({ reused: false, remainingRuns: 5 });
  });

  it('reports a reused ticket', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, reused: true, remainingRuns: 2 }));
    await expect(acquireTicket(fetchImpl as unknown as typeof fetch)).resolves.toEqual({ reused: true, remainingRuns: 2 });
  });

  it('throws the friendly message on a 429', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: false, error: { stage: 'rate-limit', code: 'ip-ticket-limit', message: '当前网络领取访问凭据过于频繁，请约 10 分钟后再试' } }, 429),
    );
    await expect(acquireTicket(fetchImpl as unknown as typeof fetch)).rejects.toThrow('过于频繁');
  });

  it('throws on a network error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });
    await expect(acquireTicket(fetchImpl as unknown as typeof fetch)).rejects.toThrow('网络');
  });
});

describe('automatic ticket recovery', () => {
  const authFailure = () =>
    jsonResponse({ ok: false, error: { stage: 'auth', code: 'missing-ticket', message: 'x' } }, 403);

  it('fetches a ticket and retries once when a request is rejected for auth', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === '/api/ticket') return jsonResponse({ ok: true, reused: false, remainingRuns: 5 });
      if (calls.filter((c) => c.startsWith('/api/folders')).length === 1) return authFailure();
      return jsonResponse({ ok: true, mid: 1, count: 0, folders: [] });
    });
    const result = await getFolders(1, fetchImpl as unknown as typeof fetch);
    expect(calls).toEqual(['/api/folders?mid=1', '/api/ticket', '/api/folders?mid=1']);
    expect(result.folders).toEqual([]);
  });

  it('gives up with a refresh hint when the retry is rejected again', async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url === '/api/ticket' ? jsonResponse({ ok: true, reused: false, remainingRuns: 5 }) : authFailure(),
    );
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).rejects.toThrow('刷新页面');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('still retries when the ticket request itself fails', async () => {
    let folderCalls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/api/ticket') throw new Error('offline');
      folderCalls += 1;
      return folderCalls === 1 ? authFailure() : jsonResponse({ ok: true, count: 0, folders: [] });
    });
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).resolves.toMatchObject({ folders: [] });
  });

  it('never retries a 429', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: false, error: { stage: 'rate-limit', code: 'rate-limited', message: '查询收藏夹过于频繁，请约 5 秒后再试' } }, 429),
    );
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).rejects.toThrow('5 秒');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not treat a missing-run 403 as an auth failure', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: false, error: { stage: 'run', code: 'missing-run', message: '请先开始统计该收藏夹后再翻页' } }, 403),
    );
    await expect(
      getMediaPage({ mediaId: 1, pn: 2 }, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow('请先开始统计');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
