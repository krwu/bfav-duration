import { describe, it, expect, vi } from 'vitest';
import {
  parsePositiveId,
  handleFolders,
  handleMediaPage,
  handlePartDuration,
  handleSpeed,
  handleTicket,
  SESSION_HEADER,
} from '../../server/handlers.js';
import { BiliApiError, createBiliClient } from '../../server/bili-client.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { createRiskBreaker, RISK_MESSAGE } from '../../server/risk-breaker.js';
import { createAnonSessionCache } from '../../server/anon-session.js';
import { WEB_TICKET_REFRESH_SECONDS } from '../../shared/bili-ticket.js';
import {
  TICKET_COOKIE_NAME,
  createTicketPayload,
  resolveSecret,
  signTicket,
  verifyTicket,
} from '../../server/ticket.js';
import { encodeSession, decodeSession } from '../../shared/session.js';
import { onRequestGet as foldersOnGet } from '../../cloud-functions/api/folders.js';
import { onRequestGet as ticketOnGet } from '../../cloud-functions/api/ticket.js';
import { onRequestGet as speedOnGet, onRequestOptions as speedOnOptions } from '../../cloud-functions/api/speed.js';
import { onRequestGet as mediaPageOnGet } from '../../cloud-functions/api/media-page.js';
import { onRequestGet as partDurationOnGet } from '../../cloud-functions/api/part-duration.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOW, activeRun, authed, call, cookieFrom, fixedBytes } from './helpers.js';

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

