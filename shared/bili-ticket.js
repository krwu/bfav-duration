/**
 * Pure Web Standard B站 Web Ticket (`bili_ticket`) signing and response parsing.
 * No `node:*` imports so Node.js 24 and Cloudflare `workerd` run it as-is.
 */

export const GEN_WEB_TICKET_URL =
  'https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket';
export const WEB_TICKET_KEY_ID = 'ec02';
export const WEB_TICKET_REFRESH_SECONDS = 30 * 60;

// Constant from Bilibili web JS ("YhxToH[2q" with each char ASCII - 1).
const WEB_TICKET_HMAC_KEY = 'XgwSnGZ1p';

const encoder = new TextEncoder();

/**
 * Compute `HMAC-SHA256(key, "ts" + ts)` lowercase hex string.
 * @param {number} ts integer Unix timestamp in seconds
 * @returns {Promise<string>}
 */
export async function webTicketHexSign(ts) {
  if (typeof ts !== 'number' || !Number.isInteger(ts)) {
    throw new Error('ts 必须是整数');
  }
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(WEB_TICKET_HMAC_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`ts${ts}`),
  );
  return Array.from(new Uint8Array(sig), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Parse and validate a `GenWebTicket` JSON payload.
 * @param {unknown} payload
 * @returns {{ticket: string, createdAt: number, ttl: number, expiresAt: number}}
 */
export function parseWebTicket(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('GenWebTicket 顶层不是对象');
  }
  const obj = /** @type {Record<string, unknown>} */ (payload);
  if (obj.code !== 0) {
    throw new Error(`GenWebTicket code=${String(obj.code)}`);
  }
  const data = obj.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('GenWebTicket data 缺失');
  }
  const d = /** @type {Record<string, unknown>} */ (data);
  if (typeof d.ticket !== 'string' || !d.ticket) {
    throw new Error('GenWebTicket ticket 缺失');
  }
  if (typeof d.created_at !== 'number' || !Number.isInteger(d.created_at)) {
    throw new Error('GenWebTicket created_at 非法');
  }
  if (typeof d.ttl !== 'number' || !Number.isInteger(d.ttl) || d.ttl <= 0) {
    throw new Error('GenWebTicket ttl 非法');
  }
  return {
    ticket: d.ticket,
    createdAt: d.created_at,
    ttl: d.ttl,
    expiresAt: d.created_at + d.ttl,
  };
}
