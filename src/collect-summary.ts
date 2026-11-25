import {
  flattenMedias,
  isMultiPart,
  resolveDuration,
  buildSummary,
} from '../shared/summary.js';
import { mapWithConcurrency } from '../server/concurrency.js';
import { getMediaPage, getPartDuration } from './api';
import type { Summary } from './reducer';

export const COLLECT_LIMITS: {
  maxPages: number;
  maxMedias: number;
  concurrency: number;
  jitterMinMs: number;
  jitterMaxMs: number;
  pageGapMinMs: number;
  pageGapMaxMs: number;
} = Object.freeze({
  maxPages: 60,
  maxMedias: 2000,
  concurrency: 3,
  jitterMinMs: 150,
  jitterMaxMs: 300,
  pageGapMinMs: 100,
  pageGapMaxMs: 200,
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
 * Browser-side pagination: each call hits one short API hop.
 * Time / randomness / sleep are injectable so tests stay offline and deterministic.
 */
export async function collectSummary(
  input: CollectSummaryInput,
  deps: {
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    rng?: () => number;
    onProgress?: (progress: CollectProgress) => void;
    config?: Partial<typeof COLLECT_LIMITS>;
  } = {},
): Promise<Summary> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const rng = deps.rng ?? Math.random;
  const onProgress = deps.onProgress ?? (() => {});
  const config = { ...COLLECT_LIMITS, ...(deps.config ?? {}) };

  const { mediaId, allParts = false, mid = null } = input;
  let session = input.session ?? null;
  const pages: Array<{ info?: { title?: string }; medias?: Array<Record<string, unknown>> }> = [];
  let truncated = false;
  let total = 0;
  let folderTitle = '';

  for (let pn = 1; pn <= config.maxPages; pn += 1) {
    if (pn > 1) await sleep(config.pageGapMinMs + rng() * (config.pageGapMaxMs - config.pageGapMinMs));
    const page = await getMediaPage({ mediaId, pn, mid, session }, fetchImpl);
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
      const settled = await mapWithConcurrency(
        targets,
        config.concurrency,
        async (item) => {
          const result = await getPartDuration({ bvid: String(item.bvid), mid, session }, fetchImpl);
          session = result.session ?? session;
          done += 1;
          onProgress({ phase: 'parts', loaded: done, total: targets.length });
          return result.duration;
        },
        {
          sleep,
          jitter: () => config.jitterMinMs + rng() * (config.jitterMaxMs - config.jitterMinMs),
        },
      );
      targets.forEach((item, index) => {
        const result = settled[index];
        if (result?.status === 'fulfilled' && typeof result.value === 'number') {
          p1ByMedia.set(item, result.value);
        }
      });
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
