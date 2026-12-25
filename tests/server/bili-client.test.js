import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createBiliClient,
  BiliApiError,
  DEFAULT_LIMITS,
  SPI_URL,
  isRiskControlCode,
  isRiskControlError,
} from '../../server/bili-client.js';
import { GEN_WEB_TICKET_URL } from '../../shared/bili-ticket.js';

const readFixture = (name) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8'));

const foldersSample = readFixture('folders.json');
const mediaSample = readFixture('resource-list-p1.json');
const pagelistSample = readFixture('pagelist.json');
const initSample = readFixture('init-set-cookie.json');
const spiSample = readFixture('finger-spi.json');
const ticketSample = readFixture('gen-web-ticket.json');

const clone = (value) => JSON.parse(JSON.stringify(value));

/** Mock only the HTTP transport boundary: records calls, replays queued responses. */
function clientWith(responses, overrides = {}) {
  const calls = [];
  let index = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = responses[index++];
    if (next === undefined) throw new Error(`unexpected fetch #${index}: ${url}`);
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(url, init);
    return next;
  };
  const client = createBiliClient({
    fetchImpl,
    now: () => 1700000000000,
    rng: () => 0.5,
    timeoutMs: 0,
    sleep: async () => {},
    ...overrides,
  });
  return { client, calls };
}

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const initResponse = () =>
  new Response('<html>验证码</html>', {
    status: 200,
    headers: initSample.setCookie.map((line) => ['set-cookie', line]),
  });

const COOKIE = 'buvid3=X; b_nut=1; buvid4=Y; _uuid=Z; buvid_fp=W';

afterEach(() => vi.restoreAllMocks());

describe('transport limits & risk-control helpers', () => {
  it('allows enough time for cross-region B站 calls and keeps default retries conservative', () => {
    expect(DEFAULT_LIMITS.timeoutMs).toBe(15000);
    expect(DEFAULT_LIMITS.retries).toBe(1);
  });

  it('classifies HTTP 412/429 and business -352/-412 as risk control', () => {
    for (const code of [412, 429, -352, -412]) {
      expect(isRiskControlCode(code)).toBe(true);
    }
    for (const code of [200, 403, 404, 500, -404, -101, 'network']) {
      expect(isRiskControlCode(code)).toBe(false);
    }
    expect(isRiskControlError(new BiliApiError('media', 412, 'HTTP 412', { riskControl: true }))).toBe(true);
    expect(isRiskControlError(new BiliApiError('media', -404, 'missing'))).toBe(false);
  });
});

