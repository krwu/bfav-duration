import { flattenMedias } from '../shared/summary.js';
import { getMediaPage, getPartList, isRiskControlError, type ApiClientOptions } from './api';
import {
  createPartGroups,
  mediaKey,
  multiPartMedias,
  type Media,
  type PartFetchResult,
  type PartGroup,
} from './part-selection';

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

export interface CollectDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  rng?: () => number;
  onProgress?: (progress: CollectProgress) => void;
  config?: Partial<typeof COLLECT_LIMITS>;
  apiOptions?: ApiClientOptions;
}

export interface MediaListInput {
  mediaId: number;
  mid?: number | null;
  session?: string | null;
}

export interface MediaListResult {
  mediaId: number;
  folderTitle: string;
  medias: Media[];
  truncated: boolean;
  session: string | null;
}

export interface PartGroupsInput {
  medias: Media[];
  mid?: number | null;
  session?: string | null;
  /** requests already spent on the folder list — keeps the pacing cadence continuous */
  initialRequests?: number;
}

export interface PartGroupsResult {
  groups: PartGroup[];
  session: string | null;
}

type Config = typeof COLLECT_LIMITS;

/**
 * Human-like pacing: a gap before every request except the very first one, plus
 * a longer pause every few requests. Clock and randomness are injected.
 */
function createPacer(
  config: Config,
  rng: () => number,
  sleep: (ms: number) => Promise<void>,
  initialRequests = 0,
) {
  const pickRange = (min: number, max: number) => min + rng() * Math.max(0, max - min);
  const pickInt = (min: number, max: number) =>
    Math.min(max, Math.floor(min + rng() * (Math.max(0, max - min) + 1)));

  let requestCount = initialRequests;
  let nextLongPauseAt =
    config.longPauseEveryMin > 0
      ? pickInt(config.longPauseEveryMin, config.longPauseEveryMax)
      : Number.POSITIVE_INFINITY;

  return {
    record(): void {
      requestCount += 1;
    },
    async pace(minMs: number, maxMs: number): Promise<void> {
      if (requestCount === 0) return;
      let delay = pickRange(minMs, maxMs);
      if (requestCount >= nextLongPauseAt) {
        delay += pickRange(config.longPauseMinMs, config.longPauseMaxMs);
        nextLongPauseAt = requestCount + pickInt(config.longPauseEveryMin, config.longPauseEveryMax);
      }
      if (delay > 0) await sleep(delay);
    },
  };
}

function resolveDeps(deps: CollectDeps) {
  return {
    fetchImpl: deps.fetchImpl ?? fetch,
    sleep: deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))),
    rng: deps.rng ?? Math.random,
    onProgress: deps.onProgress ?? (() => {}),
    config: { ...COLLECT_LIMITS, ...(deps.config ?? {}) } as Config,
    apiOptions: deps.apiOptions ?? {},
  };
}

/**
 * Phase 1 — read every page of the folder list in the browser, one short API
 * hop at a time. Aborts immediately on risk control.
 */
export async function collectMediaList(
  input: MediaListInput,
  deps: CollectDeps = {},
): Promise<MediaListResult> {
  const { fetchImpl, sleep, rng, onProgress, config, apiOptions } = resolveDeps(deps);
  const pacer = createPacer(config, rng, sleep, 0);

  const { mediaId, mid = null } = input;
  let session = input.session ?? null;
  const pages: Array<{ info?: { title?: string }; medias?: Array<Record<string, unknown>> }> = [];
  let truncated = false;
  let total = 0;
  let folderTitle = '';

  for (let pn = 1; pn <= config.maxPages; pn += 1) {
    await pacer.pace(config.pageGapMinMs, config.pageGapMaxMs);
    const page = await getMediaPage({ mediaId, pn, mid, session }, fetchImpl, apiOptions);
    pacer.record();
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

  return {
    mediaId,
    folderTitle,
    medias: flattenMedias(pages as Parameters<typeof flattenMedias>[0]) as Media[],
    truncated,
    session,
  };
}

/**
 * Phase 2 — fetch the part list of every multi-part video, serially and with
 * jitter. A failure only marks that video as unavailable; risk control aborts
 * the whole run.
 */
export async function collectPartGroups(
  input: PartGroupsInput,
  deps: CollectDeps = {},
): Promise<PartGroupsResult> {
  const { fetchImpl, sleep, rng, onProgress, config, apiOptions } = resolveDeps(deps);
  const pacer = createPacer(config, rng, sleep, input.initialRequests ?? 1);

  const { medias, mid = null } = input;
  let session = input.session ?? null;
  const targets = multiPartMedias(medias).filter((media) => {
    const bvid = typeof media.bvid === 'string' ? media.bvid.trim() : '';
    return bvid !== '';
  });
  const results: Record<string, PartFetchResult> = {};

  if (targets.length > 0) {
    onProgress({ phase: 'parts', loaded: 0, total: targets.length });
  }

  let done = 0;
  for (const media of targets) {
    const key = mediaKey(media);
    const bvid = String(media.bvid).trim();
    await pacer.pace(config.jitterMinMs, config.jitterMaxMs);
    try {
      const result = await getPartList({ bvid, mid, session }, fetchImpl, apiOptions);
      pacer.record();
      session = result.session ?? session;
      results[key] = { parts: result.parts, error: null };
    } catch (error) {
      if (isRiskControlError(error)) throw error;
      pacer.record();
      results[key] = {
        parts: [],
        error: error instanceof Error ? error.message : '获取分P失败',
      };
    }
    done += 1;
    onProgress({ phase: 'parts', loaded: done, total: targets.length });
  }

  return { groups: createPartGroups(medias, results), session };
}
