import { describe, it, expect, vi } from 'vitest';
import { collectMediaList, collectPartGroups, COLLECT_LIMITS } from '../../src/collect';
import { isRiskControlError, RISK_LIMIT_MESSAGE } from '../../src/api';
import { SESSION_HEADER } from '../../shared/session.js';
import { DEFAULT_RATE_LIMIT_POLICY } from '../../server/rate-limit.js';
import type { KeyValueStore } from '../../src/storage';

const noStore: KeyValueStore = {
  getItem: () => null,
  setItem: () => {},
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const session = 'dGVzdA';

function pageBody(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    mediaId: 900000001,
    pn: 1,
    info: { id: 900000001, fid: 1, mid: 1, title: '示例UP主', cover: '', mediaCount: 2 },
    medias: [
      { id: 1, bvid: 'BV1TG411W7yx', title: '单P', page: 1, duration: 100, cover: '' },
      { id: 2, bvid: 'BV1pBxjeGEPb', title: '多P', page: 3, duration: 400, cover: '' },
    ],
    hasMore: false,
    session,
    ...overrides,
  };
}

function partBody(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    bvid: 'BV1pBxjeGEPb',
    parts: [
      { index: 1, title: 'P1 正片', duration: 200 },
      { index: 2, title: 'P2 花絮', duration: 120 },
    ],
    session,
    ...overrides,
  };
}

describe('COLLECT_LIMITS', () => {
  it('uses conservative pacing, serial multi-part lookups and periodic long pauses', () => {
    expect(COLLECT_LIMITS.maxPages).toBe(60);
    expect(COLLECT_LIMITS.maxMedias).toBe(2000);
    expect(COLLECT_LIMITS.concurrency).toBe(1);
    expect(COLLECT_LIMITS.jitterMinMs).toBe(800);
    expect(COLLECT_LIMITS.jitterMaxMs).toBe(1800);
    expect(COLLECT_LIMITS.pageGapMinMs).toBe(800);
    expect(COLLECT_LIMITS.pageGapMaxMs).toBe(2000);
    expect(COLLECT_LIMITS.longPauseEveryMin).toBe(10);
    expect(COLLECT_LIMITS.longPauseEveryMax).toBe(20);
    expect(COLLECT_LIMITS.longPauseMinMs).toBe(2500);
    expect(COLLECT_LIMITS.longPauseMaxMs).toBe(4500);
  });

  it('never exceeds the per-run caps enforced by the server', () => {
    expect(COLLECT_LIMITS.maxPages).toBeLessThanOrEqual(DEFAULT_RATE_LIMIT_POLICY.maxPagesPerRun);
  });
});

describe('collectMediaList', () => {
  it('walks every page and flattens the medias', async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      const parsed = new URL(url, 'https://example.com');
      const pn = parsed.searchParams.get('pn');
      if (pn === '1') {
        return jsonResponse(
          pageBody({
            pn: 1,
            hasMore: true,
            medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10, cover: '' }],
          }),
        );
      }
      return jsonResponse(
        pageBody({
          pn: 2,
          hasMore: false,
          medias: [{ id: 2, bvid: 'BV1pBxjeGEPb', title: 'B', page: 1, duration: 20, cover: '' }],
        }),
      );
    });

    const list = await collectMediaList(
      { mediaId: 900000001, session: 'seed' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(list.medias.map((media) => media.bvid)).toEqual(['BV1TG411W7yx', 'BV1pBxjeGEPb']);
    expect(list.folderTitle).toBe('示例UP主');
    expect(list.truncated).toBe(false);
    expect(list.session).toBe(session);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined)?.headers).toMatchObject({
      [SESSION_HEADER]: 'seed',
    });
  });

  it('pauses between pages with long-pause cadence and never sleeps before the first request', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const fetchImpl = vi.fn(async (url: string) => {
      const pn = Number(new URL(url, 'https://example.com').searchParams.get('pn'));
      return jsonResponse(
        pageBody({ pn, hasMore: pn < 12, medias: [{ id: pn, bvid: 'BV1TG411W7yx', page: 1, duration: 5 }] }),
      );
    });
    await collectMediaList(
      { mediaId: 1 },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep, rng: () => 0, apiOptions: { store: noStore } },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(12);
    // 11 gaps total; with rng()===0, longPauseEveryMin=10 triggers extra 2500ms on the 10th gap (index 9).
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([
      800, 800, 800, 800, 800, 800, 800, 800, 800, 3300, 800,
    ]);
  });

  it('reuses the session returned by the first page', async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      const parsed = new URL(url, 'https://example.com');
      if (parsed.searchParams.get('pn') === '1') {
        return jsonResponse(pageBody({ hasMore: true, session: 'page-one', medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10 }] }));
      }
      return jsonResponse(pageBody({ pn: 2, hasMore: false, medias: [] }));
    });
    await collectMediaList(
      { mediaId: 1 },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect((fetchImpl.mock.calls[1]?.[1] as RequestInit | undefined)?.headers).toMatchObject({
      [SESSION_HEADER]: 'page-one',
    });
  });

  it('marks truncated when maxPages is hit while hasMore is true', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        pageBody({
          hasMore: true,
          medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10, cover: '' }],
        }),
      ),
    );
    const list = await collectMediaList(
      { mediaId: 1 },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        rng: () => 0,
        config: { maxPages: 1, maxMedias: 2000 },
      },
    );
    expect(list.truncated).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('reports page progress and handles an empty folder', async () => {
    const onProgress = vi.fn();
    const fetchImpl = vi.fn(async () => jsonResponse(pageBody({ medias: [], hasMore: false })));
    const list = await collectMediaList(
      { mediaId: 1 },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        rng: () => 0,
        onProgress,
      },
    );
    expect(list.medias).toEqual([]);
    expect(list.truncated).toBe(false);
    expect(onProgress).toHaveBeenCalledWith({ phase: 'pages', loaded: 0 });
  });

  it('aborts immediately on risk control', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        { ok: false, error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE } },
        503,
      ),
    );
    let caught: unknown;
    try {
      await collectMediaList(
        { mediaId: 1 },
        { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, apiOptions: { store: noStore } },
      );
    } catch (error) {
      caught = error;
    }
    expect(isRiskControlError(caught)).toBe(true);
  });
});

