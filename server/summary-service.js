import { flattenMedias, isMultiPart, resolveDuration, buildSummary } from '../shared/summary.js';
import { DEFAULT_LIMITS } from './bili-client.js';
import { mapWithConcurrency } from './concurrency.js';

export const SERVICE_LIMITS = Object.freeze({
  ps: DEFAULT_LIMITS.ps,
  maxPages: DEFAULT_LIMITS.maxPages,
  maxMedias: DEFAULT_LIMITS.maxMedias,
  /** Cloud Function wall clock is 120s; leave 15s to serialize the response. */
  deadlineMs: 105_000,
  concurrency: 5,
  jitterMinMs: 80,
  jitterMaxMs: 200,
});

/**
 * Full orchestration: bootstrap cookies -> paginate the folder -> resolve P1
 * durations for multi-part videos (best effort) -> aggregate.
 *
 * All time / randomness / sleeping is injected so this is fully offline-testable.
 *
 * @param {{mediaId: number|string, allParts?: boolean, mid?: number|string|null}} input
 * @param {object} deps
 * @param {ReturnType<typeof import('./bili-client.js').createBiliClient>} deps.client
 * @param {() => number} [deps.now]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {() => number} [deps.rng]
 * @param {Partial<typeof SERVICE_LIMITS>} [deps.config]
 */
export async function computeSummary(input, deps) {
  const { client } = deps;
  if (!client) throw new Error('computeSummary requires deps.client');
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const rng = deps.rng ?? Math.random;
  const config = { ...SERVICE_LIMITS, ...(deps.config ?? {}) };

  const { mediaId, allParts = false, mid = null } = input;
  const startedAt = now();
  const deadlineHit = () => now() - startedAt > config.deadlineMs;

  const cookie = await client.bootstrap(mid ?? null);
  const { pages, truncated } = await client.fetchAllMediaPages(mediaId, cookie, {
    mid: mid ?? null,
    maxPages: config.maxPages,
    maxMedias: config.maxMedias,
    shouldStop: () => deadlineHit(),
  });

  const medias = flattenMedias(pages);
  const folderTitle = pages[0]?.info?.title ?? '';

  /** @type {Map<object, number>} P1 duration keyed by the media object */
  const p1ByMedia = new Map();
  if (!allParts) {
    const targets = medias.filter((item) => isMultiPart(item));
    if (targets.length > 0) {
      const settled = await mapWithConcurrency(
        targets,
        config.concurrency,
        (item) => client.fetchFirstPartDuration(item.bvid, cookie),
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

  const partial = Boolean(truncated) || deadlineHit();
  const resolutions = medias.map((item) =>
    resolveDuration(item, { allParts, p1Duration: p1ByMedia.get(item) ?? null }),
  );
  const warnings = partial ? [`已统计前 ${medias.length} 条，建议缩小范围`] : [];

  return buildSummary(medias, resolutions, {
    folderTitle,
    mediaId,
    partial,
    warnings,
  });
}
