import { parseCookieMap } from '../shared/fingerprint.js';
import { WEB_TICKET_REFRESH_SECONDS } from '../shared/bili-ticket.js';

/**
 * Per-instance anonymous session cache.
 * Reuses bootstrapped device fingerprints and `bili_ticket` across requests
 * in a warm instance, refreshes `bili_ticket` before expiry, and clears
 * immediately when upstream risk control triggers.
 */
export function createAnonSessionCache() {
  /** @type {{cookie: string|null, ticketExpiresAt: number, updatedAt: number}} */
  let state = {
    cookie: null,
    ticketExpiresAt: 0,
    updatedAt: 0,
  };

  return {
    /**
     * @param {number} [nowMs]
     * @returns {{cookie: string, needsTicketRefresh: boolean}|null}
     */
    get(nowMs = Date.now()) {
      if (!state.cookie) return null;
      const nowSec = Math.floor(nowMs / 1000);
      const needsTicketRefresh =
        state.ticketExpiresAt > 0 && state.ticketExpiresAt - nowSec <= WEB_TICKET_REFRESH_SECONDS;
      return { cookie: state.cookie, needsTicketRefresh };
    },

    /**
     * @param {string} cookie
     * @param {number} [nowMs]
     */
    set(cookie, nowMs = Date.now()) {
      if (typeof cookie !== 'string' || !cookie.trim()) return;
      const map = parseCookieMap(cookie);
      const rawExp = Number(map.bili_ticket_expires);
      state = {
        cookie,
        ticketExpiresAt: Number.isFinite(rawExp) && rawExp > 0 ? Math.floor(rawExp) : 0,
        updatedAt: nowMs,
      };
    },

    clear() {
      state = { cookie: null, ticketExpiresAt: 0, updatedAt: 0 };
    },
  };
}

export const defaultAnonSessionCache = createAnonSessionCache();
