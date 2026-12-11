import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TICKET_SECRET,
  TICKET_COOKIE_NAME,
  TICKET_TTL_MS,
  createTicketPayload,
  extractClientIp,
  parseCookieHeader,
  randomId,
  resolveSecret,
  serializeTicketCookie,
  signTicket,
  verifyTicket,
} from '../../server/ticket.js';
import { NOW, fixedBytes } from './helpers.js';

const SECRET = 'unit-test-secret';
const payload = () => createTicketPayload({ now: NOW, randomBytes: fixedBytes });
const req = (headers) => new Request('https://example.com/api/ticket', { headers });

describe('createTicketPayload / randomId', () => {
  it('sets ticket lifetime to 60 minutes', () => {
    expect(TICKET_TTL_MS).toBe(60 * 60 * 1000);
  });

  it('is deterministic with injected entropy and time', () => {
    expect(randomId(fixedBytes)).toBe('0102030405060708090a0b0c0d0e0f10');
    expect(payload()).toEqual({
      id: '0102030405060708090a0b0c0d0e0f10',
      iat: NOW,
      exp: NOW + TICKET_TTL_MS,
      runs: [],
      runId: null,
      runMedia: null,
      runExp: 0,
      folders: [],
    });
  });

  it('uses real entropy by default (32 hex chars, differs per call)', () => {
    const a = randomId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(randomId()).not.toBe(a);
  });

  it('honours a custom ttl', () => {
    expect(createTicketPayload({ now: NOW, randomBytes: fixedBytes, ttlMs: 1000 }).exp).toBe(NOW + 1000);
  });
});

