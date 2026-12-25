import { buildSummary, isMultiPart, partCount, resolveDuration } from '../shared/summary.js';
import { sumSeconds } from '../shared/duration.js';
import type { Summary } from './reducer';

/** One favorite-folder video as returned by `/api/media-page` (`medias[]`). */
export interface Media {
  id?: number;
  bvid?: string;
  title?: string;
  cover?: string;
  /** number of parts (real field name) */
  page?: number;
  /** doc-prose alias of `page` */
  pages?: number;
  /** total seconds; for multi-part videos it is the sum of all parts */
  duration?: number;
  [key: string]: unknown;
}

/** One part of a multi-part video, as returned by `/api/part-duration`. */
export interface PartInfo {
  index: number;
  title: string;
  /** null when upstream gave no usable duration — such a part cannot be selected */
  duration: number | null;
}

/** A multi-part video together with its (possibly failed) part list. */
export interface PartGroup {
  /** stable identity used for selection keys: the bvid, or `id:<aid>` */
  key: string;
  bvid: string;
  title: string;
  /** part count announced by the folder list */
  partCount: number;
  parts: PartInfo[];
  /** non-null when the part list could not be fetched */
  error: string | null;
}

export interface PartFetchResult {
  parts?: PartInfo[];
  error?: string | null;
}

/** Selection state: `partKey(groupKey, partIndex)` -> checked. */
export type PartSelection = Record<string, boolean>;

export interface Resolution {
  seconds: number;
  source: 'list' | 'pagelist' | 'skipped';
  reason: string | null;
}

export interface PartTotals {
  selected: number;
  selectable: number;
  seconds: number;
}

/** Stable identity of a media item for grouping / selection keys. */
export function mediaKey(media: Media | null | undefined): string {
  const bvid = typeof media?.bvid === 'string' ? media.bvid.trim() : '';
  if (bvid) return bvid;
  const id: unknown = media?.id;
  return id === undefined || id === null || id === '' ? '' : `id:${String(id)}`;
}

export function partKey(groupKey: string, index: number): string {
  return `${groupKey}#${index}`;
}

/** Every multi-part video of the folder, in list order. */
export function multiPartMedias(medias: Media[] | null | undefined): Media[] {
  if (!Array.isArray(medias)) return [];
  return medias.filter((media) => isMultiPart(media));
}

function mediaTitle(media: Media): string {
  const title = typeof media.title === 'string' ? media.title.trim() : '';
  if (title) return title;
  const bvid = typeof media.bvid === 'string' ? media.bvid.trim() : '';
  return bvid || '(无标题)';
}

/**
 * Build one group per multi-part video. `results` is keyed by `mediaKey` and
 * carries either the fetched part list or the failure message.
 */
export function createPartGroups(
  medias: Media[] | null | undefined,
  results: Record<string, PartFetchResult> = {},
): PartGroup[] {
  return multiPartMedias(medias).map((media) => {
    const key = mediaKey(media);
    const bvid = typeof media.bvid === 'string' ? media.bvid.trim() : '';
    const base = { key, bvid, title: mediaTitle(media), partCount: partCount(media) };

    if (!bvid) return { ...base, parts: [], error: '缺少 bvid，无法获取分P信息' };
    const result = results[key];
    if (!result) return { ...base, parts: [], error: '未获取到分P信息' };
    if (result.error) return { ...base, parts: [], error: result.error };
    const parts = Array.isArray(result.parts) ? result.parts : [];
    if (parts.length === 0) return { ...base, parts: [], error: '分P接口未返回任何分P' };
    return { ...base, parts, error: null };
  });
}

/** Parts that can be ticked — a part without a usable duration never can. */
export function selectableParts(group: PartGroup): PartInfo[] {
  return group.error ? [] : group.parts.filter((part) => part.duration !== null);
}

export function isPartSelected(selection: PartSelection, groupKey: string, part: PartInfo): boolean {
  return part.duration !== null && selection[partKey(groupKey, part.index)] === true;
}