describe('bootstrap — full anonymous session (home -> finger/spi -> GenWebTicket)', () => {
  it('fetches www.bilibili.com, finger/spi, and GenWebTicket in order and builds full cookie', async () => {
    const { client, calls } = clientWith([
      initResponse(),
      jsonResponse(spiSample),
      jsonResponse(ticketSample),
    ]);
    const cookie = await client.bootstrap(100000001);
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe('https://www.bilibili.com/');
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers['sec-fetch-dest']).toBe('document');
    expect(calls[0].init.headers['user-agent']).toContain('Chrome/157.0.8103.79');

    expect(calls[1].url).toBe(SPI_URL);
    expect(calls[1].init.method).toBe('GET');
    expect(calls[1].init.headers.origin).toBe('https://www.bilibili.com');
    expect(calls[1].init.headers.cookie).toContain('buvid3=DEADBEEF-0000-1111-2222-3333333333334444444infoc');

    expect(calls[2].url.startsWith(`${GEN_WEB_TICKET_URL}?`)).toBe(true);
    expect(calls[2].init.method).toBe('POST');
    expect(calls[2].init.headers.cookie).toContain(`buvid3=${spiSample.data.b_3}`);

    expect(cookie).toContain(`buvid3=${spiSample.data.b_3}`);
    expect(cookie).toContain(`buvid4=${spiSample.data.b_4}`);
    expect(cookie).toContain('b_nut=1700000000');
    expect(cookie).toContain('_uuid=');
    expect(cookie).toContain('buvid_fp=');
    expect(cookie).toContain('b_lsid=');
    expect(cookie).toContain(`bili_ticket=${ticketSample.data.ticket}`);
    expect(cookie).toContain('bili_ticket_expires=1700259200');
  });

  it('tolerates a 412 home response, harvests Set-Cookie, and continues without tripping risk control', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const home412 = new Response('<html>验证码</html>', {
      status: 412,
      headers: initSample.setCookie.map((line) => ['set-cookie', line]),
    });
    const { client, calls } = clientWith([
      home412,
      jsonResponse(spiSample),
      jsonResponse(ticketSample),
    ]);
    const cookie = await client.bootstrap(100000001);
    expect(calls).toHaveLength(3);
    expect(cookie).toContain(`buvid3=${spiSample.data.b_3}`);
    expect(cookie).toContain(`bili_ticket=${ticketSample.data.ticket}`);
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('bootstrap home degraded'),
      expect.stringContaining('412'),
    );
  });

  it('falls back to locally generated fingerprints when home/spi/ticket have non-risk failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, calls } = clientWith([
      new Error('ECONNRESET'),
      new Response('<html>bad</html>', { status: 502 }),
      new Response('<html>bad</html>', { status: 500 }),
    ]);
    const cookie = await client.bootstrap(null);
    expect(calls).toHaveLength(3);
    expect(cookie).toMatch(/^buvid3=[0-9A-F-]+infoc; b_nut=1700000000;/);
    expect(cookie).toContain('b_lsid=');
    expect(cookie).not.toContain('bili_ticket=');
    expect(cookie.split('; ')).toHaveLength(6);
  });

  it.each([
    ['HTTP 412', new Response('', { status: 412 }), { code: 412 }],
    ['HTTP 429', new Response('', { status: 429 }), { code: 429 }],
    ['business -352', jsonResponse({ code: -352, message: '风控' }), { code: -352 }],
  ])('degrades finger/spi %s to local fingerprints without tripping risk control', async (_label, spiRes, expected) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, calls } = clientWith([
      initResponse(),
      spiRes,
      jsonResponse(ticketSample),
    ]);
    const cookie = await client.bootstrap(1);
    expect(calls).toHaveLength(3);
    expect(cookie).toMatch(/^buvid3=[0-9A-F-]+infoc; b_nut=1700000000;/);
    expect(cookie).not.toContain(`buvid3=${spiSample.data.b_3}`);
    expect(cookie).toContain(`bili_ticket=${ticketSample.data.ticket}`);
    expect(spy).toHaveBeenCalledWith(
      '[fav-duration] finger/spi unavailable, using local fingerprints',
      expect.stringContaining(`"code":${expected.code}`),
    );
  });

  it.each([
    ['HTTP 412', new Response('', { status: 412 }), { code: 412 }],
    ['business -352', jsonResponse({ code: -352, message: '风控' }), { code: -352 }],
  ])('degrades GenWebTicket %s to no ticket without tripping risk control', async (_label, ticketRes, expected) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, calls } = clientWith([
      initResponse(),
      jsonResponse(spiSample),
      ticketRes,
    ]);
    const cookie = await client.bootstrap(1);
    expect(calls).toHaveLength(3);
    expect(cookie).toContain(`buvid3=${spiSample.data.b_3}`);
    expect(cookie).not.toContain('bili_ticket=');
    expect(spy).toHaveBeenCalledWith(
      '[fav-duration] web-ticket unavailable, continuing without ticket',
      expect.stringContaining(`"code":${expected.code}`),
    );
  });

  it('refreshWebTicket updates bili_ticket and keeps the existing cookie on risk control', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = clientWith([
      jsonResponse(ticketSample),
      new Response('', { status: 429 }),
    ]);
    const refreshed = await client.refreshWebTicket('buvid3=X; bili_ticket=OLD; bili_ticket_expires=1');
    expect(refreshed).toContain(`bili_ticket=${ticketSample.data.ticket}`);
    expect(refreshed).toContain('bili_ticket_expires=1700259200');
    await expect(client.refreshWebTicket(refreshed)).resolves.toBe(refreshed);
    expect(spy).toHaveBeenCalledWith(
      '[fav-duration] web-ticket unavailable, continuing without ticket',
      expect.stringContaining('"code":429'),
    );
  });

  it('still treats a 412 on a JSON API as a fatal risk-control error with ZERO retries', async () => {
    const { client, calls } = clientWith([new Response('', { status: 412 })]);
    await expect(client.fetchFolders(1, COOKIE)).rejects.toMatchObject({
      name: 'BiliApiError',
      stage: 'folders',
      code: 412,
      isRiskControl: true,
    });
    expect(calls).toHaveLength(1);
  });
});

