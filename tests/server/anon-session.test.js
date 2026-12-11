import { describe, it, expect } from 'vitest';
import { createAnonSessionCache } from '../../server/anon-session.js';
import { WEB_TICKET_REFRESH_SECONDS } from '../../shared/bili-ticket.js';

describe('createAnonSessionCache', () => {
  it('returns null when empty and caches cookie with bili_ticket_expires', () => {
    const cache = createAnonSessionCache();
    expect(cache.get(1700000000_000)).toBeNull();

    const expiresAt = 1700000000 + WEB_TICKET_REFRESH_SECONDS + 100;
    const cookie = `buvid3=X; bili_ticket=T; bili_ticket_expires=${expiresAt}`;
    cache.set(cookie, 1700000000_000);

    expect(cache.get(1700000000_000)).toEqual({
      cookie,
      needsTicketRefresh: false,
    });
  });

  it('flags needsTicketRefresh when bili_ticket_expires is within the refresh window', () => {
    const cache = createAnonSessionCache();
    const expiresAt = 1700000000 + WEB_TICKET_REFRESH_SECONDS;
    const cookie = `buvid3=X; bili_ticket=T; bili_ticket_expires=${expiresAt}`;
    cache.set(cookie, 1700000000_000);

    expect(cache.get(1700000000_000)).toEqual({
      cookie,
      needsTicketRefresh: true,
    });
  });

  it('clears cached cookie on risk control', () => {
    const cache = createAnonSessionCache();
    cache.set('buvid3=X; bili_ticket=T; bili_ticket_expires=1700259200', 1700000000_000);
    expect(cache.get(1700000000_000)).not.toBeNull();
    cache.clear();
    expect(cache.get(1700000000_000)).toBeNull();
  });
});
