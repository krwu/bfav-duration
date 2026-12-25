import { describe, it, expect } from 'vitest';
import {
  createPartGroups,
  defaultSelection,
  groupTotals,
  isPartSelected,
  mediaKey,
  multiPartMedias,
  partKey,
  selectableParts,
  selectionTotals,
  setAllSelection,
  setGroupSelection,
  setPartSelection,
  summarizeSelection,
  type Media,
  type PartFetchResult,
  type PartGroup,
} from '../../src/part-selection';

const single = (over: Partial<Media> = {}): Media => ({
  id: 1,
  bvid: 'BV1TG411W7yx',
  title: '单P',
  page: 1,
  duration: 100,
  ...over,
});

const multi = (over: Partial<Media> = {}): Media => ({
  id: 2,
  bvid: 'BV1pBxjeGEPb',
  title: '多P',
  page: 3,
  duration: 400,
  ...over,
});

const parts = [
  { index: 1, title: 'P1 正片', duration: 200 },
  { index: 2, title: 'P2 花絮', duration: 120 },
  { index: 3, title: 'P3 彩蛋', duration: null },
];

const results: Record<string, PartFetchResult> = {
  'BV1pBxjeGEPb': { parts, error: null },
};

describe('mediaKey / partKey', () => {
  it('prefers the bvid and falls back to the aid', () => {
    expect(mediaKey({ bvid: 'BV1', id: 7 })).toBe('BV1');
    expect(mediaKey({ id: 7 })).toBe('id:7');
    expect(mediaKey({ bvid: '   ', id: 7 })).toBe('id:7');
    expect(mediaKey({})).toBe('');
    expect(mediaKey(null)).toBe('');
    expect(mediaKey(undefined)).toBe('');
  });

  it('namespaces part keys by group', () => {
    expect(partKey('BV1', 2)).toBe('BV1#2');
  });
});

describe('multiPartMedias', () => {
  it('keeps only videos with more than one part, in list order', () => {
    const medias = [single(), multi(), single({ id: 3, bvid: 'BVx', page: 2 })];
    expect(multiPartMedias(medias).map((media) => media.bvid)).toEqual(['BV1pBxjeGEPb', 'BVx']);
  });

  it('tolerates the `pages` alias and non-array input', () => {
    expect(multiPartMedias([{ bvid: 'BVy', pages: 4 } as Media])).toHaveLength(1);
    expect(multiPartMedias(null)).toEqual([]);
    expect(multiPartMedias(undefined)).toEqual([]);
  });
});

describe('createPartGroups', () => {
  it('builds one group per multi-part video with its fetched parts', () => {
    const groups = createPartGroups([single(), multi()], results);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      key: 'BV1pBxjeGEPb',
      bvid: 'BV1pBxjeGEPb',
      title: '多P',
      partCount: 3,
      error: null,
    });
    expect(groups[0].parts).toEqual(parts);
  });

  it('marks a video whose part list failed', () => {
    const groups = createPartGroups([multi()], {
      'BV1pBxjeGEPb': { parts: [], error: '获取分P失败' },
    });
    expect(groups[0]).toMatchObject({ error: '获取分P失败', parts: [] });
    expect(selectableParts(groups[0])).toEqual([]);
  });

  it('marks a video that was never fetched, returned no parts, or has no bvid', () => {
    expect(createPartGroups([multi()], {})[0].error).toBe('未获取到分P信息');
    expect(createPartGroups([multi()], { 'BV1pBxjeGEPb': { parts: [] } })[0].error).toBe(
      '分P接口未返回任何分P',
    );
    const noBvid = createPartGroups([{ id: 9, page: 2, title: '无 bvid' }], {});
    expect(noBvid[0]).toMatchObject({ key: 'id:9', bvid: '', error: '缺少 bvid，无法获取分P信息' });
  });

  it('falls back to the bvid when the title is blank', () => {
    const groups = createPartGroups([multi({ title: '   ' })], results);
    expect(groups[0].title).toBe('BV1pBxjeGEPb');
    const untitled = createPartGroups([{ bvid: '', page: 2 }], {});
    expect(untitled[0].title).toBe('(无标题)');
  });
});

