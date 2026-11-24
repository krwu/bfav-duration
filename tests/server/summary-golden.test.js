import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBiliClient } from '../../server/bili-client.js';
import { computeSummary } from '../../server/summary-service.js';

/**
 * End-to-end offline golden case: the ONLY thing mocked is the HTTP transport.
 * The real client, real pagination, real orchestration and real pure functions
 * all run against the recorded API samples from docs/.
 */
const readFixture = (name) =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8'));

const mediaSample = readFixture('resource-list-p1.json');
const pagelistSample = readFixture('pagelist.json');
const initSample = readFixture('init-set-cookie.json');

const clone = (value) => JSON.parse(JSON.stringify(value));

function goldenEnvironment(overrides = {}) {
  const calls = [];
  const { body = mediaSample, pagelistBody = pagelistSample } = overrides;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith('https://space.bilibili.com')) {
      return new Response('<html>验证码</html>', {
        status: 200,
        headers: initSample.setCookie.map((line) => ['set-cookie', line]),
      });
    }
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
    fetchImpl,
    now: () => 1700000000000,
    rng: () => 0.5,
    timeoutMs: 0,
    sleep: async () => {},
  });
  return {
    client,
    calls,
    deps: { now: () => 0, sleep: async () => {}, rng: () => 0.5 },
  };
}

const resourceCalls = (calls) => calls.filter((c) => c.url.includes('/x/v3/fav/resource/list'));
const pagelistCalls = (calls) => calls.filter((c) => c.url.includes('/x/player/pagelist'));

describe('golden case — docs 收藏夹「示例UP主」(29 videos, all single-part)', () => {
  it('default (只统计 1P) yields 29 videos / 02:04:07 with zero pagelist calls', async () => {
    const { client, calls, deps } = goldenEnvironment();
    const result = await computeSummary(
      { mediaId: 900000001, allParts: false, mid: 100000001 },
      { ...deps, client },
    );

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
    // The harvested cookie really reaches the API request.
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('buvid3=');
    expect(resourceCalls(calls)[0].init.headers.cookie).toContain('b_nut=1700000000');
  });

  it('allParts=true yields the same total (no multi-part videos) and still no pagelist', async () => {
    const { client, calls, deps } = goldenEnvironment();
    const result = await computeSummary(
      { mediaId: 900000001, allParts: true, mid: 100000001 },
      { ...deps, client },
    );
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

    const { client, calls, deps } = goldenEnvironment({ body, pagelistBody });
    const result = await computeSummary(
      { mediaId: 900000001, allParts: false, mid: 100000001 },
      { ...deps, client },
    );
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
