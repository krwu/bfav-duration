import { describe, it, expect } from 'vitest';
import { encodeSession, decodeSession, SESSION_MAX_CHARS } from '../../shared/session.js';

const COOKIE = 'buvid3=X; b_nut=1; buvid4=Y; _uuid=Z; buvid_fp=W; b_lsid=L; bili_ticket=T; bili_ticket_expires=999';

describe('encodeSession / decodeSession', () => {
  it('round-trips an anonymous cookie including bili_ticket and b_lsid', () => {
    const token = encodeSession(COOKIE);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).not.toContain('+');
    expect(token).not.toContain('/');
    expect(decodeSession(token)).toBe(COOKIE);
  });

  it('rejects empty, non-string, and oversized cookies', () => {
    expect(encodeSession('')).toBeNull();
    expect(encodeSession('   ')).toBeNull();
    expect(encodeSession(null)).toBeNull();
    expect(encodeSession(undefined)).toBeNull();
    expect(encodeSession('x'.repeat(SESSION_MAX_CHARS + 1))).toBeNull();
  });

  it('rejects cookies that carry account-identity keys', () => {
    expect(encodeSession(`${COOKIE}; SESSDATA=secret`)).toBeNull();
    expect(encodeSession('bili_jct=abc')).toBeNull();
    expect(encodeSession('DedeUserID=1')).toBeNull();
    expect(encodeSession('sid=abc')).toBeNull();
  });

  it('rejects missing, illegal, oversized, and identity-bearing tokens', () => {
    expect(decodeSession(null)).toBeNull();
    expect(decodeSession('')).toBeNull();
    expect(decodeSession('%%%')).toBeNull();
    expect(decodeSession('a'.repeat(SESSION_MAX_CHARS + 1))).toBeNull();
    const identity = encodeSession(COOKIE);
    // Tamper by decoding is covered; encode already blocks identity, so forge a token.
    const forged = btoa('SESSDATA=stolen').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
    expect(decodeSession(forged)).toBeNull();
    expect(identity).toBeTruthy();
  });
});
