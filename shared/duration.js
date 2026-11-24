/**
 * Duration helpers. Pure ESM with no Node/browser APIs so the same code can be
 * imported by Vitest, the Vite client and the Node.js Cloud Functions.
 *
 * @typedef {number} Seconds - a non-negative integer number of seconds
 */

/**
 * Format seconds as `小时:分:秒`: every component is zero-padded to at least
 * two digits, and hours may exceed 24 (e.g. 25:01:01).
 *
 * @param {Seconds} totalSeconds
 * @returns {string} e.g. 7447 -> "02:04:07"
 * @throws {RangeError} when the input is not a non-negative finite integer
 */
export function formatHMS(totalSeconds) {
  if (
    typeof totalSeconds !== 'number' ||
    !Number.isFinite(totalSeconds) ||
    !Number.isInteger(totalSeconds) ||
    totalSeconds < 0
  ) {
    throw new RangeError(`invalid duration: ${String(totalSeconds)}`);
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Sum a list of durations, ignoring anything that is not a finite,
 * non-negative number. Returns 0 for a missing/empty list.
 *
 * @param {unknown[] | null | undefined} values
 * @returns {number}
 */
export function sumSeconds(values) {
  if (!Array.isArray(values)) return 0;
  let total = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      total += value;
    }
  }
  return total;
}
