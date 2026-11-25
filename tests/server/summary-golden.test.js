import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBiliClient } from '../../server/bili-client.js';
import { handleMediaPage, handlePartDuration, handleTicket } from '../../server/handlers.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { resolveSecret, verifyTicket } from '../../server/ticket.js';
import { NOW, fixedBytes } from './helpers.js';
import { collectSummary } from '../../src/collect-summary';

/**
 * End-to-end offline golden case on the production pipeline:
 * collectSummary (browser orchestration) -> /api/media-page + /api/part-duration
 * handlers -> real Bilibili client. The ONLY thing mocked is the HTTP transport
 * to Bilibili; the samples come from tests/fixtures/.
 */
const readFixture = (name) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8'));

const mediaSample = readFixture('resource-list-p1.json');
const pagelistSample = readFixture('pagelist.json');

const clone = (value) => JSON.parse(JSON.stringify(value));

function goldenEnvironment(overrides = {}) {
  const calls = [];
  const { body = mediaSample, pagelistBody = pagelistSample } = overrides;
  const biliFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/x/v3/fav/resource/list')) {
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/x/player/pagelist')) {
      return new Response(JSON.stringify(pagelistBody), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const client = createBiliClient({
    fetchImpl: biliFetch,
    now: () => 1700000000000,
    rng: () => 0.5,
    timeoutMs: 0,
    sleep: async () => {},
  });
  const handlerDeps = {
    client,
    localSessionOnly: true,
    now: () => NOW,
    rng: () => 0.5,
    rateLimiter: createRateLimiter(),
    randomBytes: fixedBytes,
  };
  // A tiny cookie jar: the browser stores Set-Cookie and replays it.
  const jar = { cookie: '' };
  const apiFetch = async (url, init = {}) => {
    const headers = { ...init.headers };
    if (jar.cookie) headers.cookie = jar.cookie;
    const req = new Request(`https://example.com${url}`, { headers });
    const { pathname } = new URL(req.url);
    let res;
    if (pathname === '/api/ticket') res = await handleTicket(req, handlerDeps);
    else if (pathname === '/api/media-page') res = await handleMediaPage(req, handlerDeps);
    else if (pathname === '/api/part-duration') res = await handlePartDuration(req, handlerDeps);
    else throw new Error(`unexpected api call: ${url}`);
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) jar.cookie = setCookie.split(';')[0];
    return res;
  };
  return { calls, apiFetch, jar };
}

const run = (apiFetch, input) =>
  collectSummary(input, { fetchImpl: apiFetch, sleep: async () => {}, rng: () => 0.5 });

const resourceCalls = (calls) => calls.filter((c) => c.url.includes('/x/v3/fav/resource/list'));
const pagelistCalls = (calls) => calls.filter((c) => c.url.includes('/x/player/pagelist'));

describe('golden case — docs 收藏夹「示例UP主」(29 videos, all single-part)', () => {
  it('default (只统计 1P) yields 29 videos / 02:04:07 with zero pagelist calls', async () => {
    const { calls, apiFetch } = goldenEnvironment();
    const result = await run(apiFetch, { mediaId: 900000001, allParts: false, mid: 100000001 });

    expect(result.ok).toBe(true);
    expect(result.folderTitle).toBe('示例UP主');
    expect(result.videoCount).toBe(29);
    expect(result.countedCount).toBe(29);
    expect(result.skippedCount).toBe(0);
    expect(result.totalSeconds).toBe(7447);
    expect(result.durationText).toBe('02:04:07');
    expect(result.items).toHaveLength(29);
    expect(result.partial).toBe(false);
    expect(result.warnings).toEqual([]);

    expect(resourceCalls(calls)).toHaveLength(1);
    expect(new URL(resourceCalls(calls)[0].url).searchParams.get('pn')).toBe('1');
    expect(pagelistCalls(calls)).toHaveLength(0);
    // The locally minted anonymous fingerprint really reaches the API request.
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('buvid3=');
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('b_nut=1700000000');
  });

  it('allParts=true yields the same total (no multi-part videos) and still no pagelist', async () => {
    const { calls, apiFetch } = goldenEnvironment();
    const result = await run(apiFetch, { mediaId: 900000001, allParts: true, mid: 100000001 });
    expect(result.videoCount).toBe(29);
    expect(result.durationText).toBe('02:04:07');
    expect(pagelistCalls(calls)).toHaveLength(0);
  });

  it('a multi-part video is resolved through pagelist end-to-end', async () => {
    const body = clone(mediaSample);
    body.data.medias[0].page = 3;
    body.data.medias[0].duration = 900;
    const pagelistBody = clone(pagelistSample);
    pagelistBody.data[0].duration = 100;

    const { calls, apiFetch } = goldenEnvironment({ body, pagelistBody });
    const result = await run(apiFetch, { mediaId: 900000001, allParts: false, mid: 100000001 });
    // 7447 - 289 (original) + 100 (P1) = 7258 -> 02:00:58
    expect(result.totalSeconds).toBe(7258);
    expect(result.durationText).toBe('02:00:58');
    expect(result.videoCount).toBe(29);
    expect(result.skippedCount).toBe(0);
    expect(result.items[0]).toMatchObject({ source: 'pagelist', seconds: 100, partCount: 3 });
    expect(pagelistCalls(calls)).toHaveLength(1);
    expect(new URL(pagelistCalls(calls)[0].url).searchParams.get('bvid')).toBe('BV1TG411W7yx');
  });
});

describe('golden case — rate limiting on the production pipeline', () => {
  it('a whole statistic (pages + part lookups) uses exactly one run', async () => {
    const body = clone(mediaSample);
    body.data.medias[0].page = 3;
    body.data.medias[1].page = 2;
    const { apiFetch, jar } = goldenEnvironment({ body });
    await run(apiFetch, { mediaId: 900000001, allParts: false, mid: 100000001 });

    const token = jar.cookie.split('=').slice(1).join('=');
    const { payload } = await verifyTicket(token, resolveSecret(), NOW);
    expect(payload.runs).toEqual([NOW]);
    expect(payload.runMedia).toBe(900000001);
  });

  it('the 6th statistic within 10 minutes is refused with a friendly message', async () => {
    const { calls, apiFetch } = goldenEnvironment();
    for (let i = 0; i < 5; i += 1) {
      const result = await run(apiFetch, { mediaId: 900000001 + i, allParts: true });
      expect(result.videoCount).toBe(29);
    }
    const before = resourceCalls(calls).length;
    await expect(run(apiFetch, { mediaId: 900000099, allParts: true })).rejects.toThrow('统计过于频繁');
    expect(resourceCalls(calls)).toHaveLength(before);
  });
});
