import { describe, it, expect } from 'vitest';
import { computeSummary, SERVICE_LIMITS } from '../../server/summary-service.js';
import { BiliApiError } from '../../server/bili-client.js';

const media = (over = {}) => ({
  id: 1,
  bvid: 'BV1',
  title: '视频',
  cover: 'http://x/c.jpg',
  page: 1,
  duration: 100,
  ugc: { first_cid: 1 },
  ...over,
});

const page = (medias, over = {}) => ({
  info: { id: 900000001, fid: 90000001, mid: 100000001, title: '示例UP主', mediaCount: medias.length },
  medias,
  hasMore: false,
  ...over,
});

function makeClient(overrides = {}) {
  const calls = { bootstrap: [], pages: [], pagelist: [] };
  const base = {
    calls,
    bootstrap: async (mid) => {
      calls.bootstrap.push(mid);
      return 'COOKIE';
    },
    fetchAllMediaPages: async (mediaId, cookie, opts) => {
      calls.pages.push({ mediaId, cookie, opts });
      return { pages: [page([])], truncated: false };
    },
    fetchFirstPartDuration: async () => 120,
  };
  const client = { ...base, ...overrides, calls };
  // Always record pagelist calls, even when a test overrides the implementation.
  const impl = client.fetchFirstPartDuration;
  client.fetchFirstPartDuration = async (bvid) => {
    calls.pagelist.push(bvid);
    return impl(bvid);
  };
  return client;
}

const deps = (client, over = {}) => ({
  client,
  now: () => 0,
  sleep: async () => {},
  rng: () => 0.5,
  ...over,
});

const input = { mediaId: 900000001, allParts: false, mid: 100000001 };