describe('fetchFolders — contract-consistent parsing', () => {
  it('maps the real folder-list sample', async () => {
    const { client, calls } = clientWith([jsonResponse(foldersSample)]);
    const result = await client.fetchFolders(100000001, COOKIE);
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe('/x/v3/fav/folder/created/list-all');
    expect(url.searchParams.get('up_mid')).toBe('100000001');
    expect(url.searchParams.get('web_location')).toBe('333.1387');
    expect(JSON.parse(url.searchParams.get('x-bili-locale-json'))).toEqual({
      c_locale: { language: 'zh', script: 'Hans' },
      always_translate: false,
    });
    expect(calls[0].init.headers.origin).toBe('https://space.bilibili.com');
    expect(calls[0].init.headers.referer).toBe(
      'https://space.bilibili.com/100000001/favlist?ftype=create',
    );
    expect(calls[0].init.headers.cookie).toBe(COOKIE);
    expect(calls[0].init.headers['sec-ch-ua-platform']).toBe('"Linux"');
    expect(result.count).toBe(2);
    expect(result.folders).toEqual([
      { mediaId: 900000001, fid: 90000001, title: '示例UP主', mediaCount: 29 },
      { mediaId: 900000002, fid: 90000002, title: '示例收藏夹B', mediaCount: 3 },
    ]);
  });

  it('surfaces a business error code (-352 risk control) without retrying', async () => {
    const body = { code: -352, message: '风控校验失败', ttl: 1, data: null };
    const { client, calls } = clientWith([jsonResponse(body)]);
    await expect(client.fetchFolders(1, COOKIE)).rejects.toMatchObject({
      name: 'BiliApiError',
      stage: 'folders',
      code: -352,
    });
    expect(calls).toHaveLength(1);
  });

  it('surfaces -404 (private / missing folder)', async () => {
    const { client } = clientWith([jsonResponse({ code: -404, message: '啥都木有', ttl: 1, data: null })]);
    await expect(client.fetchFolders(1, COOKIE)).rejects.toMatchObject({ stage: 'folders', code: -404 });
  });

  it('rejects data:null and an empty list cleanly', async () => {
    const nullClient = clientWith([jsonResponse({ code: 0, message: 'OK', ttl: 1, data: null })]).client;
    await expect(nullClient.fetchFolders(1, COOKIE)).rejects.toMatchObject({ stage: 'folders' });

    const emptyClient = clientWith([
      jsonResponse({ code: 0, message: 'OK', ttl: 1, data: { count: 0, list: [], season: null } }),
    ]).client;
    await expect(emptyClient.fetchFolders(1, COOKIE)).resolves.toEqual({ count: 0, folders: [] });
  });

  it('tolerates folders with missing optional fields', async () => {
    const body = { code: 0, message: 'OK', ttl: 1, data: { count: 1, list: [{ id: 7 }], season: null } };
    const { client } = clientWith([jsonResponse(body)]);
    const result = await client.fetchFolders(1, COOKIE);
    expect(result.folders[0]).toEqual({ mediaId: 7, fid: null, title: '', mediaCount: 0 });
  });

  it('never retries HTTP 412 or HTTP 429 and marks them as risk control', async () => {
    for (const status of [412, 429]) {
      const { client, calls } = clientWith([new Response('', { status })]);
      await expect(client.fetchFolders(1, COOKIE)).rejects.toMatchObject({
        stage: 'folders',
        code: status,
        isRiskControl: true,
      });
      expect(calls).toHaveLength(1);
    }
  });

  it('retries HTTP 5xx up to retries+1 attempts, but never retries 403/404', async () => {
    const { client, calls } = clientWith([
      new Response('', { status: 503 }),
      jsonResponse(foldersSample),
    ]);
    const result = await client.fetchFolders(1, COOKIE);
    expect(result.count).toBe(2);
    expect(calls).toHaveLength(2);

    const notFound = clientWith([new Response('', { status: 404 })]);
    await expect(notFound.client.fetchFolders(1, COOKIE)).rejects.toMatchObject({
      stage: 'folders',
      code: 404,
      isRiskControl: false,
    });
    expect(notFound.calls).toHaveLength(1);
  });

  it('rejects a non-JSON success response', async () => {
    const { client } = clientWith([new Response('<html>not json</html>')]);
    await expect(client.fetchFolders(1, COOKIE)).rejects.toMatchObject({ stage: 'folders', code: 'invalid-json' });
  });
});

