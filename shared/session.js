import { IDENTITY_COOKIE_KEYS } from './fingerprint.js';

export const SESSION_HEADER = 'x-fav-session';
export const SESSION_MAX_CHARS = 4096;

const IDENTITY = new Set(IDENTITY_COOKIE_KEYS);

/**
 * Encode an anonymous Cookie header into a URL-safe session token.
 * Returns null for empty, oversized, or identity-bearing cookies.
 *
 * @param {unknown} cookie
 * @returns {string|null}
 */
export function encodeSession(cookie) {
  if (typeof cookie !== 'string') return null;
  const trimmed = cookie.trim();
  if (!trimmed || trimmed.length > SESSION_MAX_CHARS) return null;
  if (containsIdentity(trimmed)) return null;
  const bytes = new TextEncoder().encode(trimmed);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

/**
 * Decode a session token back into a Cookie header.
 * Returns null for missing, malformed, oversized, or identity-bearing values.
 *
 * @param {unknown} token
 * @returns {string|null}
 */
export function decodeSession(token) {
  if (typeof token !== 'string' || token.length === 0) return null;
  if (token.length > SESSION_MAX_CHARS) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const padded = token.replace(/-/g, '+').replace(/_/g, '/');
    const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
    const binary = atob(padded + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const cookie = new TextDecoder().decode(bytes).trim();
    if (!cookie || cookie.length > SESSION_MAX_CHARS) return null;
    if (containsIdentity(cookie)) return null;
    return cookie;
  } catch {
    return null;
  }
}

/** @param {string} cookie */
function containsIdentity(cookie) {
  for (const part of cookie.split(';')) {
    const key = part.split('=')[0]?.trim().toLowerCase();
    if (key && IDENTITY.has(key)) return true;
  }
  return false;
}