describe('handleSpeed', () => {
  it('returns 200 and {"status":"ok"} with CORS for any origin and explicit no-cache', async () => {
    const res = handleSpeed(new Request('https://example.com/api/speed', { headers: { origin: 'https://other.example' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toContain('GET');
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
  });

  it('answers an OPTIONS preflight for any origin without requiring a ticket', () => {
    const res = handleSpeed(new Request('https://example.com/api/speed', { method: 'OPTIONS' }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('rejects other methods while still advertising CORS and no-cache', async () => {
    const res = handleSpeed(new Request('https://example.com/api/speed', { method: 'POST' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });
});

describe('handleTicket', () => {
  it('issues an HttpOnly session cookie for a first visit', async () => {
    const rateLimiter = createRateLimiter();
    const riskBreaker = createRiskBreaker();
    const res = await handleTicket(request('/api/ticket'), {
      now: () => NOW,
      rateLimiter,
      riskBreaker,
      randomBytes: fixedBytes,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toMatch(/^fav_ticket=[\w-]+\.[\w-]+; HttpOnly; SameSite=Lax; Path=\/api; Secure$/);
    expect(setCookie).not.toContain('Max-Age');
    await expect(res.json()).resolves.toEqual({
      ok: true,
      reused: false,
      expiresAt: NOW + 60 * 60 * 1000,
      remainingRuns: 5,
      riskBlocked: false,
    });
    const token = setCookie.split(';')[0].split('=').slice(1).join('=');
    const verified = await verifyTicket(token, resolveSecret(), NOW);
    expect(verified.ok).toBe(true);
    expect(verified.payload.id).toBe('0102030405060708090a0b0c0d0e0f10');
  });

  it('reports riskBlocked: true and riskRetryAfter when global breaker is active', async () => {
    const riskBreaker = createRiskBreaker();
    await riskBreaker.trip(NOW);
    const res = await handleTicket(request('/api/ticket'), {
      now: () => NOW + 120_000,
      rateLimiter: createRateLimiter(),
      riskBreaker,
      randomBytes: fixedBytes,
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      riskBlocked: true,
      riskRetryAfter: 480,
    });
  });

  it('omits Secure on plain http (local dev)', async () => {
    const res = await handleTicket(new Request('http://localhost:8787/api/ticket'), {
      now: () => NOW,
      rateLimiter: createRateLimiter(),
      riskBreaker: createRiskBreaker(),
    });
    expect(res.headers.get('set-cookie')).not.toContain('Secure');
  });

  it('reuses a valid ticket without issuing a new cookie or resetting quota', async () => {
    const a = await authed({ payload: { runs: [NOW - 1000, NOW - 500] } });
    const res = await handleTicket(request('/api/ticket', a.headers), a.deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      reused: true,
      remainingRuns: 3,
      riskBlocked: false,
    });
  });

  it('issues a new ticket for an expired or tampered cookie', async () => {
    const expired = await authed();
    const later = { ...expired.deps, now: () => NOW + 61 * 60 * 1000 };
    const res1 = await handleTicket(request('/api/ticket', expired.headers), later);
    expect(res1.headers.get('set-cookie')).toContain('fav_ticket=');
    expect((await res1.json()).reused).toBe(false);

    const res2 = await handleTicket(
      request('/api/ticket', { cookie: `${TICKET_COOKIE_NAME}=${expired.token}x` }),
      expired.deps,
    );
    expect((await res2.json()).reused).toBe(false);
  });

  it('limits new tickets per IP with a 429 and Retry-After', async () => {
    const rateLimiter = createRateLimiter();
    const deps = { now: () => NOW, rateLimiter, riskBreaker: createRiskBreaker() };
    for (let i = 0; i < 5; i += 1) {
      const ok = await handleTicket(request('/api/ticket', { 'cf-connecting-ip': '9.9.9.9' }), deps);
      expect(ok.status).toBe(200);
    }
    const res = await handleTicket(request('/api/ticket', { 'cf-connecting-ip': '9.9.9.9' }), deps);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
    expect(res.headers.get('set-cookie')).toBeNull();
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'rate-limit', code: 'ip-ticket-limit', retryAfter: 600 },
    });
  });
});

describe('ticket guard (all proxy endpoints)', () => {
  const targets = [
    ['folders', handleFolders, '/api/folders?mid=1'],
    ['media-page', handleMediaPage, '/api/media-page?mediaId=1&pn=1'],
    ['part-duration', handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx'],
  ];

  it.each(targets)('%s: no cookie -> 403 missing-ticket, no upstream call', async (_n, handler, path) => {
    const client = fakeFoldersClient();
    const res = await handler(request(path), { client, now: () => NOW, rateLimiter: createRateLimiter() });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'auth', code: 'missing-ticket' },
    });
    expect(client.bootstrap).not.toHaveBeenCalled();
  });

  it.each(targets)('%s: forged cookie -> 403 invalid-ticket', async (_n, handler, path) => {
    const a = await authed({ headers: { cookie: `${TICKET_COOKIE_NAME}=forged.token` } });
    const res = await handler(request(path, a.headers), { ...a.deps, client: fakeFoldersClient() });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error: { stage: 'auth', code: 'invalid-ticket' } });
  });

  it.each(targets)('%s: expired cookie -> 403 expired-ticket', async (_n, handler, path) => {
    const a = await authed();
    const res = await handler(request(path, a.headers), {
      ...a.deps,
      now: () => NOW + 61 * 60 * 1000,
      client: fakeFoldersClient(),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error: { stage: 'auth', code: 'expired-ticket' } });
  });

  it('validates input before the ticket (bad input is a 400, not a 403)', async () => {
    expect((await handleFolders(request('/api/folders'))).status).toBe(400);
    expect((await handleMediaPage(request('/api/media-page?mediaId=1'))).status).toBe(400);
    expect((await handlePartDuration(request('/api/part-duration?bvid=abc'))).status).toBe(400);
  });

  it('a ticket signed with another secret is rejected; RATE_LIMIT_SECRET via env is honoured', async () => {
    const payload = createTicketPayload({ now: NOW, randomBytes: fixedBytes });
    const token = await signTicket(payload, 'env-secret');
    const headers = { cookie: `${TICKET_COOKIE_NAME}=${token}` };
    const deps = {
      now: () => NOW,
      rateLimiter: createRateLimiter(),
      riskBreaker: createRiskBreaker(),
      anonSessionCache: createAnonSessionCache(),
      client: fakeFoldersClient(),
    };
    expect((await handleFolders(request('/api/folders?mid=1', headers), deps)).status).toBe(403);
    const ok = await handleFolders(request('/api/folders?mid=1', headers), {
      ...deps,
      env: { RATE_LIMIT_SECRET: 'env-secret' },
    });
    expect(ok.status).toBe(200);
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
    const res = await call(handleFolders, '/api/folders?mid=100000001', { deps: { client } });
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

  it('writes the updated ticket (one folders lookup recorded)', async () => {
    const res = await call(handleFolders, '/api/folders?mid=1', { deps: { client: fakeFoldersClient() } });
    const token = cookieFrom(res).split('=').slice(1).join('=');
    const verified = await verifyTicket(token, resolveSecret(), NOW);
    expect(verified.payload.folders).toEqual([NOW]);
  });

  it('rate limits rapid lookups with 429 + Retry-After and no upstream call', async () => {
    const client = fakeFoldersClient();
    const a = await authed({ deps: { client } });
    for (let i = 0; i < 4; i += 1) {
      expect((await handleFolders(request('/api/folders?mid=1', a.headers), a.deps)).status).toBe(200);
    }
    const res = await handleFolders(request('/api/folders?mid=1', a.headers), a.deps);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'rate-limit', code: 'rate-limited' },
    });
    expect(client.fetchFolders).toHaveBeenCalledTimes(4);
  });

  it('reuses a session header and skips bootstrap', async () => {
    const client = fakeFoldersClient();
    const token = encodeSession('COOKIE');
    const res = await call(handleFolders, '/api/folders?mid=100000001', {
      deps: { client },
      headers: { [SESSION_HEADER]: token },
    });
    expect(res.status).toBe(200);
    expect(client.bootstrap).not.toHaveBeenCalled();
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, 'COOKIE');
  });

  it('mints a local fingerprint when localSessionOnly is set', async () => {
    const client = fakeFoldersClient();
    const res = await call(handleFolders, '/api/folders?mid=100000001', {
      deps: { client, localSessionOnly: true, now: () => NOW, rng: () => 0.5 },
    });
    expect(client.bootstrap).not.toHaveBeenCalled();
    const body = await res.json();
    const cookie = decodeSession(body.session);
    expect(cookie).toContain('buvid3=');
    expect(client.fetchFolders).toHaveBeenCalledWith(100000001, cookie);
  });

  it('reuses instance anonSessionCache across requests and refreshes bili_ticket near expiry', async () => {
    const nearExp = Math.floor(NOW / 1000) + WEB_TICKET_REFRESH_SECONDS - 10;
    const client = fakeFoldersClient({
      bootstrap: vi.fn(async () => `buvid3=CACHED; bili_ticket=T1; bili_ticket_expires=${nearExp + 1000}`),
      refreshWebTicket: vi.fn(async () => `buvid3=CACHED; bili_ticket=T2; bili_ticket_expires=${nearExp + 5000}`),
    });
    const anonSessionCache = createAnonSessionCache();
    const a = await authed({ deps: { client, anonSessionCache } });

    const first = await handleFolders(request('/api/folders?mid=1', a.headers), a.deps);
    expect(first.status).toBe(200);
    expect(client.bootstrap).toHaveBeenCalledTimes(1);

    // Second request (new user, no session header) reuses cached cookie without bootstrap.
    const second = await handleFolders(request('/api/folders?mid=2', a.headers), a.deps);
    expect(second.status).toBe(200);
    expect(client.bootstrap).toHaveBeenCalledTimes(1);
    expect(client.refreshWebTicket).not.toHaveBeenCalled();

    // Advance clock near ticket expiry -> refreshes bili_ticket instead of full bootstrap.
    const third = await handleFolders(request('/api/folders?mid=3', a.headers), {
      ...a.deps,
      now: () => NOW + 1000 * 1000,
    });
    expect(third.status).toBe(200);
    expect(client.refreshWebTicket).toHaveBeenCalledTimes(1);
  });

  it('logs a safe diagnostic on upstream failure', async () => {
    const client = fakeFoldersClient({
      fetchFolders: vi.fn(async () => {
        throw new BiliApiError('folders', -404, '啥都木有');
      }),
    });
    await call(handleFolders, '/api/folders?mid=1', { deps: { client } });
    expect(errorSpy).toHaveBeenCalledWith(
      '[fav-duration] upstream error',
      expect.stringContaining('"stage":"folders"'),
    );
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('SESSDATA');
  });

  it('maps non-risk BiliApiError to 502 and risk-control error to 503 global 10-min cooldown', async () => {
    const nonRiskClient = fakeFoldersClient({
      fetchFolders: vi.fn(async () => {
        throw new BiliApiError('folders', -404, '啥都木有');
      }),
    });
    const res502 = await call(handleFolders, '/api/folders?mid=1', { deps: { client: nonRiskClient } });
    expect(res502.status).toBe(502);
    expect(cookieFrom(res502)).toContain('fav_ticket=');
    await expect(res502.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'folders', code: -404 },
    });

    const riskClient = fakeFoldersClient({
      fetchFolders: vi.fn(async () => {
        throw new BiliApiError('folders', -352, '风控校验失败', { riskControl: true });
      }),
    });
    const riskBreaker = createRiskBreaker();
    const anonSessionCache = createAnonSessionCache();
    anonSessionCache.set('buvid3=OLD', NOW);
    const res503 = await call(handleFolders, '/api/folders?mid=1', {
      deps: { client: riskClient, riskBreaker, anonSessionCache },
    });
    expect(res503.status).toBe(503);
    expect(res503.headers.get('retry-after')).toBe('600');
    await expect(res503.json()).resolves.toMatchObject({
      ok: false,
      error: {
        stage: 'risk-control',
        code: 'upstream-risk-control',
        message: RISK_MESSAGE,
        retryAfter: 600,
      },
    });
    expect(anonSessionCache.get(NOW)).toBeNull();

    // Another user is immediately blocked without calling Bilibili or consuming quota.
    const otherClient = fakeFoldersClient();
    const otherRes = await call(handleFolders, '/api/folders?mid=2', {
      deps: { client: otherClient, riskBreaker },
    });
    expect(otherRes.status).toBe(503);
    expect(otherClient.bootstrap).not.toHaveBeenCalled();
    expect(otherClient.fetchFolders).not.toHaveBeenCalled();
  });

  it('maps an unexpected error to 500', async () => {
    const client = fakeFoldersClient({
      bootstrap: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const res = await call(handleFolders, '/api/folders?mid=1', { deps: { client } });
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'internal' } });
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
  const localDeps = { localSessionOnly: true, now: () => NOW, rng: () => 0.5 };

  it('rejects missing mediaId or pn', async () => {
    expect((await handleMediaPage(request('/api/media-page'))).status).toBe(400);
    expect((await handleMediaPage(request('/api/media-page?mediaId=1'))).status).toBe(400);
    expect((await handleMediaPage(request('/api/media-page?mediaId=abc&pn=1'))).status).toBe(400);
  });

  it('pn=1 returns one page, a session and a ticket carrying the new run', async () => {
    const client = pageClient();
    const res = await call(handleMediaPage, '/api/media-page?mediaId=900000001&pn=1&mid=100000001', {
      deps: { client },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, mediaId: 900000001, pn: 1, hasMore: false });
    expect(body.medias).toHaveLength(mediaSample.data.medias.length);
    expect(body.info.title).toBe('示例UP主');
    expect(decodeSession(body.session)).toBe('COOKIE');
    expect(client.fetchMediaPage).toHaveBeenCalledWith(900000001, 1, 'COOKIE', { mid: 100000001 });

    const token = cookieFrom(res).split('=').slice(1).join('=');
    const { payload } = await verifyTicket(token, resolveSecret(), NOW);
    expect(payload.runs).toEqual([NOW]);
    expect(payload.runMedia).toBe(900000001);
    expect(payload.runId).toMatch(/^[0-9a-f]{32}$/);
    expect(payload.runExp).toBe(NOW + 20 * 60 * 1000);
  });

  it('pn>1 without a run is a 403 (stage run) and never reaches Bilibili', async () => {
    const client = pageClient();
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=2', { deps: { client } });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error: { stage: 'run', code: 'missing-run' } });
    expect(client.fetchMediaPage).not.toHaveBeenCalled();
  });

  it('pn>1 rides on the active run without rewriting the ticket', async () => {
    const client = pageClient();
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=2', {
      deps: { client },
      payload: activeRun(1),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(client.fetchMediaPage).toHaveBeenCalledWith(1, 2, 'COOKIE', { mid: null });
  });

  it('pn>1 for a different folder than the active run is a 403', async () => {
    const res = await call(handleMediaPage, '/api/media-page?mediaId=2&pn=2', {
      deps: { client: pageClient() },
      payload: activeRun(1),
    });
    expect(res.status).toBe(403);
  });

  it('the 6th statistic within 10 minutes is a 429 with a friendly message', async () => {
    const client = pageClient();
    const a = await authed({ deps: { client } });
    let cookie = a.headers.cookie;
    for (let i = 0; i < 5; i += 1) {
      const ok = await handleMediaPage(request(`/api/media-page?mediaId=${100 + i}&pn=1`, { cookie }), a.deps);
      expect(ok.status).toBe(200);
      cookie = cookieFrom(ok);
    }
    const res = await handleMediaPage(request('/api/media-page?mediaId=999&pn=1', { cookie }), a.deps);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('600');
    const body = await res.json();
    expect(body.error).toMatchObject({ stage: 'rate-limit', code: 'run-limit', retryAfter: 600 });
    expect(body.error.message).toContain('统计过于频繁');
    expect(client.fetchMediaPage).toHaveBeenCalledTimes(5);
  });

  it('a stale cookie cannot reset the counter on the same instance', async () => {
    const client = pageClient();
    const a = await authed({ deps: { client } });
    for (let i = 0; i < 5; i += 1) {
      await handleMediaPage(request(`/api/media-page?mediaId=${100 + i}&pn=1`, a.headers), a.deps);
    }
    // Always sending the very first cookie (no runs) is still rejected.
    const res = await handleMediaPage(request('/api/media-page?mediaId=999&pn=1', a.headers), a.deps);
    expect(res.status).toBe(429);
  });

  it('maps risk-control code (-352) to 503 and trips global cooldown', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: -352, message: '风控', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const riskBreaker = createRiskBreaker();
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=1', {
      deps: { client, riskBreaker, ...localDeps },
    });
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_MESSAGE },
    });
    expect((await riskBreaker.check(NOW)).blocked).toBe(true);
  });

  it('maps -404 to 502', async () => {
    const client = pageClient({
      fetchMediaPage: vi.fn(async () => {
        throw new BiliApiError('media', -404, '啥都木有');
      }),
    });
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=1', { deps: { client } });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { code: -404 } });
  });

  it('maps HTTP errors to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: 0, message: 'OK' }, 502));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=1', {
      deps: { client, ...localDeps },
    });
    expect(res.status).toBe(502);
  });

  it('maps a network error to 502', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=1', {
      deps: { client, ...localDeps },
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'media' } });
  });

  it('accepts data: null as invalid-data from the real client', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: 0, message: 'OK', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handleMediaPage, '/api/media-page?mediaId=1&pn=1', {
      deps: { client, ...localDeps },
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
    const res = await call(handleMediaPage, '/api/media-page?mediaId=900000001&pn=1', {
      deps: { client, ...localDeps },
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
    fetchPartList: vi.fn(async () => [
      { index: 1, title: 'P1 正片', duration: 289 },
      { index: 2, title: 'P2 花絮', duration: 120 },
    ]),
    ...overrides,
  });
  const withRun = { payload: activeRun(1) };
  const localDeps = { localSessionOnly: true, now: () => NOW, rng: () => 0.5 };

  it('rejects a missing or illegal bvid', async () => {
    expect((await handlePartDuration(request('/api/part-duration'))).status).toBe(400);
    expect((await handlePartDuration(request('/api/part-duration?bvid=abc'))).status).toBe(400);
  });

  it('requires an active run (403 missing-run, no upstream call)', async () => {
    const client = partClient();
    const res = await call(handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx', { deps: { client } });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error: { stage: 'run', code: 'missing-run' } });
    expect(client.fetchPartList).not.toHaveBeenCalled();
  });

  it('returns the full part list without rewriting the ticket', async () => {
    const client = partClient();
    const res = await call(handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx', {
      deps: { client },
      ...withRun,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      bvid: 'BV1TG411W7yx',
      parts: [
        { index: 1, title: 'P1 正片', duration: 289 },
        { index: 2, title: 'P2 花絮', duration: 120 },
      ],
    });
    expect(decodeSession(body.session)).toBe('COOKIE');
  });

  it('passes the pagelist fixture through the real client, keeping invalid durations as null', async () => {
    const broken = {
      ...pagelistSample,
      data: pagelistSample.data.map((item, index) => (index === 0 ? { ...item, duration: 0 } : item)),
    };
    const fetchImpl = vi.fn(async () => jsonHttp(broken));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx', {
      deps: { client, ...localDeps },
      ...withRun,
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.parts).toEqual([
      { index: 1, title: 'P1 正片', duration: null },
      { index: 2, title: 'P2 花絮', duration: 120 },
      { index: 3, title: 'P3 彩蛋', duration: 60 },
    ]);
  });

  it('maps an empty pagelist to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: 0, message: '0', ttl: 1, data: [] }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx', {
      deps: { client, ...localDeps },
      ...withRun,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { stage: 'pagelist' } });
  });

  it('maps pagelist business errors to 502', async () => {
    const fetchImpl = vi.fn(async () => jsonHttp({ code: -404, message: '啥都木有', ttl: 1, data: null }));
    const client = createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 });
    const res = await call(handlePartDuration, '/api/part-duration?bvid=BV1TG411W7yx', {
      deps: { client, ...localDeps },
      ...withRun,
    });
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: { code: -404 } });
  });
});