describe('fetchMediaPage — contract-consistent parsing', () => {
  it('maps the real 29-video sample and confirms the field is `page`', async () => {
    const { client, calls } = clientWith([jsonResponse(mediaSample)]);
    const page = await client.fetchMediaPage(900000001, 1, COOKIE, { mid: 100000001, fid: 90000001 });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe('/x/v3/fav/resource/list');
    expect(url.searchParams.get('media_id')).toBe('900000001');
    expect(url.searchParams.get('pn')).toBe('1');
    expect(url.searchParams.get('ps')).toBe('36');
    expect(url.searchParams.get('order')).toBe('mtime');
    expect(url.searchParams.get('type')).toBe('0');
    expect(url.searchParams.get('tid')).toBe('0');
    expect(url.searchParams.get('platform')).toBe('web');
    expect(calls[0].init.headers.referer).toBe(
      'https://space.bilibili.com/100000001/favlist?fid=90000001&ftype=create',
    );
    expect(page.info).toMatchObject({ id: 900000001, fid: 90000001, mid: 100000001, title: '示例UP主', mediaCount: 29 });
    expect(page.medias).toHaveLength(29);
    expect(page.hasMore).toBe(false);
    // Regression: doc prose says `pages`, the real field is `page`.
    expect(page.medias.every((m) => Object.prototype.hasOwnProperty.call(m, 'page'))).toBe(true);
    expect(page.medias[0]).toMatchObject({
      id: 428104176,
      bvid: 'BV1TG411W7yx',
      page: 1,
      duration: 289,
      ugc: { first_cid: 763979373 },
    });
  });

  it('propagates has_more=true for pagination', async () => {
    const body = clone(mediaSample);
    body.data.has_more = true;
    const { client } = clientWith([jsonResponse(body)]);
    const page = await client.fetchMediaPage(1, 2, COOKIE);
    expect(page.hasMore).toBe(true);
  });

  it('tolerates an empty medias array', async () => {
    const body = clone(mediaSample);
    body.data.medias = [];
    const { client } = clientWith([jsonResponse(body)]);
    const page = await client.fetchMediaPage(1, 1, COOKIE);
    expect(page.medias).toEqual([]);
  });

  it('tolerates a missing medias field', async () => {
    const body = clone(mediaSample);
    delete body.data.medias;
    const { client } = clientWith([jsonResponse(body)]);
    const page = await client.fetchMediaPage(1, 1, COOKIE);
    expect(page.medias).toEqual([]);
  });

  it('surfaces business errors and data:null', async () => {
    const errClient = clientWith([jsonResponse({ code: -412, message: '请求被拦截', ttl: 1, data: null })]).client;
    await expect(errClient.fetchMediaPage(1, 1, COOKIE)).rejects.toMatchObject({ stage: 'media', code: -412 });
    const nullClient = clientWith([jsonResponse({ code: 0, message: 'OK', ttl: 1, data: null })]).client;
    await expect(nullClient.fetchMediaPage(1, 1, COOKIE)).rejects.toMatchObject({ stage: 'media' });
  });
});

