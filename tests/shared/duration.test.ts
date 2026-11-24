import { describe, it, expect } from 'vitest';
import { formatHMS, sumSeconds } from '../../shared/duration.js';

describe('formatHMS', () => {
  it.each([
    [0, '00:00:00'],
    [1, '00:00:01'],
    [59, '00:00:59'],
    [60, '00:01:00'],
    [61, '00:01:01'],
    [3599, '00:59:59'],
    [3600, '01:00:00'],
    [3661, '01:01:01'],
    [45296, '12:34:56'],
    [7447, '02:04:07'],
    [90061, '25:01:01'],
    [360000, '100:00:00'],
  ])('formats %i seconds as %s (hours zero-padded to at least 2 digits)', (input, expected) => {
    expect(formatHMS(input)).toBe(expected);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5, '60', null, undefined])(
    'rejects invalid input %s with RangeError',
    (input) => {
      expect(() => formatHMS(input as never)).toThrow(RangeError);
    },
  );
});

describe('sumSeconds', () => {
  it('returns 0 for an empty array', () => {
    expect(sumSeconds([])).toBe(0);
  });

  it('returns 0 for null / undefined', () => {
    expect(sumSeconds(null as never)).toBe(0);
    expect(sumSeconds(undefined as never)).toBe(0);
  });

  it('sums positive integers', () => {
    expect(sumSeconds([289, 231, 218])).toBe(738);
  });

  it('treats 0 as a valid (no-op) value', () => {
    expect(sumSeconds([10, 0, 5])).toBe(15);
  });

  it('ignores non-finite, negative and non-number values', () => {
    expect(sumSeconds([10, -3, Number.NaN, Number.POSITIVE_INFINITY, '7', null, undefined, 5])).toBe(15);
  });
});
