/**
 * Bounded-concurrency map. Returns settled results in input order; a rejected
 * item never aborts the batch (used for best-effort pagelist lookups).
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @param {{sleep?: (ms: number) => Promise<void>, jitter?: (index: number) => number}} [deps]
 * @returns {Promise<Array<{status:'fulfilled', value:R}|{status:'rejected', reason:unknown}>>}
 */
export async function mapWithConcurrency(items, limit, fn, deps = {}) {
  const {
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    jitter = () => 0,
  } = deps;

  if (!Array.isArray(items) || items.length === 0) return [];
  const size = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      const wait = Number(jitter(index));
      if (Number.isFinite(wait) && wait > 0) await sleep(wait);
      try {
        results[index] = { status: 'fulfilled', value: await fn(items[index], index) };
      } catch (error) {
        results[index] = { status: 'rejected', reason: error };
      }
    }
  }

  await Promise.all(Array.from({ length: size }, () => worker()));
  return results;
}
