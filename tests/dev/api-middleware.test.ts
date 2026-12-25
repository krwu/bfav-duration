import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createApiMiddleware,
  isApiPath,
  toWebRequest,
  writeWebResponse,
} from '../../dev/api-middleware';
import { apiDevPlugin } from '../../dev/vite-api-plugin';
import { handleCloudflareRequest } from '../../cloudflare/index.js';
import { createBiliClient } from '../../server/bili-client.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { createRiskBreaker } from '../../server/risk-breaker.js';
import { createAnonSessionCache } from '../../server/anon-session.js';
import { NOW, fixedBytes } from '../server/helpers.js';

vi.spyOn(console, 'error').mockImplementation(() => {});

interface FakeRes {
  statusCode: number;
  headers: Map<string, string | string[]>;
  body: Buffer | string | undefined;
  ended: boolean;
  setHeader: (name: string, value: string | string[]) => void;
  getHeader: (name: string) => string | string[] | undefined;
  end: (chunk?: Buffer | string) => void;
}

function fakeRes(): FakeRes {
  const res: FakeRes = {
    statusCode: 200,
    headers: new Map(),
    body: undefined,
    ended: false,
    setHeader(name, value) {
      res.headers.set(name.toLowerCase(), value);
    },
    getHeader(name) {
      return res.headers.get(name.toLowerCase());
    },
    end(chunk) {
      if (chunk !== undefined) res.body = chunk;
      res.ended = true;
    },
  };
  return res;
}

function fakeReq(url: string, init: Partial<IncomingMessage> = {}): IncomingMessage {
  return { url, method: 'GET', headers: { host: 'localhost:5173' }, ...init } as IncomingMessage;
}

const asRes = (res: FakeRes) => res as unknown as ServerResponse;
const bodyText = (res: FakeRes) => (res.body === undefined ? '' : res.body.toString());

describe('isApiPath', () => {
  it('accepts /api and every /api/* path, with or without query/trailing slash', () => {
    for (const url of [
      '/api',
      '/api/',
      '/api/speed',
      '/api/speed/',
      '/api/folders?mid=1',
      '/api/media-page?mediaId=1&pn=1#frag',
      '/api/part-duration/',
    ]) {
      expect(isApiPath(url), url).toBe(true);
    }
  });

  it('rejects everything that is not an API path', () => {
    for (const url of ['/', '/index.html', '/apix', '/apiary/list', '/src/api.ts', '/assets/app.js', '', undefined, null]) {
      expect(isApiPath(url), String(url)).toBe(false);
    }
  });
});

describe('toWebRequest', () => {
  it('rebuilds the absolute URL from host + path and keeps the method', () => {
    const request = toWebRequest(fakeReq('/api/folders?mid=100000001'));
    expect(request.method).toBe('GET');
    expect(request.url).toBe('http://localhost:5173/api/folders?mid=100000001');

    const post = toWebRequest(fakeReq('/api/folders', { method: 'post' }));
    expect(post.method).toBe('POST');
  });

  it('forwards request headers, including repeated values', () => {
    const request = toWebRequest(
      fakeReq('/api/media-page', {
        headers: {
          host: 'localhost:5173',
          cookie: 'fav_ticket=abc',
          'x-fav-session': 'YnV2aWQzPVg',
          'x-multi': ['a', 'b'],
        } as unknown as IncomingMessage['headers'],
      }),
    );
    expect(request.headers.get('cookie')).toBe('fav_ticket=abc');
    expect(request.headers.get('x-fav-session')).toBe('YnV2aWQzPVg');
    expect(request.headers.get('x-multi')).toBe('a, b');
  });

  it('defaults to http, but honours x-forwarded-proto: https (secure cookie flag)', () => {
    expect(new URL(toWebRequest(fakeReq('/api/ticket')).url).protocol).toBe('http:');
    const forwarded = toWebRequest(
      fakeReq('/api/ticket', {
        headers: { host: 'preview.example', 'x-forwarded-proto': 'https' } as unknown as IncomingMessage['headers'],
      }),
    );
    expect(forwarded.url).toBe('https://preview.example/api/ticket');
  });

  it('falls back to localhost and "/" for a missing host or url', () => {
    const request = toWebRequest({ method: 'GET', headers: {} } as unknown as IncomingMessage);
    expect(request.url).toBe('http://localhost/');
  });
});

