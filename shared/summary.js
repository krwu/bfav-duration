import { formatHMS, sumSeconds } from './duration.js';

/**
 * @typedef {object} Media
 * @property {number} [id]         aid
 * @property {string} [bvid]
 * @property {string} [title]
 * @property {string} [cover]
 * @property {number} [page]       number of parts (real field name)
 * @property {number} [pages]      doc-prose alias
 * @property {number} [duration]   total seconds; for multi-part it is the sum of all parts
 */

/**
 * @typedef {object} Resolution
 * @property {number} seconds
 * @property {'list'|'pagelist'|'skipped'} source
 * @property {string|null} reason
 */

/** Number of parts; tolerant of the `page` / `pages` naming discrepancy. */
export function partCount(media) {
  const raw = media?.page ?? media?.pages ?? 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

export function isMultiPart(media) {
  return partCount(media) > 1;
}

/**
 * Decide which duration to count for a single media item.
 *
 * - `allParts=true`  -> the list `duration` (sum of all parts), no extra request
 * - single part      -> the list `duration`
 * - multi part       -> the pagelist P1 duration; skipped when unavailable
 *
 * @param {Media|null} media
 * @param {{allParts?: boolean, p1Duration?: number|null}} [options]
 * @returns {Resolution}
 */
export function resolveDuration(media, options = {}) {
  const { allParts = false, p1Duration = null } = options;

  const listSeconds = normalizeSeconds(media?.duration);
  const p1Seconds = normalizeSeconds(p1Duration);

  if (allParts || !isMultiPart(media)) {
    return listSeconds !== null
      ? { seconds: listSeconds, source: 'list', reason: null }
      : { seconds: 0, source: 'skipped', reason: 'missing-duration' };
  }

  return p1Seconds !== null
    ? { seconds: p1Seconds, source: 'pagelist', reason: null }
    : { seconds: 0, source: 'skipped', reason: 'pagelist-unavailable' };
}

/**
 * @param {unknown} value
 * @returns {number|null} a positive integer, or null
 */
function normalizeSeconds(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

/**
 * Concatenate `medias` from all pages, de-duplicating by aid (fallback bvid).
 * @param {Array<{medias?: Media[]}|null>|null} pages
 * @returns {Media[]}
 */
export function flattenMedias(pages) {
  if (!Array.isArray(pages)) return [];
  const seen = new Set();
  const out = [];
  for (const page of pages) {
    const medias = Array.isArray(page?.medias) ? page.medias : [];
    for (const media of medias) {
      if (!media || typeof media !== 'object') continue;
      const key = media.id ?? media.bvid;
      if (key === undefined || key === null || key === '') {
        out.push(media);
        continue;
      }
      const dedupeKey = String(key);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push(media);
    }
  }
  return out;
}

/**
 * Pure aggregation. `resolutions[i]` corresponds to `medias[i]`.
 *
 * "视频数量" is the number of media items in the folder (skipped items still
 * count); `countedCount` is the number that contributed seconds.
 *
 * @param {Media[]} medias
 * @param {Resolution[]} resolutions
 * @param {{folderTitle?: string, mediaId?: number|string, partial?: boolean, warnings?: string[]}} [opts]
 */
export function buildSummary(medias, resolutions, opts = {}) {
  const items = medias.map((media, index) => {
    const resolution = resolutions[index] ?? {
      seconds: 0,
      source: 'skipped',
      reason: 'missing-resolution',
    };
    const skipped = resolution.source === 'skipped';
    const seconds = skipped ? 0 : resolution.seconds;
    return {
      id: media?.id ?? null,
      bvid: media?.bvid ?? '',
      title: media?.title ?? '',
      cover: media?.cover ?? '',
      partCount: partCount(media),
      seconds,
      durationText: formatHMS(seconds),
      source: resolution.source,
      skipped,
      reason: resolution.reason ?? null,
    };
  });

  const totalSeconds = sumSeconds(items.map((item) => item.seconds));
  const skipped = items
    .filter((item) => item.skipped)
    .map(({ bvid, title, reason }) => ({ bvid, title, reason }));

  const partial = Boolean(opts.partial);
  const warnings = Array.isArray(opts.warnings) ? [...opts.warnings] : [];
  if (partial && warnings.length === 0) {
    warnings.push('统计被时间上限中断，结果可能不完整');
  }

  return {
    ok: true,
    folderTitle: opts.folderTitle ?? '',
    mediaId: opts.mediaId ?? null,
    videoCount: items.length,
    countedCount: items.length - skipped.length,
    skippedCount: skipped.length,
    skipped,
    totalSeconds,
    durationText: formatHMS(totalSeconds),
    items,
    partial,
    warnings,
  };
}
