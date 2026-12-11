import { describe, it, expect, vi } from 'vitest';
import { collectSummary, COLLECT_LIMITS } from '../../src/collect-summary';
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

describe('collectSummary', () => {
  it('walks two pages then aggregates', async () => {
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

    const summary = await collectSummary(
      { mediaId: 900000001, allParts: true, session: 'seed' },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(summary.videoCount).toBe(2);
    expect(summary.totalSeconds).toBe(30);
    expect(summary.folderTitle).toBe('示例UP主');
    expect(summary.partial).toBe(false);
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
    await collectSummary(
      { mediaId: 1, allParts: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep, rng: () => 0, apiOptions: { store: noStore } },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(12);
    // 11 gaps total; with rng()===0, longPauseEveryMin=10 triggers extra 2500ms on the 10th gap (index 9).
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([
      800, 800, 800, 800, 800, 800, 800, 800, 800, 3300, 800,
    ]);
  });

  it('does not call pagelist when allParts is on', async () => {
    const fetchImpl = vi.fn(async (_url?: string) => jsonResponse(pageBody()));
    await collectSummary(
      { mediaId: 1, allParts: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(fetchImpl.mock.calls.some((call) => String(call[0] ?? '').includes('/api/part-duration'))).toBe(
      false,
    );
  });

  it('skips a multi-part video when pagelist fails', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes('/api/part-duration')) {
        return jsonResponse({ ok: false, error: { stage: 'pagelist', code: -404, message: 'x' } }, 502);
      }
      return jsonResponse(pageBody());
    });
    const summary = await collectSummary(
      { mediaId: 1, allParts: false },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(summary.videoCount).toBe(2);
    expect(summary.skippedCount).toBe(1);
    expect(summary.items.find((item) => item.bvid === 'BV1pBxjeGEPb')?.skipped).toBe(true);
    expect(summary.items.find((item) => item.bvid === 'BV1TG411W7yx')?.seconds).toBe(100);
  });

  it('marks partial when maxPages is hit while hasMore is true', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        pageBody({
          hasMore: true,
          medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10, cover: '' }],
        }),
      ),
    );
    const summary = await collectSummary(
      { mediaId: 1, allParts: true },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        rng: () => 0,
        config: { maxPages: 1, maxMedias: 2000 },
      },
    );
    expect(summary.partial).toBe(true);
    expect(summary.warnings[0]).toContain('已统计前');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('aborts the whole run immediately when risk control occurs in pagination or multi-part phase', async () => {
    const pageRiskFetch = vi.fn(async () =>
      jsonResponse({ ok: false, error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE } }, 503),
    );
    let pageErr: unknown;
    try {
      await collectSummary(
        { mediaId: 1 },
        { fetchImpl: pageRiskFetch as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, apiOptions: { store: noStore } },
      );
    } catch (error) {
      pageErr = error;
    }
    expect(isRiskControlError(pageErr)).toBe(true);

    // Multi-part phase with 2 multi-P videos: first hits risk control -> second is NEVER requested.
    const partRiskFetch = vi.fn(async (url: string) => {
      if (String(url).includes('/api/part-duration')) {
        return jsonResponse(
          { ok: false, error: { stage: 'risk-control', code: 'upstream-risk-control', message: RISK_LIMIT_MESSAGE } },
          503,
        );
      }
      return jsonResponse(
        pageBody({
          medias: [
            { id: 1, bvid: 'BV1TG411W7yx', title: '多P1', page: 2, duration: 100, cover: '' },
            { id: 2, bvid: 'BV1pBxjeGEPb', title: '多P2', page: 3, duration: 200, cover: '' },
          ],
        }),
      );
    });
    let partErr: unknown;
    try {
      await collectSummary(
        { mediaId: 1, allParts: false },
        { fetchImpl: partRiskFetch as unknown as typeof fetch, sleep: async () => {}, rng: () => 0, apiOptions: { store: noStore } },
      );
    } catch (error) {
      partErr = error;
    }
    expect(isRiskControlError(partErr)).toBe(true);
    expect(partRiskFetch).toHaveBeenCalledTimes(2);
  });

  it('reuses the session returned by the first page', async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      const parsed = new URL(url, 'https://example.com');
      if (parsed.searchParams.get('pn') === '1') {
        return jsonResponse(pageBody({ hasMore: true, session: 'page-one', medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10 }] }));
      }
      return jsonResponse(pageBody({ pn: 2, hasMore: false, medias: [] }));
    });
    await collectSummary(
      { mediaId: 1, allParts: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect((fetchImpl.mock.calls[1]?.[1] as RequestInit | undefined)?.headers).toMatchObject({
      [SESSION_HEADER]: 'page-one',
    });
  });

  it('aggregates an empty folder', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(pageBody({ medias: [], hasMore: false })));
    const summary = await collectSummary(
      { mediaId: 1, allParts: true },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: async () => {}, rng: () => 0 },
    );
    expect(summary.videoCount).toBe(0);
    expect(summary.totalSeconds).toBe(0);
    expect(summary.partial).toBe(false);
  });

  it('reports page progress', async () => {
    const onProgress = vi.fn();
    const fetchImpl = vi.fn(async () => jsonResponse(pageBody({ medias: [{ id: 1, bvid: 'BV1TG411W7yx', title: 'A', page: 1, duration: 10 }] })));
    await collectSummary(
      { mediaId: 1, allParts: true },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        rng: () => 0,
        onProgress,
      },
    );
    expect(onProgress).toHaveBeenCalledWith({ phase: 'pages', loaded: 1 });
  });
});