describe('signTicket / verifyTicket', () => {
  it('round-trips a payload', async () => {
    const token = await signTicket(payload(), SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const result = await verifyTicket(token, SECRET, NOW + 1);
    expect(result).toEqual({ ok: true, payload: payload() });
  });

  it('stays well below the cookie size limit with a full state', async () => {
    const full = {
      ...payload(),
      runs: Array.from({ length: 5 }, (_, i) => NOW + i),
      folders: Array.from({ length: 15 }, (_, i) => NOW + i),
      runId: 'a'.repeat(32),
      runMedia: 900000001,
      runExp: NOW,
    };
    expect((await signTicket(full, SECRET)).length).toBeLessThan(1200);
  });

  it.each([null, undefined, '', 42])('reports %s as missing', async (value) => {
    expect(await verifyTicket(value, SECRET, NOW)).toEqual({ ok: false, reason: 'missing' });
  });

  it.each(['abc', 'a.b.c', '.sig', 'body.', `${'x'.repeat(2049)}`])(
    'reports %s as malformed',
    async (value) => {
      expect(await verifyTicket(value, SECRET, NOW)).toEqual({ ok: false, reason: 'malformed' });
    },
  );

  it('rejects a tampered payload', async () => {
    const [, sig] = (await signTicket(payload(), SECRET)).split('.');
    const forged = btoa(JSON.stringify({ ...payload(), runs: [] })).replace(/=+$/u, '');
    expect(await verifyTicket(`${forged}x.${sig}`, SECRET, NOW)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('rejects a tampered signature and a different secret', async () => {
    const token = await signTicket(payload(), SECRET);
    const [body, sig] = token.split('.');
    const flipped = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
    expect(await verifyTicket(`${body}.${flipped}`, SECRET, NOW)).toMatchObject({ reason: 'invalid' });
    expect(await verifyTicket(token, 'other-secret', NOW)).toMatchObject({ reason: 'invalid' });
  });

  it('expires exactly at exp', async () => {
    const token = await signTicket(payload(), SECRET);
    const exp = NOW + TICKET_TTL_MS;
    expect((await verifyTicket(token, SECRET, exp - 1)).ok).toBe(true);
    expect(await verifyTicket(token, SECRET, exp)).toEqual({ ok: false, reason: 'expired' });
    expect(await verifyTicket(token, SECRET, exp + 1)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects a correctly signed payload that has no id or exp', async () => {
    expect(await verifyTicket(await signTicket({ hello: 1 }, SECRET), SECRET, NOW)).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await verifyTicket(await signTicket({ id: 'x' }, SECRET), SECRET, NOW)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });
});

describe('resolveSecret', () => {
  it('prefers the platform env, then process.env, then the fallback', () => {
    expect(resolveSecret({ RATE_LIMIT_SECRET: 'from-env' })).toBe('from-env');
    expect(resolveSecret({})).toBe(DEFAULT_TICKET_SECRET);
    expect(resolveSecret(null)).toBe(DEFAULT_TICKET_SECRET);
    expect(resolveSecret(undefined)).toBe(DEFAULT_TICKET_SECRET);
    expect(resolveSecret({ RATE_LIMIT_SECRET: '' })).toBe(DEFAULT_TICKET_SECRET);
    expect(resolveSecret({ RATE_LIMIT_SECRET: 123 })).toBe(DEFAULT_TICKET_SECRET);
  });

  it('falls back to process.env.RATE_LIMIT_SECRET', () => {
    process.env.RATE_LIMIT_SECRET = 'from-process';
    try {
      expect(resolveSecret({})).toBe('from-process');
      expect(resolveSecret({ RATE_LIMIT_SECRET: 'wins' })).toBe('wins');
    } finally {
      delete process.env.RATE_LIMIT_SECRET;
    }
  });
});

describe('parseCookieHeader', () => {
  it('extracts the named cookie from several', () => {
    expect(parseCookieHeader(`a=1; ${TICKET_COOKIE_NAME}=tok.en; b=2`, TICKET_COOKIE_NAME)).toBe('tok.en');
  });

  it('keeps `=` inside the value', () => {
    expect(parseCookieHeader('x=a=b=c', 'x')).toBe('a=b=c');
  });

  it.each([null, undefined, '', 'novalue', 'other=1', `${TICKET_COOKIE_NAME}=`, '=x'])(
    'returns null for %s',
    (header) => {
      expect(parseCookieHeader(header, TICKET_COOKIE_NAME)).toBeNull();
    },
  );

  it('does not match a cookie whose name merely contains the target', () => {
    expect(parseCookieHeader(`x${TICKET_COOKIE_NAME}=1`, TICKET_COOKIE_NAME)).toBeNull();
  });
});

describe('serializeTicketCookie', () => {
  it('is an HttpOnly session cookie scoped to /api', () => {
    const cookie = serializeTicketCookie('tok');
    expect(cookie).toBe('fav_ticket=tok; HttpOnly; SameSite=Lax; Path=/api');
    expect(cookie).not.toContain('Max-Age');
    expect(cookie).not.toContain('Expires');
  });

  it('adds Secure over https only', () => {
    expect(serializeTicketCookie('tok', { secure: true })).toMatch(/; Secure$/);
    expect(serializeTicketCookie('tok', { secure: false })).not.toContain('Secure');
  });
});

describe('extractClientIp', () => {
  it('prefers platform headers in priority order', () => {
    expect(extractClientIp(req({ 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '9.9.9.9' }))).toBe('1.1.1.1');
    expect(extractClientIp(req({ 'ali-cdn-real-ip': '2.2.2.2' }))).toBe('2.2.2.2');
    expect(extractClientIp(req({ 'eo-connecting-ip': '3.3.3.3' }))).toBe('3.3.3.3');
    expect(extractClientIp(req({ 'true-client-ip': '4.4.4.4' }))).toBe('4.4.4.4');
    expect(extractClientIp(req({ 'x-real-ip': '5.5.5.5' }))).toBe('5.5.5.5');
  });

  it('takes the first x-forwarded-for hop', () => {
    expect(extractClientIp(req({ 'x-forwarded-for': ' 6.6.6.6 , 7.7.7.7' }))).toBe('6.6.6.6');
  });

  it('returns null when nothing identifies the client', () => {
    expect(extractClientIp(req({}))).toBeNull();
    expect(extractClientIp(req({ 'cf-connecting-ip': '  ' }))).toBeNull();
  });
});