describe('collectPartGroups', () => {
  const medias = [
    { id: 1, bvid: 'BV1TG411W7yx', title: '单P', page: 1, duration: 100 },
    { id: 2, bvid: 'BV1pBxjeGEPb', title: '多P', page: 3, duration: 400 },
    { id: 3, bvid: 'BV1second', title: '多P2', page: 2, duration: 300 },
    { id: 4, title: '无 bvid', page: 2, duration: 300 },
  ];

  it('fetches the part list of every multi-part video with a bvid, serially', async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const bvid = new URL(url, 'https://example.com').searchParams.get('bvid') ?? '';
      seen.push(bvid);
      return jsonResponse(partBody({ bvid }));
    });
    const result = await collectPartGroups(
      { medias, session: 'seed' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(seen).toEqual(['BV1pBxjeGEPb', 'BV1second']);
    expect(result.groups.map((group) => group.key)).toEqual(['BV1pBxjeGEPb', 'BV1second', 'id:4']);
    expect(result.groups[0]).toMatchObject({ error: null, parts: partBody().parts });
    expect(result.groups[2]).toMatchObject({ error: '缺少 bvid，无法获取分P信息', parts: [] });
    expect(result.session).toBe(session);
  });

  it('paces before the first part request because the list was already read', async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const fetchImpl = vi.fn(async () => jsonResponse(partBody()));
    await collectPartGroups(
      { medias: medias.slice(0, 2) },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep, rng: () => 0 },
    );
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([800]);
  });

  it('reports part progress', async () => {
    const onProgress = vi.fn();
    const fetchImpl = vi.fn(async () => jsonResponse(partBody()));
    await collectPartGroups(
      { medias },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, onProgress },
    );
    expect(onProgress.mock.calls.map((call) => call[0])).toEqual([
      { phase: 'parts', loaded: 0, total: 2 },
      { phase: 'parts', loaded: 1, total: 2 },
      { phase: 'parts', loaded: 2, total: 2 },
    ]);
  });

  it('marks only the failing video as unavailable', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const bvid = new URL(url, 'https://example.com').searchParams.get('bvid');
      if (bvid === 'BV1pBxjeGEPb') {
        return jsonResponse({ ok: false, error: { stage: 'pagelist', code: -404, message: '稿件不存在' } }, 502);
      }
      return jsonResponse(partBody({ bvid }));
    });
    const result = await collectPartGroups(
      { medias },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, apiOptions: { store: noStore } },
    );
    expect(result.groups[0]).toMatchObject({ error: '稿件不存在', parts: [] });
    expect(result.groups[1]).toMatchObject({ error: null });
    expect(result.groups[1].parts).toHaveLength(2);
  });

  it('aborts the whole run on risk control without requesting the next video', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes('/api/part-duration')) {
        return jsonResponse(
          { ok: false, error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE } },
          503,
        );
      }
      return jsonResponse(pageBody());
    });
    let caught: unknown;
    try {
      await collectPartGroups(
        { medias },
        { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, apiOptions: { store: noStore } },
      );
    } catch (error) {
      caught = error;
    }
    expect(isRiskControlError(caught)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns no groups when the folder has no multi-part video', async () => {
    const fetchImpl = vi.fn();
    const result = await collectPartGroups(
      { medias: [{ id: 1, bvid: 'BV1TG411W7yx', page: 1, duration: 10 }] },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(result.groups).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