describe('ticket -> media-page -> part-duration (cookie hand-off, as the browser does it)', () => {
  it('works end to end across rotating Set-Cookie values', async () => {
    const client = {
      bootstrap: vi.fn(async () => 'COOKIE'),
      fetchFolders: vi.fn(async () => ({ count: 0, folders: [] })),
      fetchMediaPage: vi.fn(async () => ({ info: {}, medias: [], hasMore: false })),
      fetchPartList: vi.fn(async () => [{ index: 1, title: 'P1', duration: 7 }]),
    };
    const deps = {
      now: () => NOW,
      rateLimiter: createRateLimiter(),
      riskBreaker: createRiskBreaker(),
      anonSessionCache: createAnonSessionCache(),
      client,
    };

    const t = await handleTicket(request('/api/ticket'), deps);
    let cookie = cookieFrom(t);
    const folders = await handleFolders(request('/api/folders?mid=5', { cookie }), deps);
    expect(folders.status).toBe(200);
    cookie = cookieFrom(folders);
    const page = await handleMediaPage(request('/api/media-page?mediaId=9&pn=1', { cookie }), deps);
    expect(page.status).toBe(200);
    cookie = cookieFrom(page);
    const part = await handlePartDuration(request('/api/part-duration?bvid=BV1TG411W7yx', { cookie }), deps);
    expect(part.status).toBe(200);
    expect(await part.json()).toMatchObject({ parts: [{ index: 1, title: 'P1', duration: 7 }] });
  });
});