describe('writeWebResponse', () => {
  it('copies status, headers and body bytes', async () => {
    const res = fakeRes();
    await writeWebResponse(
      asRes(res),
      new Response('{"ok":true}', {
        status: 201,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.getHeader('content-type')).toBe('application/json; charset=utf-8');
    expect(res.getHeader('cache-control')).toBe('no-store');
    expect(bodyText(res)).toBe('{"ok":true}');
    expect(res.ended).toBe(true);
  });

  it('keeps every set-cookie header separate', async () => {
    const headers = new Headers();
    headers.append('set-cookie', 'fav_ticket=abc; HttpOnly; Path=/api');
    headers.append('set-cookie', 'other=1; Path=/api');
    const res = fakeRes();
    await writeWebResponse(asRes(res), new Response(null, { status: 204, headers }));
    expect(res.getHeader('set-cookie')).toEqual([
      'fav_ticket=abc; HttpOnly; Path=/api',
      'other=1; Path=/api',
    ]);
    expect(res.body).toBeUndefined();
    expect(res.ended).toBe(true);
  });
});

describe('createApiMiddleware', () => {
  it('hands non-API paths to Vite and never touches the response', async () => {
    const handle = vi.fn();
    const next = vi.fn();
    const res = fakeRes();
    createApiMiddleware({ handle })(fakeReq('/src/main.tsx'), asRes(res), next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(handle).not.toHaveBeenCalled();
    expect(res.ended).toBe(false);
  });

  it('answers API paths itself and never calls next (no SPA fallback)', async () => {
    const next = vi.fn();
    const res = fakeRes();
    const handle = vi.fn(
      async (_request: Request, _env: Record<string, unknown>) => Response.json({ status: 'ok' }),
    );
    createApiMiddleware({ handle, env: { RATE_LIMIT_SECRET: 'dev-secret' } })(
      fakeReq('/api/speed'),
      asRes(res),
      next,
    );
    await vi.waitFor(() => expect(res.ended).toBe(true));
    expect(next).not.toHaveBeenCalled();
    expect(handle).toHaveBeenCalledTimes(1);
    const [request, env] = handle.mock.calls[0];
    expect(request.url).toBe('http://localhost:5173/api/speed');
    expect(env).toEqual({ RATE_LIMIT_SECRET: 'dev-secret' });
    expect(res.getHeader('content-type')).toContain('application/json');
    expect(JSON.parse(bodyText(res))).toEqual({ status: 'ok' });
  });

  it('turns a router crash into a JSON 500 instead of HTML', async () => {
    const next = vi.fn();
    const res = fakeRes();
    createApiMiddleware({ handle: async () => { throw new Error('boom'); } })(
      fakeReq('/api/folders?mid=1'),
      asRes(res),
      next,
    );
    await vi.waitFor(() => expect(res.ended).toBe(true));
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(500);
    expect(res.getHeader('content-type')).toContain('application/json');
    expect(JSON.parse(bodyText(res))).toMatchObject({
      ok: false,
      error: { stage: 'internal', code: 'internal' },
    });
  });
});

describe('createApiMiddleware with the real API router (offline)', () => {
  const calls: string[] = [];
  const client = createBiliClient({
    fetchImpl: async (url) => {
      calls.push(String(url));
      throw new Error(`unexpected upstream request: ${url}`);
    },
    timeoutMs: 0,
    retries: 0,
    now: () => NOW,
    rng: () => 0.5,
  });
  const handle = (request: Request, env: Record<string, unknown>) =>
    handleCloudflareRequest(request, env, {
      client,
      now: () => NOW,
      rng: () => 0.5,
      rateLimiter: createRateLimiter(),
      riskBreaker: createRiskBreaker(),
      anonSessionCache: createAnonSessionCache(),
      randomBytes: fixedBytes,
    });

  const call = async (url: string, init: Partial<IncomingMessage> = {}) => {
    const res = fakeRes();
    const next = vi.fn();
    createApiMiddleware({ handle })(fakeReq(url, init), asRes(res), next);
    await vi.waitFor(() => expect(res.ended).toBe(true));
    expect(next).not.toHaveBeenCalled();
    return res;
  };

  it('serves /api/speed as JSON with CORS and no-cache headers', async () => {
    const res = await call('/api/speed', {
      headers: { host: 'localhost:5173', origin: 'https://other.example' } as unknown as IncomingMessage['headers'],
    });
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('content-type')).toContain('application/json');
    expect(res.getHeader('cache-control')).toBe('no-cache');
    expect(res.getHeader('access-control-allow-origin')).toBe('*');
    expect(JSON.parse(bodyText(res))).toEqual({ status: 'ok' });
  });

  it('answers the OPTIONS preflight of /api/speed with 204 and no body', async () => {
    const res = await call('/api/speed', { method: 'OPTIONS' });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBeUndefined();
  });

  it('issues the ticket cookie on /api/ticket', async () => {
    const res = await call('/api/ticket');
    expect(res.statusCode).toBe(200);
    const cookie = res.getHeader('set-cookie');
    expect(Array.isArray(cookie) ? cookie.join(';') : String(cookie)).toContain('fav_ticket=');
    expect(JSON.parse(bodyText(res))).toMatchObject({ ok: true, reused: false });
  });

  it('never returns HTML for unknown /api/* paths (JSON 404, not the SPA)', async () => {
    for (const path of ['/api', '/api/', '/api/summary?mediaId=1', '/api/nope', '/api/folders/extra']) {
      const res = await call(path);
      expect(res.statusCode, path).toBe(404);
      expect(res.getHeader('content-type'), path).toContain('application/json');
      expect(JSON.parse(bodyText(res))).toMatchObject({ ok: false, error: { code: 'not-found' } });
    }
  });

  it('rejects non-GET API requests with a JSON 405', async () => {
    const res = await call('/api/folders?mid=1', { method: 'POST' });
    expect(res.statusCode).toBe(405);
    expect(JSON.parse(bodyText(res))).toMatchObject({ ok: false, error: { code: 'method' } });
  });

  it('validates input (400) and requires a ticket (403) without any upstream call', async () => {
    for (const path of ['/api/folders', '/api/media-page?mediaId=1', '/api/part-duration?bvid=abc']) {
      const res = await call(path);
      expect(res.statusCode, path).toBe(400);
      expect(res.getHeader('content-type'), path).toContain('application/json');
    }
    const unauthenticated = await call('/api/folders?mid=100000001');
    expect(unauthenticated.statusCode).toBe(403);
    expect(JSON.parse(bodyText(unauthenticated))).toMatchObject({
      ok: false,
      error: { stage: 'auth', code: 'missing-ticket' },
    });
    expect(calls).toEqual([]);
  });

  it('normalises a trailing slash on a known API route', async () => {
    expect((await call('/api/folders/')).statusCode).toBe(400);
  });
});

describe('apiDevPlugin', () => {
  const fakeServer = () => ({ middlewares: { use: vi.fn() } });
  /** Vite 6 types a server hook as a function or `{ handler }`. */
  const hookOf = (hook: unknown) =>
    (typeof hook === 'function' ? hook : (hook as { handler: (server: unknown) => void }).handler) as (
      server: unknown,
    ) => void;

  it('registers the API middleware on both the dev and the preview server', () => {
    const middleware = vi.fn();
    const plugin = apiDevPlugin({ middleware: middleware as never });
    expect(plugin.name).toBe('fav-duration:api-dev');

    const dev = fakeServer();
    const preview = fakeServer();
    hookOf(plugin.configureServer)(dev);
    hookOf(plugin.configurePreviewServer)(preview);

    expect(dev.middlewares.use).toHaveBeenCalledWith(middleware);
    expect(preview.middlewares.use).toHaveBeenCalledWith(middleware);
  });
});
