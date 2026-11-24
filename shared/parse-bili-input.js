/**
 * Parsers for the first-screen inputs shared by the browser SPA and Node.
 * Both accept a strict numeric id or a pasted Bilibili link; no DOM, network,
 * clock or randomness is involved, so they are fully offline-testable.
 */

import { parsePositiveId } from './validate.js';

/**
 * Normalize pasted text into a Bilibili URL. Only http(s) on bilibili.com (or
 * a subdomain) is accepted; everything else returns null.
 *
 * @param {string} value trimmed, non-empty text
 * @returns {URL|null}
 */
function toBiliUrl(value) {
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) return null;
  return url;
}

/**
 * First non-empty path segment when it is a strict positive id.
 *
 * @param {URL} url
 * @returns {number|null}
 */
function pathMid(url) {
  const first = url.pathname.split('/').find(Boolean);
  return first === undefined ? null : parsePositiveId(first);
}

/**
 * Parse a mid input: a strict numeric id, or a personal-space link whose
 * first path segment is the mid (e.g. https://space.bilibili.com/1933424790).
 *
 * @param {string|null|undefined} value
 * @returns {number|null}
 */
export function parseMidInput(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const direct = parsePositiveId(raw);
  if (direct !== null) return direct;
  const url = toBiliUrl(raw);
  return url === null ? null : pathMid(url);
}

/**
 * Parse a favorite-folder input: a strict numeric mediaId, a link carrying a
 * `fid` query param (used directly as mediaId), or a `/ml<id>` medialist link.
 * A favlist link also yields the path mid for pass-through to the summary API.
 *
 * @param {string|null|undefined} value
 * @returns {{mediaId: number, mid: number|null}|null}
 */
export function parseMediaIdInput(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const direct = parsePositiveId(raw);
  if (direct !== null) return { mediaId: direct, mid: null };
  const url = toBiliUrl(raw);
  if (url === null) return null;

  const fid = parsePositiveId(url.searchParams.get('fid'));
  if (fid !== null) return { mediaId: fid, mid: pathMid(url) };

  const match = /\/ml([1-9]\d*)\/?$/i.exec(url.pathname);
  if (match) {
    const mediaId = parsePositiveId(match[1]);
    if (mediaId !== null) return { mediaId, mid: null };
  }
  return null;
}
