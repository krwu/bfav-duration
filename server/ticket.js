/**
 * Visit ticket: a signed, HttpOnly session cookie that carries the rate-limit
 * state of one visit. Pure Web Standard (`crypto.subtle`, TextEncoder, btoa),
 * no `node:*` imports, so Node.js 24 and Cloudflare `workerd` run it as-is.
 * Time and randomness are injectable for deterministic tests.
 */

export const TICKET_COOKIE_NAME = 'fav_ticket';
/** Zero-config fallback. Set `RATE_LIMIT_SECRET` in production for unforgeable tickets. */
export const DEFAULT_TICKET_SECRET = 'fav-duration/visit-ticket/default-secret/v1';
export const TICKET_TTL_MS = 60 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** @param {Uint8Array} bytes */
function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

/** @param {string} text @returns {Uint8Array|null} */
function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/');
    const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4));
    const binary = atob(padded + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** @param {string} secret @param {'sign'|'verify'} usage */
function importKey(secret, usage) {
  return globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * `RATE_LIMIT_SECRET` from the platform env (Workers / ESA), then the Node
 * process env, then the built-in fallback.
 * @param {Record<string, unknown>|null|undefined} [env]
 * @returns {string}
 */
export function resolveSecret(env) {
  const fromEnv = env && typeof env === 'object' ? env.RATE_LIMIT_SECRET : undefined;
  if (typeof fromEnv === 'string' && fromEnv) return fromEnv;
  const fromProcess = globalThis.process?.env?.RATE_LIMIT_SECRET;
  if (typeof fromProcess === 'string' && fromProcess) return fromProcess;
  return DEFAULT_TICKET_SECRET;
}

/**
 * @param {string|null|undefined} header the raw `Cookie` request header
 * @param {string} name
 * @returns {string|null}
 */
export function parseCookieHeader(header, name) {
  if (typeof header !== 'string' || !header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return value || null;
    }
  }
  return null;
}

/**
 * 16 random bytes as lowercase hex.
 * @param {(n: number) => Uint8Array} [randomBytes]
 */
export function randomId(
  randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
) {
  return Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Fresh ticket payload: no runs, no active run.
 * @param {{now: number, randomBytes?: (n: number) => Uint8Array, ttlMs?: number}} options
 */
export function createTicketPayload({ now, randomBytes, ttlMs = TICKET_TTL_MS }) {
  return {
    id: randomId(randomBytes),
    iat: now,
    exp: now + ttlMs,
    runs: [],
    runId: null,
    runMedia: null,
    runExp: 0,
    folders: [],
  };
}

/**
 * @param {Record<string, unknown>} payload
 * @param {string} secret
 * @returns {Promise<string>} `<base64url(json)>.<base64url(hmac)>`
 */
export async function signTicket(payload, secret) {
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importKey(secret, 'sign');
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * @param {unknown} token
 * @param {string} secret
 * @param {number} now
 * @returns {Promise<{ok: true, payload: any}|{ok: false, reason: 'missing'|'malformed'|'invalid'|'expired'}>}
 */
export async function verifyTicket(token, secret, now) {
  if (typeof token !== 'string' || token.length === 0) return { ok: false, reason: 'missing' };
  if (token.length > 2048) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const signature = fromBase64Url(parts[1]);
  if (!signature || !parts[0]) return { ok: false, reason: 'malformed' };

  const key = await importKey(secret, 'verify');
  const valid = await globalThis.crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(parts[0]),
  );
  if (!valid) return { ok: false, reason: 'invalid' };

  const bytes = fromBase64Url(parts[0]);
  let payload;
  try {
    payload = bytes ? JSON.parse(decoder.decode(bytes)) : null;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string') {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof payload.exp !== 'number' || now >= payload.exp) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, payload };
}

/**
 * Session cookie (no Max-Age): gone when the browser closes.
 * @param {string} token
 * @param {{secure?: boolean}} [options]
 */
export function serializeTicketCookie(token, { secure = false } = {}) {
  return `${TICKET_COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/api${secure ? '; Secure' : ''}`;
}

const IP_HEADERS = [
  'cf-connecting-ip',
  'ali-cdn-real-ip',
  'eo-connecting-ip',
  'true-client-ip',
  'x-real-ip',
];

/**
 * Client IP as reported by the platform edge, or null when unknown.
 * @param {Request} request
 * @returns {string|null}
 */
export function extractClientIp(request) {
  for (const name of IP_HEADERS) {
    const value = request.headers.get(name)?.trim();
    if (value) return value;
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || null;
}