describe('selection helpers', () => {
  const groups = createPartGroups([multi()], results);
  const group = groups[0];

  it('ticks every selectable part by default and never a part without a duration', () => {
    expect(defaultSelection(groups)).toEqual({
      'BV1pBxjeGEPb#1': true,
      'BV1pBxjeGEPb#2': true,
      'BV1pBxjeGEPb#3': false,
    });
  });

  it('never ticks anything for a failed group', () => {
    const failed = createPartGroups([multi()], { 'BV1pBxjeGEPb': { error: 'x' } });
    expect(defaultSelection(failed)).toEqual({});
  });

  it('toggles a single part without touching the others', () => {
    const next = setPartSelection(defaultSelection(groups), 'BV1pBxjeGEPb#1', false);
    expect(next['BV1pBxjeGEPb#1']).toBe(false);
    expect(next['BV1pBxjeGEPb#2']).toBe(true);
  });

  it('toggles a whole group, ignoring parts that cannot be selected', () => {
    const off = setGroupSelection(defaultSelection(groups), group, false);
    expect(off).toEqual({
      'BV1pBxjeGEPb#1': false,
      'BV1pBxjeGEPb#2': false,
      'BV1pBxjeGEPb#3': false,
    });
    const on = setGroupSelection(off, group, true);
    expect(on['BV1pBxjeGEPb#3']).toBe(false);
    expect(isPartSelected(on, group.key, parts[0])).toBe(true);
    expect(isPartSelected(on, group.key, parts[2])).toBe(false);
  });

  it('toggles every group at once', () => {
    const two = createPartGroups(
      [multi(), multi({ id: 3, bvid: 'BVsecond' })],
      { ...results, BVsecond: { parts: [{ index: 1, title: 'A', duration: 10 }], error: null } },
    );
    const off = setAllSelection(defaultSelection(two), two, false);
    expect(selectionTotals(two, off)).toEqual({ selected: 0, selectable: 3, seconds: 0 });
    const on = setAllSelection(off, two, true);
    expect(selectionTotals(two, on)).toEqual({ selected: 3, selectable: 3, seconds: 330 });
  });

  it('reports per-group and overall totals', () => {
    const selection = setPartSelection(defaultSelection(groups), 'BV1pBxjeGEPb#2', false);
    expect(groupTotals(group, selection)).toEqual({ selected: 1, selectable: 2, seconds: 200 });
    expect(selectionTotals(groups, selection)).toEqual({ selected: 1, selectable: 2, seconds: 200 });
  });

  it('treats an unknown selection key as unchecked', () => {
    expect(groupTotals(group, {})).toEqual({ selected: 0, selectable: 2, seconds: 0 });
  });
});

describe('summarizeSelection', () => {
  const medias = [single(), multi()];
  const groups = createPartGroups(medias, results);

  it('counts single-part videos from the list and multi-part videos from the ticked parts', () => {
    const summary = summarizeSelection({
      medias,
      groups,
      selection: defaultSelection(groups),
      folderTitle: '示例UP主',
      mediaId: 900000001,
    });
    expect(summary.videoCount).toBe(2);
    expect(summary.countedCount).toBe(2);
    expect(summary.skippedCount).toBe(0);
    // 100 (single) + 200 + 120 (ticked parts)
    expect(summary.totalSeconds).toBe(420);
    expect(summary.durationText).toBe('00:07:00');
    expect(summary.folderTitle).toBe('示例UP主');
    expect(summary.mediaId).toBe(900000001);
    expect(summary.items[0]).toMatchObject({ source: 'list', seconds: 100 });
    expect(summary.items[1]).toMatchObject({
      source: 'pagelist',
      seconds: 320,
      partCount: 3,
      selectedPartCount: 2,
      parts: [
        { index: 1, title: 'P1 正片', seconds: 200 },
        { index: 2, title: 'P2 花絮', seconds: 120 },
      ],
    });
  });

  it('skips a multi-part video when the user unticks every part', () => {
    const summary = summarizeSelection({
      medias,
      groups,
      selection: setGroupSelection(defaultSelection(groups), groups[0], false),
    });
    expect(summary.videoCount).toBe(2);
    expect(summary.countedCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(summary.totalSeconds).toBe(100);
    expect(summary.items[1]).toMatchObject({ skipped: true, source: 'skipped', reason: 'no-part-selected' });
    expect(summary.items[1].parts).toBeUndefined();
    expect(summary.skipped[0]).toMatchObject({ bvid: 'BV1pBxjeGEPb', reason: 'no-part-selected' });
  });

  it('skips a multi-part video whose part list is unavailable', () => {
    const failed: PartGroup[] = createPartGroups(medias, {
      'BV1pBxjeGEPb': { parts: [], error: '获取分P失败' },
    });
    const summary = summarizeSelection({ medias, groups: failed, selection: defaultSelection(failed) });
    expect(summary.items[1]).toMatchObject({ skipped: true, reason: 'pagelist-unavailable' });
    expect(summary.totalSeconds).toBe(100);
  });

  it('skips a multi-part video that has no group at all', () => {
    const summary = summarizeSelection({ medias });
    expect(summary.items[1]).toMatchObject({ skipped: true, reason: 'pagelist-unavailable' });
    expect(summary.totalSeconds).toBe(100);
  });

  it('skips a single-part video without a usable list duration', () => {
    const summary = summarizeSelection({ medias: [single({ duration: 0 })] });
    expect(summary.items[0]).toMatchObject({ skipped: true, reason: 'missing-duration' });
    expect(summary.totalSeconds).toBe(0);
  });

  it('adds a truncation warning when the list was cut short', () => {
    const summary = summarizeSelection({ medias: [single()], partial: true });
    expect(summary.partial).toBe(true);
    expect(summary.warnings).toEqual(['已统计前 1 条，建议缩小范围']);

    const explicit = summarizeSelection({
      medias: [single()],
      partial: true,
      warnings: ['自定义告警'],
    });
    expect(explicit.warnings).toEqual(['自定义告警']);
  });

  it('handles an empty folder and a missing media list', () => {
    expect(summarizeSelection({ medias: [] })).toMatchObject({
      videoCount: 0,
      totalSeconds: 0,
      durationText: '00:00:00',
      items: [],
    });
    expect(summarizeSelection({ medias: null as unknown as Media[] }).videoCount).toBe(0);
  });
});