describe('fetchPartList — full part list from pagelist', () => {
  it('returns every part with index / title / duration using the video-page referer', async () => {
    const { client, calls } = clientWith([jsonResponse(pagelistSample)]);
    const parts = await client.fetchPartList('BV1TG411W7yx', COOKIE);
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe('/x/player/pagelist');
    expect(url.searchParams.get('bvid')).toBe('BV1TG411W7yx');
    expect(url.searchParams.has('web_location')).toBe(false);
    expect(calls[0].init.headers.origin).toBe('https://www.bilibili.com');
    expect(calls[0].init.headers.referer).toBe('https://www.bilibili.com/video/BV1TG411W7yx/');
    expect(parts).toEqual([
      { index: 1, title: 'P1 正片', duration: 289 },
      { index: 2, title: 'P2 花絮', duration: 120 },
      { index: 3, title: 'P3 彩蛋', duration: 60 },
    ]);
  });

  it('keeps parts whose duration is missing / zero / negative / non-numeric, with duration null', async () => {
    const body = {
      code: 0,
      message: '0',
      ttl: 1,
      data: [
        { cid: 1, page: 1, part: 'P1', duration: 289 },
        { cid: 2, page: 2, part: 'P2', duration: 0 },
        { cid: 3, page: 3, part: 'P3', duration: -1 },
        { cid: 4, page: 4, part: 'P4', duration: '289' },
        { cid: 5, page: 5, part: 'P5' },
        { cid: 6, page: 6, part: 'P6', duration: Number.NaN },
      ],
    };
    const { client } = clientWith([jsonResponse(body)]);
    await expect(client.fetchPartList('BV1', COOKIE)).resolves.toEqual([
      { index: 1, title: 'P1', duration: 289 },
      { index: 2, title: 'P2', duration: null },
      { index: 3, title: 'P3', duration: null },
      { index: 4, title: 'P4', duration: null },
      { index: 5, title: 'P5', duration: null },
      { index: 6, title: 'P6', duration: null },
    ]);
  });

  it('falls back to the position for a missing / illegal page index and to "P<index>" for a blank title', async () => {
    const body = {
      code: 0,
      message: '0',
      ttl: 1,
      data: [
        { cid: 1, part: '   ', duration: 10 },
        { cid: 2, page: 0, part: '第二P', duration: 20 },
        { cid: 3, page: '3', part: '第三P', duration: 30 },
      ],
    };
    const { client } = clientWith([jsonResponse(body)]);
    await expect(client.fetchPartList('BV1', COOKIE)).resolves.toEqual([
      { index: 1, title: 'P1', duration: 10 },
      { index: 2, title: '第二P', duration: 20 },
      { index: 3, title: '第三P', duration: 30 },
    ]);
  });

  it('sorts parts by index and floors fractional durations', async () => {
    const body = {
      code: 0,
      message: '0',
      ttl: 1,
      data: [
        { cid: 1, page: 3, part: 'C', duration: 30.9 },
        { cid: 2, page: 1, part: 'A', duration: 10.2 },
        { cid: 3, page: 2, part: 'B', duration: 20 },
      ],
    };
    const { client } = clientWith([jsonResponse(body)]);
    await expect(client.fetchPartList('BV1', COOKIE)).resolves.toEqual([
      { index: 1, title: 'A', duration: 10 },
      { index: 2, title: 'B', duration: 20 },
      { index: 3, title: 'C', duration: 30 },
    ]);
  });

  it('rejects an empty data array', async () => {
    const { client } = clientWith([jsonResponse({ code: 0, message: '0', ttl: 1, data: [] })]);
    await expect(client.fetchPartList('BV1', COOKIE)).rejects.toMatchObject({
      stage: 'pagelist',
      name: 'BiliApiError',
    });
  });

  it('rejects a non-array data payload', async () => {
    const { client } = clientWith([jsonResponse({ code: 0, message: '0', ttl: 1, data: null })]);
    await expect(client.fetchPartList('BV1', COOKIE)).rejects.toMatchObject({
      stage: 'pagelist',
      code: 'invalid-pagelist',
    });
  });

  it('rejects a business error code', async () => {
    const { client } = clientWith([jsonResponse({ code: -404, message: '稿件不存在', ttl: 1, data: null })]);
    await expect(client.fetchPartList('BV1', COOKIE)).rejects.toMatchObject({
      stage: 'pagelist',
      code: -404,
    });
  });

  it('rejects after network retries', async () => {
    const { client, calls } = clientWith([new Error('timeout'), new Error('timeout')]);
    await expect(client.fetchPartList('BV1', COOKIE)).rejects.toMatchObject({
      stage: 'pagelist',
      code: 'network',
    });
    expect(calls).toHaveLength(2);
  });
});

