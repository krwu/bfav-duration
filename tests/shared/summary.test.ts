import { describe, it, expect } from 'vitest';
import {
  partCount,
  isMultiPart,
  resolveDuration,
  flattenMedias,
  buildSummary,
} from '../../shared/summary.js';

type Resolution = {
  seconds: number;
  source: 'list' | 'pagelist' | 'skipped';
  reason: string | null;
};
const ok = (seconds: number): Resolution => ({ seconds, source: 'list', reason: null });
const skip = (reason: string): Resolution => ({ seconds: 0, source: 'skipped', reason });

const single = (over: Record<string, unknown> = {}) => ({
  id: 428104176,
  bvid: 'BV1TG411W7yx',
  title: '《光亮》',
  cover: 'http://i1.hdslb.com/bfs/archive/x.jpg',
  page: 1,
  duration: 289,
  ...over,
});

describe('partCount / isMultiPart', () => {
  it('reads the real `page` field from the API sample', () => {
    expect(partCount(single())).toBe(1);
    expect(partCount(single({ page: 5 }))).toBe(5);
  });

  it('falls back to `pages` (doc prose) when `page` is absent', () => {
    const media = { ...single(), pages: 3 };
    delete (media as Record<string, unknown>).page;
    expect(partCount(media)).toBe(3);
  });

  it('defaults to 1 for missing / invalid / <1 values', () => {
    expect(partCount({})).toBe(1);
    expect(partCount({ page: 0 })).toBe(1);
    expect(partCount({ page: -2 })).toBe(1);
    expect(partCount({ page: 'abc' })).toBe(1);
    expect(partCount({ page: '3' })).toBe(3);
    expect(partCount({ page: 2.7 })).toBe(2);
    expect(partCount(null)).toBe(1);
  });

  it('isMultiPart is true only above 1 part', () => {
    expect(isMultiPart(single())).toBe(false);
    expect(isMultiPart(single({ page: 2 }))).toBe(true);
  });
});

describe('resolveDuration', () => {
  it('single-part video uses the list duration', () => {
    expect(resolveDuration(single(), { allParts: false, p1Duration: null })).toEqual({
      seconds: 289,
      source: 'list',
      reason: null,
    });
  });

  it('multi-part + allParts=false requires a pagelist P1 duration', () => {
    const media = single({ page: 3, duration: 900 });
    expect(resolveDuration(media, { allParts: false, p1Duration: 120 })).toEqual({
      seconds: 120,
      source: 'pagelist',
      reason: null,
    });
    expect(resolveDuration(media, { allParts: false, p1Duration: null })).toEqual({
      seconds: 0,
      source: 'skipped',
      reason: 'pagelist-unavailable',
    });
  });

  it('multi-part + allParts=true uses the summed list duration, ignoring P1', () => {
    const media = single({ page: 3, duration: 900 });
    expect(resolveDuration(media, { allParts: true, p1Duration: 120 })).toEqual({
      seconds: 900,
      source: 'list',
      reason: null,
    });
  });

  it('skips missing / zero / negative / non-numeric list durations', () => {
    for (const duration of [undefined, 0, -5, Number.NaN, '289', null]) {
      const media = single({ duration });
      expect(resolveDuration(media, { allParts: false, p1Duration: null }).source).toBe('skipped');
    }
  });

  it('skips invalid pagelist durations', () => {
    const media = single({ page: 2 });
    for (const p1 of [0, -1, Number.NaN, '120', null]) {
      expect(
        resolveDuration(media, { allParts: false, p1Duration: p1 as number | null }).source,
      ).toBe('skipped');
    }
  });

  it('floors fractional seconds', () => {
    expect(resolveDuration(single({ duration: 289.9 }), { allParts: false }).seconds).toBe(289);
    expect(
      resolveDuration(single({ page: 2 }), { allParts: false, p1Duration: 120.8 }).seconds,
    ).toBe(120);
  });

  it('handles a null media object', () => {
    expect(resolveDuration(null, { allParts: false }).source).toBe('skipped');
  });
});

