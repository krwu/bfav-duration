import { describe, it, expect, vi } from 'vitest';
import {
  parsePositiveId,
  parseAllParts,
  handleFolders,
  handleSummary,
  handleMediaPage,
  handlePartDuration,
  SESSION_HEADER,
} from '../../server/handlers.js';
import { BiliApiError, createBiliClient } from '../../server/bili-client.js';
import { encodeSession, decodeSession } from '../../shared/session.js';
import { onRequestGet as foldersOnGet } from '../../cloud-functions/api/folders.js';
import { onRequestGet as summaryOnGet } from '../../cloud-functions/api/summary.js';
import { onRequestGet as mediaPageOnGet } from '../../cloud-functions/api/media-page.js';
import { onRequestGet as partDurationOnGet } from '../../cloud-functions/api/part-duration.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const request = (path, headers) =>
  new Request(`https://example.com${path}`, headers ? { headers } : undefined);

const mediaSample = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/resource-list-p1.json'), 'utf8'),
);
const pagelistSample = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/pagelist.json'), 'utf8'),
);

const jsonHttp = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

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
    expect(decodeSession(body.session)).toBe('COOKIE');
    expect(client.bootstrap).toHaveBeenCalledWith(100000001);
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, 'COOKIE');
  });

  it('reuses a session header and skips bootstrap', async () => {
    const client = fakeFoldersClient();
    const token = encodeSession('COOKIE');
    const res = await handleFolders(request('/api/folders?mid=100000001', { [SESSION_HEADER]: token }), {
      client,
    });
    expect(res.status).toBe(200);
    expect(client.bootstrap).not.toHaveBeenCalled();
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, 'COOKIE');
  });

  it('mints a local fingerprint when localSessionOnly is set', async () => {
    const client = fakeFoldersClient();
    const res = await handleFolders(request('/api/folders?mid=100000001'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(client.bootstrap).not.toHaveBeenCalled();
    const body = await res.json();
    const cookie = decodeSession(body.session);
    expect(cookie).toContain('buvid3=');
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, cookie);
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

describe('handleMediaPage', () => {
  const pageClient = (overrides = {}) => ({
    bootstrap: vi.fn(async () => 'COOKIE'),
    fetchMediaPage: vi.fn(async () => ({
      info: { id: 900000001, fid: 90000001, mid: 100000001, title: '示例UP主', cover: '', mediaCount: 29 },
      medias: mediaSample.data.medias,
      hasMore: false,
    })),
    ...overrides,
  });

  it('rejects missing mediaId or pn', async () => {
    expect((await handleMediaPage(request('/api/media-page'))).status).toBe(400);
    expect((await handleMediaPage(request('/api/media-page?mediaId=1'))).status).toBe(400);
    expect((await handleMediaPage(request('/api/media-page?mediaId=abc&pn=1'))).status).toBe(400);
  });

  it('returns one page and a session', async () => {
    const client = pageClient();
    const res = await handleMediaPage(request('/api/media-page?mediaId=900000001&pn=1&mid=100000001'), {
      client,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, mediaId: 900000001, pn: 1, hasMore: false });
    expect(body.medias).toHaveLength(mediaSample.data.medias.length);
    expect(body.info.title).toBe('示例UP主');
    expect(decodeSession(body.session)).toBe('COOKIE');
    expect(client.fetchMediaPage).toHaveBeenCalledWith(900000001, 1, 'COOKIE', { mid: 100000001 });
  });

  it('maps code != 0 from the transport client to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: -352, message: '风控', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handleMediaPage(request('/api/media-page?mediaId=1&pn=1'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'media', code: -352 } });
  });

  it('maps -404 to 502', async () => {
    const client = pageClient({
      fetchMediaPage: vi.fn(async () => {
        throw new BiliApiError('media', -404, '啥都木有');
      }),
    });
    const res = await handleMediaPage(request('/api/media-page?mediaId=1&pn=1'), { client });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { code: -404 } });
  });

  it('maps HTTP errors to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: 0, message: 'OK' }, 502));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handleMediaPage(request('/api/media-page?mediaId=1&pn=1'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
  });

  it('maps a network error to 502', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handleMediaPage(request('/api/media-page?mediaId=1&pn=1'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'media' } });
  });

  it('accepts data: null as invalid-data from the real client', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: 0, message: 'OK', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handleMediaPage(request('/api/media-page?mediaId=1&pn=1'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'media' } });
  });

  it('returns an empty medias array when the folder page has none', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonHttp({
        ...mediaSample,
        data: { ...mediaSample.data, medias: [], has_more: false },
      }),
    );
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handleMediaPage(request('/api/media-page?mediaId=900000001&pn=1'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.medias).toEqual([]);
    expect(body.hasMore).toBe(false);
  });
});

describe('handlePartDuration', () => {
  const partClient = (overrides = {}) => ({
    bootstrap: vi.fn(async () => 'COOKIE'),
    fetchFirstPartDuration: vi.fn(async () => 289),
    ...overrides,
  });

  it('rejects a missing or illegal bvid', async () => {
    expect((await handlePartDuration(request('/api/part-duration'))).status).toBe(400);
    expect((await handlePartDuration(request('/api/part-duration?bvid=abc'))).status).toBe(400);
  });

  it('returns the first-part duration', async () => {
    const client = partClient();
    const res = await handlePartDuration(request('/api/part-duration?bvid=BV1TG411W7yx'), { client });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, bvid: 'BV1TG411W7yx', duration: 289 });
    expect(decodeSession(body.session)).toBe('COOKIE');
  });

  it('maps a missing duration from the pagelist fixture shape to 502', async () => {
    const broken = {
      ...pagelistSample,
      data: pagelistSample.data.map((item, index) => (index === 0 ? { ...item, duration: 0 } : item)),
    };
    const fetchImpl = vi.fn(async () => jsonHttp(broken));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handlePartDuration(request('/api/part-duration?bvid=BV1TG411W7yx'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'pagelist' } });
  });

  it('maps pagelist business errors to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: -404, message: '啥都木有', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await handlePartDuration(request('/api/part-duration?bvid=BV1TG411W7yx'), {
      client,
      localSessionOnly: true,
      now: () => 1_700_000_000_000,
      rng: () => 0.5,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { code: -404 } });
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

  it('/api/media-page wrapper forwards the request', async () => {
    const client = {
      bootstrap: vi.fn(async () => 'COOKIE'),
      fetchMediaPage: vi.fn(async () => ({
        info: { id: 1, fid: 1, mid: 1, title: 'A', cover: '', mediaCount: 0 },
        medias: [],
        hasMore: false,
      })),
    };
    const res = await mediaPageOnGet({
      request: request('/api/media-page?mediaId=1&pn=1'),
      deps: { client },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, pn: 1, medias: [] });
  });

  it('/api/part-duration wrapper forwards the request', async () => {
    const client = {
      bootstrap: vi.fn(async () => 'COOKIE'),
      fetchFirstPartDuration: vi.fn(async () => 12),
    };
    const res = await partDurationOnGet({
      request: request('/api/part-duration?bvid=BV1TG411W7yx'),
      deps: { client },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, duration: 12 });
  });
});