describe('computeSummary — orchestration', () => {
  it('sums a single page of single-part videos without any pagelist request', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ id: 1, duration: 100 }), media({ id: 2, bvid: 'BV2', duration: 200 })])],
        truncated: false,
      }),
    });
    const result = await computeSummary(input, deps(client));
    expect(result.videoCount).toBe(2);
    expect(result.countedCount).toBe(2);
    expect(result.skippedCount).toBe(0);
    expect(result.totalSeconds).toBe(300);
    expect(result.durationText).toBe('00:05:00');
    expect(result.folderTitle).toBe('示例UP主');
    expect(result.mediaId).toBe(900000001);
    expect(client.calls.bootstrap).toEqual([100000001]);
    expect(client.calls.pagelist).toEqual([]);
  });

  it('allParts=false resolves P1 only for multi-part videos', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ id: 1, duration: 100 }), media({ id: 2, bvid: 'BV2', page: 3, duration: 900 })])],
        truncated: false,
      }),
    });
    const result = await computeSummary(input, deps(client));
    expect(client.calls.pagelist).toEqual(['BV2']);
    expect(result.totalSeconds).toBe(220); // 100 + P1(120)
    expect(result.durationText).toBe('00:03:40');
    expect(result.items[1]).toMatchObject({ source: 'pagelist', seconds: 120, partCount: 3 });
  });

  it('allParts=true uses the summed list duration and never calls pagelist', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ id: 1, duration: 100 }), media({ id: 2, bvid: 'BV2', page: 3, duration: 900 })])],
        truncated: false,
      }),
    });
    const result = await computeSummary({ ...input, allParts: true }, deps(client));
    expect(client.calls.pagelist).toEqual([]);
    expect(result.totalSeconds).toBe(1000);
    expect(result.durationText).toBe('00:16:40');
    expect(result.items[1].source).toBe('list');
  });

  it('bounds pagelist concurrency by SERVICE_LIMITS.concurrency', async () => {
    const targets = Array.from({ length: 12 }, (_, i) =>
      media({ id: i + 1, bvid: `BV${i}`, page: 2, duration: 900 }),
    );
    let inFlight = 0;
    let peak = 0;
    const sleep = () => new Promise((resolve) => setImmediate(resolve));
    const client = makeClient({
      fetchAllMediaPages: async () => ({ pages: [page(targets)], truncated: false }),
      fetchFirstPartDuration: async (bvid) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await sleep();
        inFlight -= 1;
        return 60;
      },
    });
    const result = await computeSummary(input, deps(client, { sleep }));
    expect(peak).toBeLessThanOrEqual(SERVICE_LIMITS.concurrency);
    expect(client.calls.pagelist).toHaveLength(12);
    expect(result.totalSeconds).toBe(12 * 60);
  });

  it('uses a deterministic jitter derived from the injected rng', async () => {
    const waited = [];
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ bvid: 'BV2', page: 2, duration: 900 })])],
        truncated: false,
      }),
    });
    await computeSummary(input, deps(client, { sleep: async (ms) => waited.push(ms), rng: () => 0.5 }));
    expect(waited).toEqual([80 + 0.5 * (200 - 80)]);
  });

  it('marks a failed pagelist item as skipped, not a hard failure', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [
          page([
            media({ id: 1, duration: 100 }),
            media({ id: 2, bvid: 'BV-OK', page: 2, duration: 900 }),
            media({ id: 3, bvid: 'BV-FAIL', page: 4, duration: 900 }),
          ]),
        ],
        truncated: false,
      }),
      fetchFirstPartDuration: async (bvid) => {
        if (bvid === 'BV-FAIL') throw new BiliApiError('pagelist', -404, '稿件不存在');
        return 120;
      },
    });
    const result = await computeSummary(input, deps(client));
    expect(result.videoCount).toBe(3);
    expect(result.countedCount).toBe(2);
    expect(result.skippedCount).toBe(1);
    expect(result.totalSeconds).toBe(220);
    expect(result.skipped[0]).toMatchObject({ bvid: 'BV-FAIL', reason: 'pagelist-unavailable' });
  });

  it('returns a valid all-skipped summary when every pagelist call fails', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ id: 1, bvid: 'BV-A', page: 2 }), media({ id: 2, bvid: 'BV-B', page: 3 })])],
        truncated: false,
      }),
      fetchFirstPartDuration: async () => {
        throw new BiliApiError('pagelist', 'network', 'down');
      },
    });
    const result = await computeSummary(input, deps(client));
    expect(result.ok).toBe(true);
    expect(result.videoCount).toBe(2);
    expect(result.countedCount).toBe(0);
    expect(result.totalSeconds).toBe(0);
    expect(result.durationText).toBe('00:00:00');
    expect(result.skippedCount).toBe(2);
  });

  it('flattens multiple pages and de-duplicates by aid', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [
          page([media({ id: 1, duration: 100 }), media({ id: 2, bvid: 'BV2', duration: 200 })], { hasMore: true }),
          page([media({ id: 2, bvid: 'BV2', duration: 200 }), media({ id: 3, bvid: 'BV3', duration: 300 })], {
            hasMore: true,
          }),
          page([media({ id: 4, bvid: 'BV4', duration: 400 })]),
        ],
        truncated: false,
      }),
    });
    const result = await computeSummary(input, deps(client));
    expect(result.videoCount).toBe(4);
    expect(result.totalSeconds).toBe(1000);
    expect(result.durationText).toBe('00:16:40');
  });

  it('reports partial results when pagination was truncated', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => ({
        pages: [page([media({ id: 1, duration: 100 })], { hasMore: true })],
        truncated: true,
      }),
    });
    const result = await computeSummary(input, deps(client));
    expect(result.partial).toBe(true);
    expect(result.warnings[0]).toContain('已统计前 1 条');
  });

  it('passes a deadline-aware shouldStop and marks partial when the clock jumps', async () => {
    let clock = 0;
    const client = makeClient({
      fetchAllMediaPages: async (_id, _cookie, opts) => {
        clock = SERVICE_LIMITS.deadlineMs + 1;
        expect(typeof opts.shouldStop).toBe('function');
        expect(opts.shouldStop(2)).toBe(true);
        return { pages: [page([media({ id: 1, duration: 100 })])], truncated: false };
      },
    });
    const result = await computeSummary(input, deps(client, { now: () => clock }));
    expect(result.partial).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });

  it('returns an all-zero summary for an empty folder', async () => {
    const result = await computeSummary(input, deps(makeClient()));
    expect(result.videoCount).toBe(0);
    expect(result.durationText).toBe('00:00:00');
    expect(result.items).toEqual([]);
    expect(result.partial).toBe(false);
  });

  it('propagates a bootstrap-stage upstream error', async () => {
    const client = makeClient({
      bootstrap: async () => {
        throw new BiliApiError('bootstrap', 412, 'HTTP 412');
      },
    });
    await expect(computeSummary(input, deps(client))).rejects.toMatchObject({
      name: 'BiliApiError',
      stage: 'bootstrap',
      code: 412,
    });
  });

  it('propagates a media-stage upstream error', async () => {
    const client = makeClient({
      fetchAllMediaPages: async () => {
        throw new BiliApiError('media', -352, '风控');
      },
    });
    await expect(computeSummary(input, deps(client))).rejects.toMatchObject({
      stage: 'media',
      code: -352,
    });
  });

  it('works without an optional mid (favorite-id-only flow)', async () => {
    const client = makeClient();
    await computeSummary({ mediaId: 900000001, allParts: true }, deps(client));
    expect(client.calls.bootstrap).toEqual([null]);
  });
});