/** Default selection: every selectable part is ticked. */
export function defaultSelection(groups: PartGroup[]): PartSelection {
  const selection: PartSelection = {};
  for (const group of groups) {
    for (const part of group.parts) {
      selection[partKey(group.key, part.index)] = part.duration !== null && !group.error;
    }
  }
  return selection;
}

export function setPartSelection(selection: PartSelection, key: string, checked: boolean): PartSelection {
  return { ...selection, [key]: checked };
}

export function setGroupSelection(
  selection: PartSelection,
  group: PartGroup,
  checked: boolean,
): PartSelection {
  const next = { ...selection };
  for (const part of selectableParts(group)) {
    next[partKey(group.key, part.index)] = checked;
  }
  return next;
}

export function setAllSelection(
  selection: PartSelection,
  groups: PartGroup[],
  checked: boolean,
): PartSelection {
  let next = { ...selection };
  for (const group of groups) {
    next = setGroupSelection(next, group, checked);
  }
  return next;
}

export function groupTotals(group: PartGroup, selection: PartSelection): PartTotals {
  const selectable = selectableParts(group);
  const chosen = selectable.filter((part) => isPartSelected(selection, group.key, part));
  return {
    selected: chosen.length,
    selectable: selectable.length,
    seconds: sumSeconds(chosen.map((part) => part.duration as number)),
  };
}

export function selectionTotals(groups: PartGroup[], selection: PartSelection): PartTotals {
  return groups.reduce<PartTotals>(
    (acc, group) => {
      const totals = groupTotals(group, selection);
      return {
        selected: acc.selected + totals.selected,
        selectable: acc.selectable + totals.selectable,
        seconds: acc.seconds + totals.seconds,
      };
    },
    { selected: 0, selectable: 0, seconds: 0 },
  );
}

export interface SummarizeSelectionInput {
  medias: Media[];
  groups?: PartGroup[];
  selection?: PartSelection;
  folderTitle?: string;
  mediaId?: number | string | null;
  partial?: boolean;
  warnings?: string[];
}

/**
 * The final statistic, computed locally from the user's part selection.
 * Single-part videos always use the folder-list duration; a multi-part video
 * counts the sum of its selected parts.
 */
export function summarizeSelection(input: SummarizeSelectionInput): Summary {
  const {
    medias,
    groups = [],
    selection = {},
    folderTitle = '',
    mediaId = null,
    partial = false,
  } = input;
  const list = Array.isArray(medias) ? medias : [];
  const groupByKey = new Map(groups.map((group) => [group.key, group]));
  const chosenByKey = new Map<string, PartInfo[]>();

  const resolutions: Resolution[] = list.map((media) => {
    if (!isMultiPart(media)) return resolveDuration(media) as Resolution;

    const key = mediaKey(media);
    const group = groupByKey.get(key);
    if (!group || group.error || group.parts.length === 0) {
      return { seconds: 0, source: 'skipped', reason: 'pagelist-unavailable' };
    }
    const chosen = group.parts.filter((part) => isPartSelected(selection, key, part));
    if (chosen.length === 0) {
      return { seconds: 0, source: 'skipped', reason: 'no-part-selected' };
    }
    chosenByKey.set(key, chosen);
    return {
      seconds: sumSeconds(chosen.map((part) => part.duration as number)),
      source: 'pagelist',
      reason: null,
    };
  });

  const warnings = Array.isArray(input.warnings) ? [...input.warnings] : [];
  if (partial && warnings.length === 0) {
    warnings.push(`已统计前 ${list.length} 条，建议缩小范围`);
  }

  const summary = buildSummary(list, resolutions, {
    folderTitle,
    mediaId: mediaId ?? undefined,
    partial,
    warnings,
  }) as Summary;

  summary.items = summary.items.map((item, index) => {
    const key = mediaKey(list[index]);
    const chosen = key ? chosenByKey.get(key) : undefined;
    if (!chosen) return item;
    return {
      ...item,
      selectedPartCount: chosen.length,
      parts: chosen.map((part) => ({
        index: part.index,
        title: part.title,
        seconds: part.duration as number,
      })),
    };
  });

  return summary;
}