describe('fetchAllMediaPages — full pagination', () => {
  const pageWith = (pn, hasMore) => {
    const body = clone(mediaSample);
    body.data.has_more = hasMore;
    body.data.medias = body.data.medias.slice(0, 3).map((m, i) => ({ ...m, id: pn * 100 + i }));
    return jsonResponse(body);
  };

  it('stops after a single page when has_more=false', async () => {
    const { client, calls } = clientWith([pageWith(1, false)]);
    const { pages, truncated } = await client.fetchAllMediaPages(1, COOKIE);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).searchParams.get('pn')).toBe('1');
    expect(pages).toHaveLength(1);
    expect(truncated).toBe(false);
  });

  it('follows pn=1,2,3 until has_more=false', async () => {
    const { client, calls } = clientWith([pageWith(1, true), pageWith(2, true), pageWith(3, false)]);
    const { pages } = await client.fetchAllMediaPages(1, COOKIE);
    expect(calls.map((c) => new URL(c.url).searchParams.get('pn'))).toEqual(['1', '2', '3']);
    expect(pages).toHaveLength(3);
  });

  it('caps at maxPages', async () => {
    const { client, calls } = clientWith([pageWith(1, true), pageWith(2, true), pageWith(3, true)]);
    const { pages, truncated } = await client.fetchAllMediaPages(1, COOKIE, { maxPages: 2 });
    expect(calls).toHaveLength(2);
    expect(pages).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  it('caps at maxMedias', async () => {
    const { client, calls } = clientWith([pageWith(1, true), pageWith(2, true)]);
    const { truncated } = await client.fetchAllMediaPages(1, COOKIE, { maxMedias: 3 });
    expect(calls).toHaveLength(1);
    expect(truncated).toBe(true);
  });

  it('stops early when shouldStop() says the deadline is near', async () => {
    const { client, calls } = clientWith([pageWith(1, true)]);
    const { pages, truncated } = await client.fetchAllMediaPages(1, COOKIE, {
      shouldStop: (pn) => pn > 1,
    });
    expect(calls).toHaveLength(1);
    expect(pages).toHaveLength(1);
    expect(truncated).toBe(true);
  });

  it('uses the fid from the first page for subsequent page referers', async () => {
    const { client, calls } = clientWith([pageWith(1, true), pageWith(2, false)]);
    await client.fetchAllMediaPages(1, COOKIE, { mid: 100000001 });
    expect(calls[0].init.headers.referer).toBe(
      'https://space.bilibili.com/100000001/favlist?ftype=create',
    );
    expect(calls[1].init.headers.referer).toBe(
      'https://space.bilibili.com/100000001/favlist?fid=90000001&ftype=create',
    );
  });
});
