/**
 * Shared input validation for both the Cloud Functions and the browser SPA.
 * Pure ESM with no runtime-specific APIs.
 */

/**
 * Strict positive integer parser. Rejects leading zeros, whitespace, floats,
 * exponents and values beyond Number.MAX_SAFE_INTEGER.
 *
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
export function parsePositiveId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** @param {string|null|undefined} value */
export function parseAllParts(value) {
  if (value == null) return false;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

/**
 * B 站 BV 号：`BV` + 10 位不含 0/I/O/l 的 Base58 字符。
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function parseBvid(value) {
  if (typeof value !== 'string') return null;
  return /^BV[1-9A-HJ-NP-Za-km-z]{8,12}$/.test(value) ? value : null;
}
