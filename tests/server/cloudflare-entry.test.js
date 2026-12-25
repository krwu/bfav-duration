import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import worker, { CF_DEPS, handleCloudflareRequest } from '../../cloudflare/index.js';
import { createBiliClient } from '../../server/bili-client.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { createRiskBreaker, defaultRiskBreaker, RISK_MESSAGE } from '../../server/risk-breaker.js';
import { createAnonSessionCache } from '../../server/anon-session.js';
import { NOW, cookieFrom, fixedBytes } from './helpers.js';

vi.spyOn(console, 'error').mockImplementation(() => {});

const fixture = (name) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8'));
const foldersSample = fixture('folders.json');
const mediaSample = fixture('resource-list-p1.json');
const pagelistSample = fixture('pagelist.json');
const ticketSample = fixture('gen-web-ticket.json');

const request = (path, init = {}) => new Request(`https://example.com${path}`, init);
const withCookie = (path, cookie) => request(path, { headers: { cookie } });

/** Contract-shaped Bilibili transport mock: only the network boundary is replaced. */
function biliEnvironment() {
  const calls = [];
  const fetchImpl = vi.fn(async (url) => {
    calls.push(url);
    const body = url.includes('/x/v3/fav/folder/created/list-all')
      ? foldersSample
      : url.includes('/x/v3/fav/resource/list')
        ? mediaSample
        : url.includes('/x/player/pagelist')
          ? pagelistSample
          : null;
    if (!body) throw new Error(`unexpected upstream request: ${url}`);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0, now: () => NOW, rng: () => 0.5 });
  const deps = {
    client,
    now: () => NOW,
    rng: () => 0.5,
    rateLimiter: createRateLimiter(),
    riskBreaker: createRiskBreaker(),
    anonSessionCache: createAnonSessionCache(),
    randomBytes: fixedBytes,
  };
  return { calls, fetchImpl, deps };
}

const makeAssets = () => ({ fetch: vi.fn(async () => new Response('<html>spa</html>')) });