describe('Cloud Function thin wrappers (offline via ctx.deps seam)', () => {
  const wrap = async (path, { payload, headers } = {}) => {
    const a = await authed({ payload, headers });
    return { request: request(path, a.headers), deps: a.deps };
  };

  it('/api/speed wrapper returns ok for GET and a CORS preflight for OPTIONS', async () => {
    const get = await speedOnGet({ request: request('/api/speed') });
    expect(get.status).toBe(200);
    expect(get.headers.get('cache-control')).toBe('no-cache');
    expect(get.headers.get('access-control-allow-origin')).toBe('*');
    await expect(get.json()).resolves.toEqual({ status: 'ok' });

    const options = await speedOnOptions({
      request: new Request('https://example.com/api/speed', { method: 'OPTIONS' }),
    });
    expect(options.status).toBe(204);
    expect(options.headers.get('cache-control')).toBe('no-cache');
    expect(options.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('/api/ticket wrapper issues a ticket', async () => {
    const res = await ticketOnGet({
      request: request('/api/ticket'),
      deps: { now: () => NOW, rateLimiter: createRateLimiter(), riskBreaker: createRiskBreaker() },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('fav_ticket=');
  });

  it('/api/folders wrapper forwards the request and returns JSON', async () => {
    const client = fakeFoldersClient();
    const ctx = await wrap('/api/folders?mid=100000001');
    const res = await foldersOnGet({ request: ctx.request, deps: { ...ctx.deps, client } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, count: 2 });
  });

  it('wrappers reject bad input without any network call', async () => {
    const res = await foldersOnGet({ request: request('/api/folders'), deps: {} });
    expect(res.status).toBe(400);
  });

  it('wrappers reject a missing ticket with 403', async () => {
    const res = await foldersOnGet({ request: request('/api/folders?mid=1'), deps: {} });
    expect(res.status).toBe(403);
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
    const ctx = await wrap('/api/media-page?mediaId=1&pn=1');
    const res = await mediaPageOnGet({ request: ctx.request, deps: { ...ctx.deps, client } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, pn: 1, medias: [] });
  });

  it('/api/part-duration wrapper forwards the request', async () => {
    const client = {
      bootstrap: vi.fn(async () => 'COOKIE'),
      fetchPartList: vi.fn(async () => [{ index: 1, title: 'P1', duration: 12 }]),
    };
    const ctx = await wrap('/api/part-duration?bvid=BV1TG411W7yx', { payload: activeRun(1) });
    const res = await partDurationOnGet({ request: ctx.request, deps: { ...ctx.deps, client } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, parts: [{ index: 1, title: 'P1', duration: 12 }] });
  });
});
