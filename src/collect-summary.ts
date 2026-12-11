import {
  flattenMedias,
  isMultiPart,
  resolveDuration,
  buildSummary,
} from '../shared/summary.js';
import { getMediaPage, getPartDuration, isRiskControlError, type ApiClientOptions } from './api';
import type { Summary } from './reducer';

export const COLLECT_LIMITS: {
  maxPages: number;
  maxMedias: number;
  concurrency: number;
  jitterMinMs: number;
  jitterMaxMs: number;
  pageGapMinMs: number;
  pageGapMaxMs: number;
  longPauseEveryMin: number;
  longPauseEveryMax: number;
  longPauseMinMs: number;
  longPauseMaxMs: number;
} = Object.freeze({
  maxPages: 60,
  maxMedias: 2000,
  concurrency: 1,
  jitterMinMs: 800,
  jitterMaxMs: 1800,
  pageGapMinMs: 800,
  pageGapMaxMs: 2000,
  longPauseEveryMin: 10,
  longPauseEveryMax: 20,
  longPauseMinMs: 2500,
  longPauseMaxMs: 4500,
});

export interface CollectProgress {
  phase: 'pages' | 'parts';
  loaded: number;
  total?: number;
}

export interface CollectSummaryInput {
  mediaId: number;
  allParts?: boolean;
  mid?: number | null;
  session?: string | null;
}

/**
 * Browser-side pagination: each call hits one short API hop with human-like
 * pacing and periodic long pauses. Aborts immediately on risk control.
 */
export async function collectSummary(
  input: CollectSummaryInput,
  deps: {
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    rng?: () => number;
    onProgress?: (progress: CollectProgress) => void;
    config?: Partial<typeof COLLECT_LIMITS>;
    apiOptions?: ApiClientOptions;
  } = {},
): Promise<Summary> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const rng = deps.rng ?? Math.random;
  const onProgress = deps.onProgress ?? (() => {});
  const config = { ...COLLECT_LIMITS, ...(deps.config ?? {}) };
  const apiOptions = deps.apiOptions ?? {};

  const pickRange = (min: number, max: number) => min + rng() * Math.max(0, max - min);
  const pickInt = (min: number, max: number) =>
    Math.min(max, Math.floor(min + rng() * (Math.max(0, max - min) + 1)));

  let requestCount = 0;
  let nextLongPauseAt =
    config.longPauseEveryMin > 0
      ? pickInt(config.longPauseEveryMin, config.longPauseEveryMax)
      : Number.POSITIVE_INFINITY;

  async function paceBeforeNext(minMs: number, maxMs: number): Promise<void> {
    if (requestCount === 0) return;
    let delay = pickRange(minMs, maxMs);
    if (requestCount >= nextLongPauseAt) {
      delay += pickRange(config.longPauseMinMs, config.longPauseMaxMs);
      nextLongPauseAt = requestCount + pickInt(config.longPauseEveryMin, config.longPauseEveryMax);
    }
    if (delay > 0) await sleep(delay);
  }

  const { mediaId, allParts = false, mid = null } = input;
  let session = input.session ?? null;
  const pages: Array<{ info?: { title?: string }; medias?: Array<Record<string, unknown>> }> = [];
  let truncated = false;
  let total = 0;
  let folderTitle = '';

  for (let pn = 1; pn <= config.maxPages; pn += 1) {
    await paceBeforeNext(config.pageGapMinMs, config.pageGapMaxMs);
    const page = await getMediaPage({ mediaId, pn, mid, session }, fetchImpl, apiOptions);
    requestCount += 1;
    session = page.session ?? session;
    pages.push({ info: page.info, medias: page.medias });
    if (!folderTitle) folderTitle = page.info?.title ?? '';
    total += page.medias.length;
    onProgress({ phase: 'pages', loaded: total });
    if (!page.hasMore) break;
    if (total >= config.maxMedias || pn === config.maxPages) {
      truncated = true;
      break;
    }
  }

  const medias = flattenMedias(pages as Parameters<typeof flattenMedias>[0]);
  /** @type {Map<object, number>} */
  const p1ByMedia = new Map<object, number>();
  if (!allParts) {
    const targets = medias.filter((item) => isMultiPart(item) && typeof item.bvid === 'string' && item.bvid);
    if (targets.length > 0) {
      onProgress({ phase: 'parts', loaded: 0, total: targets.length });
      let done = 0;
      for (const item of targets) {
        await paceBeforeNext(config.jitterMinMs, config.jitterMaxMs);
        try {
          const result = await getPartDuration(
            { bvid: String(item.bvid), mid, session },
            fetchImpl,
            apiOptions,
          );
          requestCount += 1;
          session = result.session ?? session;
          p1ByMedia.set(item, result.duration);
        } catch (error) {
          if (isRiskControlError(error)) throw error;
          requestCount += 1;
        }
        done += 1;
        onProgress({ phase: 'parts', loaded: done, total: targets.length });
      }
    }
  }

  const partial = Boolean(truncated);
  const warnings = partial ? [`已统计前 ${medias.length} 条，建议缩小范围`] : [];

  return buildSummary(
    medias,
    medias.map((item) => resolveDuration(item, { allParts, p1Duration: p1ByMedia.get(item) ?? null })),
    { folderTitle, mediaId, partial, warnings },
  ) as Summary;
}