describe('Cloudflare Workers entry', () => {
  it('exposes a fetch handler and a frozen request policy', () => {
    expect(typeof worker.fetch).toBe('function');
    expect(CF_DEPS).toEqual({ retries: 1, timeoutMs: 15000 });
    expect(Object.isFrozen(CF_DEPS)).toBe(true);
  });

  it('default fetch routes (request, env, ctx) to the router', async () => {
    const res = await worker.fetch(request('/api/ticket'), { RATE_LIMIT_SECRET: 's' }, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('fav_ticket=');
  });

  it('serves /api/speed to any origin with explicit no-cache and no ticket', async () => {
    const res = await handleCloudflareRequest(request('/api/speed', { headers: { origin: 'https://other.example' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
    const preflight = await handleCloudflareRequest(request('/api/speed', { method: 'OPTIONS' }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('cache-control')).toBe('no-cache');
  });

  it('rejects non-GET /api/* with 405 JSON (known or unknown path)', async () => {
    for (const path of ['/api/folders?mid=1', '/api/unknown', '/api', '/api/ticket']) {
      const res = await handleCloudflareRequest(request(path, { method: 'POST' }), { ASSETS: makeAssets() });
      expect(res.status).toBe(405);
      expect(await res.json()).toMatchObject({ ok: false, error: { code: 'method' } });
    }
  });

  it('answers unknown /api/* paths (including /api/summary) with a JSON 404 and never serves assets', async () => {
    const assets = makeAssets();
    for (const path of ['/api/summary?mediaId=1', '/api', '/api/', '/api/nope', '/api/folders/extra']) {
      const res = await handleCloudflareRequest(request(path), { ASSETS: assets });
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
    expect(assets.fetch).not.toHaveBeenCalled();
  });

  it('normalises a trailing slash on API routes', async () => {
    const res = await handleCloudflareRequest(request('/api/folders/'), {}, createBili().deps);
    expect(res.status).toBe(400);
  });

  it('delegates everything else to env.ASSETS', async () => {
    const assets = makeAssets();
    for (const [path, init] of [['/', {}], ['/assets/app.js', {}], ['/some/spa/route', {}], ['/', { method: 'HEAD' }]]) {
      const req = request(path, init);
      const res = await handleCloudflareRequest(req, { ASSETS: assets });
      expect(res.status).toBe(200);
      expect(assets.fetch).toHaveBeenLastCalledWith(req);
    }
    expect(assets.fetch).toHaveBeenCalledTimes(4);
  });

  it('returns a JSON 404 for non-API paths when no ASSETS binding exists', async () => {
    expect((await handleCloudflareRequest(request('/'))).status).toBe(404);
    expect((await handleCloudflareRequest(request('/'), {})).status).toBe(404);
    expect((await handleCloudflareRequest(request('/'), { ASSETS: {} })).status).toBe(404);
  });

  it('validates input without any upstream call', async () => {
    const { calls, deps } = biliEnvironment();
    for (const path of ['/api/folders', '/api/media-page', '/api/part-duration?bvid=abc']) {
      expect((await handleCloudflareRequest(request(path), {}, deps)).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it('refuses valid requests without a ticket (403) before touching Bilibili', async () => {
    const { calls, deps } = biliEnvironment();
    const res = await handleCloudflareRequest(request('/api/folders?mid=100000001'), {}, deps);
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });
});

function createBili() {
  return biliEnvironment();
}

describe('Cloudflare Workers full flow (contract mock at the Bilibili transport)', () => {
  it('ticket -> folders -> media-page -> part-duration, reusing session token after first bootstrap', async () => {
    const { calls, deps } = biliEnvironment();
    const run = (req) => handleCloudflareRequest(req, {}, deps);

    const ticket = await run(request('/api/ticket'));
    expect(ticket.status).toBe(200);
    let cookie = cookieFrom(ticket);

    const folders = await run(request('/api/folders?mid=100000001', { headers: { cookie, 'x-fav-session': 'YnV2aWQzPVg' } }));
    expect(folders.status).toBe(200);
    const foldersBody = await folders.json();
    expect(foldersBody.folders).toHaveLength(foldersSample.data.list.length);
    expect(foldersBody.folders[0]).toMatchObject({ mediaId: 900000001, title: '示例UP主', mediaCount: 29 });
    expect(typeof foldersBody.session).toBe('string');
    cookie = cookieFrom(folders);

    const page = await run(
      request('/api/media-page?mediaId=900000001&pn=1&mid=100000001', {
        headers: { cookie, 'x-fav-session': foldersBody.session },
      }),
    );
    expect(page.status).toBe(200);
    const pageBody = await page.json();
    expect(pageBody.medias).toHaveLength(mediaSample.data.medias.length);
    expect(pageBody.hasMore).toBe(false);
    cookie = cookieFrom(page);

    const part = await run(
      request('/api/part-duration?bvid=BV1TG411W7yx', {
        headers: { cookie, 'x-fav-session': pageBody.session },
      }),
    );
    expect(part.status).toBe(200);
    expect(await part.json()).toMatchObject({
      ok: true,
      bvid: 'BV1TG411W7yx',
      parts: pagelistSample.data.map((item) => ({
        index: item.page,
        title: item.part,
        duration: item.duration,
      })),
    });

    expect(calls).toHaveLength(3);
  });

  it('does not trip the breaker when bootstrap finger/spi returns HTTP 412 on a datacenter egress IP', async () => {
    const calls = [];
    const fetchImpl = vi.fn(async (url) => {
      calls.push(url);
      if (url === 'https://www.bilibili.com/') {
        return new Response('<html>验证码</html>', { status: 412 });
      }
      if (url.includes('/x/frontend/finger/spi')) {
        return new Response('', { status: 412 });
      }
      if (url.includes('GenWebTicket')) {
        return new Response(JSON.stringify(ticketSample), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/x/v3/fav/resource/list')) {
        return new Response(JSON.stringify(mediaSample), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected upstream request: ${url}`);
    });
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0, now: () => NOW, rng: () => 0.5 });
    const { deps } = biliEnvironment();
    const { client: _ignoredClient, ...restDeps } = deps;
    const run = (req) => handleCloudflareRequest(req, {}, { ...restDeps, client });

    const cookie = cookieFrom(await run(request('/api/ticket')));
    const page = await run(
      request('/api/media-page?mediaId=900000001&pn=1', {
        headers: { cookie },
      }),
    );
    expect(page.status).toBe(200);
    expect((await page.json()).medias).toHaveLength(mediaSample.data.medias.length);
    expect(calls).toHaveLength(4);
    expect(await (await run(request('/api/ticket'))).json()).toMatchObject({ riskBlocked: false });
  });

  it('uses instance memory (never caches.default) for the 10-min risk cooldown on -352', async () => {
    const cache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(async () => {}),
    };
    vi.stubGlobal('caches', { default: cache });
    try {
      const { deps } = biliEnvironment();
      const failing = createBiliClient({
        fetchImpl: async () =>
          new Response(JSON.stringify({ code: -352, message: '风控', ttl: 1, data: null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        timeoutMs: 0,
        retries: 0,
      });
      const { riskBreaker: _ignored, ...depsWithoutBreaker } = deps;
      const run = (req) =>
        handleCloudflareRequest(req, {}, { ...depsWithoutBreaker, client: failing });
      const cookie = cookieFrom(await run(request('/api/ticket')));
      const res = await run(
        request('/api/media-page?mediaId=1&pn=1', {
          headers: { cookie, 'x-fav-session': 'YnV2aWQzPVg' },
        }),
      );
      expect(res.status).toBe(503);
      await expect(res.json()).resolves.toMatchObject({
        ok: false,
        error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_MESSAGE },
      });
      expect(cookieFrom(res)).toContain('fav_ticket=');
      expect(cache.match).not.toHaveBeenCalled();
      expect(cache.put).not.toHaveBeenCalled();

      const ticketRes = await run(request('/api/ticket'));
      expect(await ticketRes.json()).toMatchObject({ riskBlocked: true });
    } finally {
      defaultRiskBreaker.reset();
      vi.unstubAllGlobals();
    }
  });

  it('enforces the 5-statistics-per-10-minutes limit with a JSON 429', async () => {
    const { deps } = biliEnvironment();
    const run = (req) => handleCloudflareRequest(req, {}, deps);
    let cookie = cookieFrom(await run(request('/api/ticket')));
    for (let i = 0; i < 5; i += 1) {
      const ok = await run(withCookie(`/api/media-page?mediaId=${100 + i}&pn=1`, cookie));
      expect(ok.status).toBe(200);
      cookie = cookieFrom(ok);
    }
    const res = await run(withCookie('/api/media-page?mediaId=999&pn=1', cookie));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
    expect((await res.json()).error.message).toContain('统计过于频繁');
  });

  it('honours RATE_LIMIT_SECRET from the Workers env', async () => {
    const { deps } = biliEnvironment();
    const env = { RATE_LIMIT_SECRET: 'worker-secret' };
    const cookie = cookieFrom(await handleCloudflareRequest(request('/api/ticket'), env, deps));
    const ok = await handleCloudflareRequest(withCookie('/api/folders?mid=1', cookie), env, deps);
    expect(ok.status).toBe(200);
    const wrongEnv = await handleCloudflareRequest(withCookie('/api/folders?mid=1', cookie), {}, deps);
    expect(wrongEnv.status).toBe(403);
  });
});
