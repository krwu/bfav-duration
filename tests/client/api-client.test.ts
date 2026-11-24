import { describe, it, expect, vi } from 'vitest';
import { getFolders, getSummary, getMediaPage, getPartDuration, normalizeError } from '../../src/api';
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
    expect(fetchImpl).toHaveBeenCalledWith('/api/folders?mid=100000001', { headers: {} });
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

describe('getSummary', () => {
  const summary = { ok: true, videoCount: 29, durationText: '02:04:07' };

  it('encodes mediaId/allParts/mid into the query', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(summary));
    await getSummary({ mediaId: 900000001, allParts: false, mid: 100000001 }, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/api/summary?mediaId=900000001&allParts=0&mid=100000001', {
      headers: {},
    });
  });

  it('omits mid when not provided', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(summary));
    await getSummary({ mediaId: 1, allParts: true }, fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith('/api/summary?mediaId=1&allParts=1', { headers: {} });
  });

  it('returns the summary payload', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(summary));
    const result = await getSummary({ mediaId: 1, allParts: false }, fetchImpl as unknown as typeof fetch);
    expect(result).toMatchObject({ ok: true, videoCount: 29, durationText: '02:04:07' });
  });

  it('throws a friendly message on upstream failure', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { stage: 'media', code: -404, message: 'x' } }, 502));
    await expect(
      getSummary({ mediaId: 1, allParts: false }, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow('私密');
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
    expect(fetchImpl).toHaveBeenCalledWith('/api/part-duration?bvid=BV1TG411W7yx', { headers: {} });
    expect(result.duration).toBe(289);
  });
});
