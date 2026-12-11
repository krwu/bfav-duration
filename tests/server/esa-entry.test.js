import { describe, it, expect, vi } from 'vitest';
import esa, { handleEsaRequest } from '../../esa/index.js';
import { createRiskBreaker, RISK_MESSAGE } from '../../server/risk-breaker.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { createAnonSessionCache } from '../../server/anon-session.js';
import { createBiliClient } from '../../server/bili-client.js';
import { NOW } from './helpers.js';

vi.spyOn(console, 'error').mockImplementation(() => {});

const request = (path, init = {}) => new Request(`https://example.com${path}`, init);

describe('ESA Node 24 entry', () => {
  it('exposes a fetch handler', () => {
    expect(typeof esa.fetch).toBe('function');
  });

  it('rejects non-GET with 405', async () => {
    const res = await handleEsaRequest(request('/api/folders?mid=1', { method: 'POST' }));
    expect(res.status).toBe(405);
  });

  it('returns 404 for unknown paths including /api/summary', async () => {
    expect((await handleEsaRequest(request('/api/summary?mediaId=1'))).status).toBe(404);
    expect((await handleEsaRequest(request('/'))).status).toBe(404);
  });

  it('routes /api/folders and validates input without a network call', async () => {
    const res = await handleEsaRequest(request('/api/folders'));
    expect(res.status).toBe(400);
  });

  it('routes /api/media-page and /api/part-duration', async () => {
    expect((await handleEsaRequest(request('/api/media-page'))).status).toBe(400);
    expect((await handleEsaRequest(request('/api/part-duration'))).status).toBe(400);
    expect((await handleEsaRequest(request('/api/part-duration?bvid=abc'))).status).toBe(400);
  });

  it('routes /api/speed for any origin with explicit no-cache', async () => {
    const res = await handleEsaRequest(request('/api/speed', { headers: { origin: 'https://other.example' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
    const preflight = await handleEsaRequest(request('/api/speed', { method: 'OPTIONS' }));
    expect(preflight.status).toBe(204);
  });

  it('routes /api/ticket and issues a visit ticket', async () => {
    const res = await handleEsaRequest(request('/api/ticket'));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('fav_ticket=');
    expect(await res.json()).toMatchObject({ ok: true, reused: false, remainingRuns: 5 });
  });

  it('rejects valid input without a ticket (403) before any upstream call', async () => {
    for (const path of ['/api/folders?mid=1', '/api/media-page?mediaId=1&pn=1', '/api/part-duration?bvid=BV1TG411W7yx']) {
      const res = await handleEsaRequest(request(path));
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { stage: 'auth', code: 'missing-ticket' } });
    }
  });

  it('honours RATE_LIMIT_SECRET from the platform env', async () => {
    const issued = await handleEsaRequest(request('/api/ticket'), { RATE_LIMIT_SECRET: 'esa-secret' });
    const cookie = issued.headers.get('set-cookie').split(';')[0];
    const withEnv = await handleEsaRequest(request('/api/folders', { headers: { cookie } }), {
      RATE_LIMIT_SECRET: 'esa-secret',
    });
    // mid is missing -> 400 proves input validation, not a ticket failure.
    expect(withEnv.status).toBe(400);
    const wrong = await handleEsaRequest(request('/api/folders?mid=1', { headers: { cookie } }));
    expect(wrong.status).toBe(403);
  });

  it('default fetch passes the platform env as the third argument', async () => {
    const res = await esa.fetch(request('/api/ticket'), {}, { RATE_LIMIT_SECRET: 'x' });
    expect(res.status).toBe(200);
  });

  it('uses EdgeKV / BFAV_RISK_KV when configured and falls back to instance memory otherwise', async () => {
    const store = new Map();
    const kv = {
      get: vi.fn(async (key) => store.get(key) ?? null),
      put: vi.fn(async (key, val) => {
        store.set(key, val);
      }),
    };
    const env = { RATE_LIMIT_SECRET: 'esa-kv', BFAV_RISK_KV: kv };
    const fetchImpl = vi.fn(async () => new Response('', { status: 412 }));
    const deps = {
      client: createBiliClient({ fetchImpl, timeoutMs: 0, retries: 0 }),
      rateLimiter: createRateLimiter(),
      anonSessionCache: createAnonSessionCache(),
      now: () => NOW,
    };

    const ticket = await handleEsaRequest(request('/api/ticket'), env, deps);
    const cookie = ticket.headers.get('set-cookie').split(';')[0];

    const blocked = await handleEsaRequest(
      request('/api/media-page?mediaId=1&pn=1', { headers: { cookie, 'x-fav-session': 'YnV2aWQzPVg' } }),
      env,
      deps,
    );
    expect(blocked.status).toBe(503);
    await expect(blocked.json()).resolves.toMatchObject({
      ok: false,
      error: { stage: 'risk-control', message: RISK_MESSAGE },
    });
    expect(kv.put).toHaveBeenCalledTimes(1);

    // Without KV, a fresh isolated riskBreaker stays unaffected.
    const isolated = await handleEsaRequest(request('/api/ticket'), {}, { riskBreaker: createRiskBreaker() });
    expect((await isolated.json()).riskBlocked).toBe(false);
  });
});