describe('flattenMedias', () => {
  it('concatenates pages in order', () => {
    const pages = [
      { medias: [single({ id: 1 }), single({ id: 2 })] },
      { medias: [single({ id: 3 })] },
    ];
    expect(flattenMedias(pages).map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it('deduplicates by aid across pages', () => {
    const pages = [
      { medias: [single({ id: 1 }), single({ id: 2 })] },
      { medias: [single({ id: 2 }), single({ id: 3 })] },
    ];
    expect(flattenMedias(pages).map((m) => m.id)).toEqual([1, 2, 3]);
  });

  it('falls back to bvid when aid is missing', () => {
    const a = { bvid: 'BV-a', title: 'a' };
    const b = { bvid: 'BV-b', title: 'b' };
    expect(flattenMedias([{ medias: [a, b, a] }]).map((m) => m.bvid)).toEqual(['BV-a', 'BV-b']);
  });

  it('tolerates null pages / empty medias', () => {
    expect(flattenMedias(null)).toEqual([]);
    expect(flattenMedias([null, {}, { medias: [] }])).toEqual([]);
  });
});

describe('buildSummary', () => {
  const medias = [single({ id: 1, duration: 289 }), single({ id: 2, duration: 231 })];
  const resolutions: Resolution[] = [ok(289), ok(231)];

  it('aggregates count, seconds and formatted duration', () => {
    const s = buildSummary(medias, resolutions, { folderTitle: '示例UP主', mediaId: 900000001 });
    expect(s.videoCount).toBe(2);
    expect(s.countedCount).toBe(2);
    expect(s.skippedCount).toBe(0);
    expect(s.totalSeconds).toBe(520);
    expect(s.durationText).toBe('00:08:40');
    expect(s.folderTitle).toBe('示例UP主');
    expect(s.mediaId).toBe(900000001);
  });

  it('produces one item per media with source tags', () => {
    const s = buildSummary(medias, resolutions, {});
    expect(s.items).toHaveLength(2);
    expect(s.items[0]).toMatchObject({
      id: 1,
      bvid: 'BV1TG411W7yx',
      partCount: 1,
      seconds: 289,
      durationText: '00:04:49',
      source: 'list',
      skipped: false,
    });
  });

  it('marks skipped items but still counts them in videoCount', () => {
    const s = buildSummary(
      [single({ id: 1 }), single({ id: 2 })],
      [ok(289), skip('pagelist-unavailable')],
      {},
    );
    expect(s.videoCount).toBe(2);
    expect(s.countedCount).toBe(1);
    expect(s.skippedCount).toBe(1);
    expect(s.totalSeconds).toBe(289);
    expect(s.skipped[0].reason).toBe('pagelist-unavailable');
    expect(s.items[1]).toMatchObject({ skipped: true, seconds: 0, source: 'skipped' });
  });

  it('returns an all-zero summary for an empty folder', () => {
    const s = buildSummary([], [], {});
    expect(s.videoCount).toBe(0);
    expect(s.countedCount).toBe(0);
    expect(s.totalSeconds).toBe(0);
    expect(s.durationText).toBe('00:00:00');
    expect(s.items).toEqual([]);
  });

  it('handles all items skipped', () => {
    const s = buildSummary(
      [single({ id: 1 })],
      [skip('missing-duration')],
      {},
    );
    expect(s.countedCount).toBe(0);
    expect(s.totalSeconds).toBe(0);
    expect(s.skippedCount).toBe(1);
  });

  it('passes through partial / warnings from the orchestrator', () => {
    const s = buildSummary(medias, resolutions, {
      partial: true,
      warnings: ['已统计前 2 条，建议缩小范围'],
    });
    expect(s.partial).toBe(true);
    expect(s.warnings).toEqual(['已统计前 2 条，建议缩小范围']);
  });

  it('adds a default warning when partial but no warning supplied', () => {
    const s = buildSummary(medias, resolutions, { partial: true });
    expect(s.partial).toBe(true);
    expect(s.warnings).toHaveLength(1);
  });

  it('treates a missing resolution as skipped (defensive)', () => {
    const s = buildSummary([single({ id: 1 })], [], {});
    expect(s.items[0].skipped).toBe(true);
    expect(s.skippedCount).toBe(1);
  });
});
