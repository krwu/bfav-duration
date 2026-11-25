import {
  TICKET_COOKIE_NAME,
  createTicketPayload,
  resolveSecret,
  signTicket,
} from '../../server/ticket.js';
import { createRateLimiter } from '../../server/rate-limit.js';

/** Fixed clock and entropy so every offline test is deterministic. */
export const NOW = 1_700_000_000_000;
export const fixedBytes = (n) => Uint8Array.from({ length: n }, (_, i) => i + 1);

/** Ticket fields of an active statistic run for `mediaId`. */
export const activeRun = (mediaId = 1, now = NOW) => ({
  runId: 'run-1',
  runMedia: mediaId,
  runExp: now + 600_000,
});

/** A signed ticket plus matching handler deps backed by a fresh limiter. */
export async function authed({ deps = {}, payload = {}, headers = {} } = {}) {
  const base = { ...createTicketPayload({ now: NOW, randomBytes: fixedBytes }), ...payload };
  const token = await signTicket(base, resolveSecret());
  return {
    payload: base,
    token,
    headers: { cookie: `${TICKET_COOKIE_NAME}=${token}`, ...headers },
    deps: { now: () => NOW, rateLimiter: createRateLimiter(), randomBytes: fixedBytes, ...deps },
  };
}

/** Call a handler with a valid ticket cookie. */
export async function call(handler, path, options = {}) {
  const a = await authed(options);
  return handler(new Request(`https://example.com${path}`, { headers: a.headers }), a.deps);
}

/** `name=value` of the ticket cookie a response sets, or null. */
export function cookieFrom(res) {
  const header = res.headers.get('set-cookie');
  return header ? header.split(';')[0] : null;
}
