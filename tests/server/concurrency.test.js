import { describe, it, expect } from 'vitest';
import { mapWithConcurrency } from '../../server/concurrency.js';

const yieldNow = () => new Promise((resolve) => setImmediate(resolve));

describe('mapWithConcurrency', () => {
  it('never exceeds the configured in-flight limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const fn = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await yieldNow();
      inFlight -= 1;
      return 1;
    };
    const results = await mapWithConcurrency(Array.from({ length: 12 }, () => 0), 3, fn);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    expect(results).toHaveLength(12);
    expect(results.every((r) => r.status === 'fulfilled' && r.value === 1)).toBe(true);
    expect(inFlight).toBe(0);
  });

  it('preserves input order regardless of completion order', async () => {
    const fn = async (item) => {
      await yieldNow();
      return item * 2;
    };
    const results = await mapWithConcurrency([1, 2, 3, 4, 5], 2, fn);
    expect(results.map((r) => r.value)).toEqual([2, 4, 6, 8, 10]);
  });

  it('returns rejected results without aborting the batch', async () => {
    const fn = async (item) => {
      if (item === 2) throw new Error('boom');
      return item;
    };
    const results = await mapWithConcurrency([1, 2, 3], 2, fn);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(results[1].reason.message).toBe('boom');
    expect(results[2].value).toBe(3);
  });

  it('handles an empty item list', async () => {
    const fn = async () => {
      throw new Error('should not be called');
    };
    await expect(mapWithConcurrency([], 4, fn)).resolves.toEqual([]);
  });

  it('clamps a non-positive limit to 1', async () => {
    let inFlight = 0;
    let peak = 0;
    const fn = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await yieldNow();
      inFlight -= 1;
      return 1;
    };
    await mapWithConcurrency([1, 2, 3], 0, fn);
    expect(peak).toBe(1);
  });

  it('awaits the injected jitter before each item', async () => {
    const waited = [];
    const sleep = async (ms) => {
      waited.push(ms);
    };
    await mapWithConcurrency([1, 2, 3], 2, async (x) => x, { sleep, jitter: (i) => 10 + i });
    expect(waited.sort((a, b) => a - b)).toEqual([10, 11, 12]);
  });

  it('passes the item and its index to the worker', async () => {
    const seen = [];
    await mapWithConcurrency(['a', 'b'], 2, async (item, index) => {
      seen.push([item, index]);
    });
    expect(seen.sort()).toEqual([
      ['a', 0],
      ['b', 1],
    ]);
  });
});
