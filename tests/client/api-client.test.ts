import { describe, it, expect, vi } from 'vitest';
import {
  acquireTicket,
  getFolders,
  getMediaPage,
  getPartList,
  isRiskControlError,
  normalizeError,
  RISK_LIMIT_MESSAGE,
  RiskControlError,
} from '../../src/api';
import { KEYS, type KeyValueStore } from '../../src/storage';
import { SESSION_HEADER } from '../../shared/session.js';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('normalizeError', () => {
  it('maps risk-control stage and codes to the unified 10-minute cooldown message', () => {
    expect(
      normalizeError(503, {
        ok: false,
        error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE, retryAfter: 600 },
      }),
    ).toBe(RISK_LIMIT_MESSAGE);
    for (const code of [-352, -412, 412]) {
      expect(normalizeError(502, { ok: false, error: { stage: 'media', code, message: 'raw' } })).toBe(
        RISK_LIMIT_MESSAGE,
      );
    }
  });

  it('maps a folder -404 to a private/missing folder message, but keeps the pagelist detail', () => {
    expect(normalizeError(502, { error: { stage: 'folders', code: -404, message: '啥都木有' } })).toContain(
      '私密',
    );
    expect(normalizeError(502, { error: { stage: 'media', code: -404, message: '啥都木有' } })).toContain(
      '私密',
    );
    expect(normalizeError(502, { error: { stage: 'pagelist', code: -404, message: '稿件不存在' } })).toBe(
      '稿件不存在',
    );
    expect(normalizeError(502, { error: { stage: 'pagelist', code: -404 } })).toBe('稿件不存在或已失效');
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

  it('throws RiskControlError and persists 10-minute lock in localStorage on 503 / -352', async () => {
    const store = memoryStore();
    const nowMs = 1_700_000_000_000;
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE, retryAfter: 600 },
        },
        503,
      ),
    );
    let caught: unknown;
    try {
      await getFolders(1, fetchImpl as unknown as typeof fetch, null, { now: () => nowMs, store });
    } catch (error) {
      caught = error;
    }
    expect(isRiskControlError(caught)).toBe(true);
    expect((caught as RiskControlError).message).toBe(RISK_LIMIT_MESSAGE);
    expect(store.data[KEYS.riskBlockedUntil]).toBe(String(nowMs + 600_000));

    // Subsequent calls within 10 minutes short-circuit locally without hitting network.
    const spy2 = vi.fn();
    await expect(
      getMediaPage({ mediaId: 1, pn: 1 }, spy2 as unknown as typeof fetch, {
        now: () => nowMs + 60_000,
        store,
      }),
    ).rejects.toThrow(RISK_LIMIT_MESSAGE);
    expect(spy2).not.toHaveBeenCalled();

    // After 10 minutes, network requests resume.
    const spy3 = vi.fn(async () => jsonResponse({ ok: true, count: 0, folders: [] }));
    await expect(
      getFolders(1, spy3 as unknown as typeof fetch, null, { now: () => nowMs + 600_000, store }),
    ).resolves.toMatchObject({ folders: [] });
    expect(spy3).toHaveBeenCalledTimes(1);
  });

  it('throws a friendly message on a network error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });
    await expect(getFolders(1, fetchImpl as unknown as typeof fetch)).rejects.toThrow('网络');
  });
});

describe('getMediaPage / getPartList', () => {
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

  it('requests the part list of one video', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        bvid: 'BV1TG411W7yx',
        parts: [
          { index: 1, title: 'P1 正片', duration: 289 },
          { index: 2, title: 'P2 花絮', duration: 120 },
        ],
      }),
    );
    const result = await getPartList(
      { bvid: 'BV1TG411W7yx' },
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledWith('/api/part-duration?bvid=BV1TG411W7yx', { headers: {}, credentials: 'same-origin' });
    expect(result.parts).toEqual([
      { index: 1, title: 'P1 正片', duration: 289 },
      { index: 2, title: 'P2 花絮', duration: 120 },
    ]);
    expect(result.session).toBeNull();
  });

  it('normalizes malformed parts and tolerates a missing parts array', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        ok: true,
        bvid: 'BV1TG411W7yx',
        parts: [
          { index: 1, title: 'P1', duration: 289.7 },
          { index: 2, title: 42, duration: 0 },
          { index: 3, duration: '60' },
          null,
        ],
      }),
    );
    await expect(getPartList({ bvid: 'BV1TG411W7yx' }, fetchImpl as unknown as typeof fetch)).resolves.toMatchObject({
      parts: [
        { index: 1, title: 'P1', duration: 289 },
        { index: 2, title: '', duration: null },
        { index: 3, title: '', duration: null },
      ],
    });

    const empty = vi.fn(async () => jsonResponse({ ok: true, bvid: 'BV1TG411W7yx' }));
    await expect(getPartList({ bvid: 'BV1TG411W7yx' }, empty as unknown as typeof fetch)).resolves.toMatchObject({
      parts: [],
    });
  });

  it('forwards the session header and mid when fetching parts', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, bvid: 'BV1', parts: [], session: 'next' }));
    const result = await getPartList(
      { bvid: 'BV1TG411W7yx', mid: 100000001, session: 'tok' },
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledWith('/api/part-duration?bvid=BV1TG411W7yx&mid=100000001', {
      headers: { [SESSION_HEADER]: 'tok' },
      credentials: 'same-origin',
    });
    expect(result.session).toBe('next');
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
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, reused: false, remainingRuns: 5, riskBlocked: false }));
    const result = await acquireTicket(fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/api/ticket', { credentials: 'same-origin' });
    expect(result).toEqual({ reused: false, remainingRuns: 5, riskBlocked: false });
  });

  it('syncs riskBlocked status into localStorage when server reports cooldown', async () => {
    const store = memoryStore();
    const nowMs = 1_700_000_000_000;
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ ok: true, reused: true, remainingRuns: 5, riskBlocked: true, riskRetryAfter: 420 }),
    );
    const res = await acquireTicket(fetchImpl as unknown as typeof fetch, { now: () => nowMs, store });
    expect(res).toEqual({ reused: true, remainingRuns: 5, riskBlocked: true, riskRetryAfter: 420 });
    expect(store.data[KEYS.riskBlockedUntil]).toBe(String(nowMs + 420_000));
  });

  it('reports a reused ticket', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, reused: true, remainingRuns: 2 }));
    await expect(acquireTicket(fetchImpl as unknown as typeof fetch)).resolves.toEqual({
      reused: true,
      remainingRuns: 2,
      riskBlocked: false,
    });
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
