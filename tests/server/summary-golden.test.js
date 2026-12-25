import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBiliClient } from '../../server/bili-client.js';
import { handleMediaPage, handlePartDuration, handleTicket } from '../../server/handlers.js';
import { createRateLimiter } from '../../server/rate-limit.js';
import { resolveSecret, verifyTicket } from '../../server/ticket.js';
import { NOW, fixedBytes } from './helpers.js';
import { collectMediaList, collectPartGroups } from '../../src/collect';
import {
  defaultSelection,
  multiPartMedias,
  setPartSelection,
  summarizeSelection,
} from '../../src/part-selection';

/**
 * End-to-end offline golden case on the production pipeline:
 * browser orchestration (collectMediaList -> collectPartGroups -> summarizeSelection)
 * -> /api/media-page + /api/part-duration handlers -> real Bilibili client.
 * The ONLY thing mocked is the HTTP transport to Bilibili; the samples come
 * from tests/fixtures/.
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

const deps = { fetchImpl: undefined, sleep: async () => {}, rng: () => 0.5 };

/** Fetch the list, then the part lists when the folder holds multi-part videos. */
const load = async (apiFetch, input) => {
  const list = await collectMediaList(input, { ...deps, fetchImpl: apiFetch });
  const hasMulti = multiPartMedias(list.medias).length > 0;
  const parts = hasMulti
    ? await collectPartGroups(
        { medias: list.medias, mid: input.mid ?? null, session: list.session },
        { ...deps, fetchImpl: apiFetch },
      )
    : { groups: [], session: list.session };
  return { list, groups: parts.groups };
};

const summarize = ({ list, groups }, input, selection = defaultSelection(groups)) =>
  summarizeSelection({
    medias: list.medias,
    groups,
    selection,
    folderTitle: list.folderTitle,
    mediaId: input.mediaId,
    partial: list.truncated,
  });

const run = async (apiFetch, input) => summarize(await load(apiFetch, input), input);

const resourceCalls = (calls) => calls.filter((c) => c.url.includes('/x/v3/fav/resource/list'));
const pagelistCalls = (calls) => calls.filter((c) => c.url.includes('/x/player/pagelist'));

describe('golden case — docs 收藏夹「示例UP主」(29 videos, all single-part)', () => {
  it('counts every video from the list with zero pagelist calls and no part selection', async () => {
    const { calls, apiFetch } = goldenEnvironment();
    const loaded = await load(apiFetch, { mediaId: 900000001, mid: 100000001 });
    const result = summarize(loaded, { mediaId: 900000001 });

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
    // No multi-part video -> no part selection is offered.
    expect(loaded.groups).toEqual([]);

    expect(resourceCalls(calls)).toHaveLength(1);
    expect(new URL(resourceCalls(calls)[0].url).searchParams.get('pn')).toBe('1');
    expect(pagelistCalls(calls)).toHaveLength(0);
    // The locally minted anonymous fingerprint really reaches the API request.
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('buvid3=');
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('b_nut=1700000000');
  });
});

describe('golden case — a folder with multi-part videos', () => {
  const multiPartBody = () => {
    const body = clone(mediaSample);
    body.data.medias[0].page = 3;
    body.data.medias[0].duration = 900;
    return body;
  };

  it('offers a part selection and counts every ticked part by default', async () => {
    const { calls, apiFetch } = goldenEnvironment({ body: multiPartBody() });
    const loaded = await load(apiFetch, { mediaId: 900000001, mid: 100000001 });
    const result = summarize(loaded, { mediaId: 900000001 });

    expect(loaded.groups).toHaveLength(1);
    expect(loaded.groups[0]).toMatchObject({ bvid: 'BV1TG411W7yx', partCount: 3, error: null });
    expect(loaded.groups[0].parts.map((part) => part.duration)).toEqual([289, 120, 60]);

    // 7447 - 289 (list duration of the first video) + 289 + 120 + 60 (its parts)
    expect(result.totalSeconds).toBe(7627);
    expect(result.durationText).toBe('02:07:07');
    expect(result.videoCount).toBe(29);
    expect(result.skippedCount).toBe(0);
    expect(result.items[0]).toMatchObject({
      source: 'pagelist',
      seconds: 469,
      partCount: 3,
      selectedPartCount: 3,
    });
    expect(pagelistCalls(calls)).toHaveLength(1);
    expect(new URL(pagelistCalls(calls)[0].url).searchParams.get('bvid')).toBe('BV1TG411W7yx');
  });

  it('counts only the parts the user ticked', async () => {
    const { apiFetch } = goldenEnvironment({ body: multiPartBody() });
    const loaded = await load(apiFetch, { mediaId: 900000001, mid: 100000001 });
    const selection = setPartSelection(
      setPartSelection(defaultSelection(loaded.groups), 'BV1TG411W7yx#2', false),
      'BV1TG411W7yx#3',
      false,
    );
    const result = summarize(loaded, { mediaId: 900000001 }, selection);

    // 7447 - 289 + 289 (P1 only)
    expect(result.totalSeconds).toBe(7447);
    expect(result.durationText).toBe('02:04:07');
    expect(result.items[0]).toMatchObject({ seconds: 289, selectedPartCount: 1 });
    expect(result.items[0].parts).toEqual([{ index: 1, title: 'P1 正片', seconds: 289 }]);
  });

  it('skips the video when the user unticks every part', async () => {
    const { apiFetch } = goldenEnvironment({ body: multiPartBody() });
    const loaded = await load(apiFetch, { mediaId: 900000001, mid: 100000001 });
    const result = summarize(loaded, { mediaId: 900000001 }, {
      'BV1TG411W7yx#1': false,
      'BV1TG411W7yx#2': false,
      'BV1TG411W7yx#3': false,
    });

    expect(result.videoCount).toBe(29);
    expect(result.skippedCount).toBe(1);
    expect(result.totalSeconds).toBe(7158);
    expect(result.items[0]).toMatchObject({ skipped: true, reason: 'no-part-selected' });
  });
});

describe('golden case — rate limiting on the production pipeline', () => {
  it('a whole statistic (pages + part lookups) uses exactly one run', async () => {
    const body = clone(mediaSample);
    body.data.medias[0].page = 3;
    body.data.medias[1].page = 2;
    const { apiFetch, jar } = goldenEnvironment({ body });
    await run(apiFetch, { mediaId: 900000001, mid: 100000001 });

    const token = jar.cookie.split('=').slice(1).join('=');
    const { payload } = await verifyTicket(token, resolveSecret(), NOW);
    expect(payload.runs).toEqual([NOW]);
    expect(payload.runMedia).toBe(900000001);
  });

  it('the 6th statistic within 10 minutes is refused with a friendly message', async () => {
    const { calls, apiFetch } = goldenEnvironment();
    for (let i = 0; i < 5; i += 1) {
      const result = await run(apiFetch, { mediaId: 900000001 + i });
      expect(result.videoCount).toBe(29);
    }
    const before = resourceCalls(calls).length;
    await expect(run(apiFetch, { mediaId: 900000099 })).rejects.toThrow('统计过于频繁');
    expect(resourceCalls(calls)).toHaveLength(before);
  });
});
