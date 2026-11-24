import { describe, it, expect, vi } from 'vitest';
import {
  parsePositiveId,
  parseAllParts,
  handleFolders,
  handleSummary,
} from '../../server/handlers.js';
import { BiliApiError } from '../../server/bili-client.js';
import { onRequestGet as foldersOnGet } from '../../cloud-functions/api/folders.js';
import { onRequestGet as summaryOnGet } from '../../cloud-functions/api/summary.js';

const request = (path) => new Request(`https://example.com${path}`);

// Silent diagnostics: the handlers log upstream failures on purpose; tests
// assert the response, not stdout. `clearMocks` resets calls between tests.
const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

const fakeFoldersClient = (overrides = {}) => ({
  bootstrap: vi.fn(async () => 'COOKIE'),
  fetchFolders: vi.fn(async () => ({
    count: 2,
    folders: [{ mediaId: 900000001, fid: 90000001, title: '示例UP主', mediaCount: 29 }],
  })),
  ...overrides,
});

describe('parsePositiveId', () => {
  it.each(['1', '100000001', '900000001'])('accepts %s', (value) => {
    expect(parsePositiveId(value)).toBe(Number(value));
  });

  it.each([null, '', '0', '-1', 'abc', '1.5', ' 1 ', '1e3', '12345678901234567890', '0012'])(
    'rejects %s',
    (value) => {
      expect(parsePositiveId(value)).toBeNull();
    },
  );
});

describe('parseAllParts', () => {
  it.each(['1', 'true', 'TRUE', 'yes', 'on'])('treats %s as true', (value) => {
    expect(parseAllParts(value)).toBe(true);
  });

  it.each([null, '', '0', 'false', 'no', 'random'])('treats %s as false', (value) => {
    expect(parseAllParts(value)).toBe(false);
  });
});

describe('handleFolders', () => {
  it('rejects a missing mid with 400', async () => {
    const res = await handleFolders(request('/api/folders'));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'input' } });
  });

  it('rejects a non-numeric mid with 400', async () => {
    const res = await handleFolders(request('/api/folders?mid=abc'));
    expect(res.status).toBe(400);
  });

  it('returns the folder list and bootstraps a cookie first', async () => {
    const client = fakeFoldersClient();
    const res = await handleFolders(request('/api/folders?mid=100000001'), { client });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, mid: 100000001, count: 2 });
    expect(body.folders[0]).toMatchObject({ mediaId: 900000001, title: '示例UP主' });
    expect(client.bootstrap).toHaveBeenCalledWith(100000001);
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, 'COOKIE');
  });

  it('logs a safe diagnostic on upstream failure', async () => {
    const client = fakeFoldersClient({
      fetchFolders: vi.fn(async () => {
        throw new BiliApiError('folders', -352, '风控校验失败');
      }),
    });
    await handleFolders(request('/api/folders?mid=1'), { client });
    expect(errorSpy).toHaveBeenCalledWith(
      '[fav-duration] upstream error',
      expect.stringContaining('"stage":"folders"'),
    );
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('SESSDATA');
  });

  it('maps an upstream BiliApiError to 502 with the stage/code', async () => {
    const client = fakeFoldersClient({
      fetchFolders: vi.fn(async () => {
        throw new BiliApiError('folders', -352, '风控校验失败');
      }),
    });
    const res = await handleFolders(request('/api/folders?mid=1'), { client });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'folders', code: -352 },
    });
  });

  it('maps an unexpected error to 500', async () => {
    const client = fakeFoldersClient({
      bootstrap: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const res = await handleFolders(request('/api/folders?mid=1'), { client });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'internal' } });
  });
});

describe('handleSummary', () => {
  it('rejects a missing / invalid mediaId with 400', async () => {
    expect((await handleSummary(request('/api/summary'))).status).toBe(400);
    expect((await handleSummary(request('/api/summary?mediaId=abc'))).status).toBe(400);
  });

  it('passes parsed input to the orchestrator and returns its result', async () => {
    const computeSummary = vi.fn(async () => ({
      ok: true,
      videoCount: 29,
      durationText: '02:04:07',
    }));
    const res = await handleSummary(
      request('/api/summary?mediaId=900000001&allParts=1&mid=100000001'),
      { client: fakeFoldersClient(), computeSummary },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ ok: true, videoCount: 29, durationText: '02:04:07' });
    expect(computeSummary).toHaveBeenCalledWith(
      { mediaId: 900000001, allParts: true, mid: 100000001 },
      expect.objectContaining({ client: expect.any(Object) }),
    );
  });

  it('defaults allParts to false and mid to null', async () => {
    const computeSummary = vi.fn(async () => ({ ok: true }));
    await handleSummary(request('/api/summary?mediaId=900000001'), {
      client: fakeFoldersClient(),
      computeSummary,
    });
    expect(computeSummary).toHaveBeenCalledWith(
      { mediaId: 900000001, allParts: false, mid: null },
      expect.anything(),
    );
  });

  it('maps an upstream error to 502', async () => {
    const computeSummary = vi.fn(async () => {
      throw new BiliApiError('media', -404, '啥都木有');
    });
    const res = await handleSummary(request('/api/summary?mediaId=1'), {
      client: fakeFoldersClient(),
      computeSummary,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'media', code: -404 } });
  });
});

describe('Cloud Function thin wrappers (offline via ctx.deps seam)', () => {
  it('/api/folders wrapper forwards the request and returns JSON', async () => {
    const client = fakeFoldersClient();
    const res = await foldersOnGet({ request: request('/api/folders?mid=100000001'), deps: { client } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, count: 2 });
  });

  it('/api/summary wrapper forwards the request and returns JSON', async () => {
    const computeSummary = vi.fn(async () => ({ ok: true, videoCount: 29, durationText: '02:04:07' }));
    const res = await summaryOnGet({
      request: request('/api/summary?mediaId=900000001'),
      deps: { client: fakeFoldersClient(), computeSummary },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, durationText: '02:04:07' });
  });

  it('wrappers reject bad input without any network call', async () => {
    const res = await foldersOnGet({ request: request('/api/folders'), deps: {} });
    expect(res.status).toBe(400);
  });
});
