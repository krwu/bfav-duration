import { describe, it, expect } from 'vitest';
import { DEFAULT_RATE_LIMIT_POLICY, createRateLimiter } from '../../server/rate-limit.js';
import { createTicketPayload } from '../../server/ticket.js';
import { NOW, activeRun, fixedBytes } from './helpers.js';

const MIN = 60_000;
const ticket = (overrides = {}) => ({
  ...createTicketPayload({ now: NOW, randomBytes: fixedBytes }),
  ...overrides,
});

/** Start a run through the limiter and return the updated ticket payload. */
function startRun(limiter, payload, mediaId, now, extra = {}) {
  const decision = limiter.consumeMediaPage({
    payload,
    mediaId,
    pn: 1,
    now,
    nextRunId: `run-${mediaId}-${now}`,
    ...extra,
  });
  return decision;
}

describe('policy defaults', () => {
  it('matches the agreed limits', () => {
    expect(DEFAULT_RATE_LIMIT_POLICY).toMatchObject({
      runWindowMs: 10 * MIN,
      maxRunsPerWindow: 5,
      activeRunTtlMs: 20 * MIN,
      maxPagesPerRun: 60,
      maxPartsPerRun: 500,
      maxFoldersPerBurst: 4,
      maxFoldersPerWindow: 15,
      maxNewTicketsPerIp: 5,
      maxRunsPerIpWindow: 10,
      maxRequestsPerIpBurst: 80,
    });
  });
});

describe('run limit (the core rule: 5 statistics per 10 minutes)', () => {
  it('allows 5 runs, rejects the 6th with an exact Retry-After, then recovers', () => {
    const limiter = createRateLimiter();
    let payload = ticket();
    for (let i = 0; i < 5; i += 1) {
      const decision = startRun(limiter, payload, 100 + i, NOW + i * 30_000);
      expect(decision.allowed).toBe(true);
      expect(decision.changed).toBe(true);
      payload = decision.payload;
    }
    expect(payload.runs).toHaveLength(5);

    const sixthAt = NOW + 2 * MIN;
    const denied = startRun(limiter, payload, 106, sixthAt);
    expect(denied).toMatchObject({ allowed: false, status: 429, code: 'run-limit', stage: 'rate-limit' });
    // The first run leaves the window at NOW + 10min.
    expect(denied.retryAfterSec).toBe((NOW + 10 * MIN - sixthAt) / 1000);
    expect(denied.message).toContain('统计过于频繁');
    expect(denied.message).toContain('10 分钟内最多统计 5 次');

    const afterFirstExpires = startRun(limiter, payload, 107, NOW + 10 * MIN + 1);
    expect(afterFirstExpires.allowed).toBe(true);
  });

  it('counts a big folder once: many pages and part lookups never consume run quota', () => {
    const limiter = createRateLimiter();
    const started = startRun(limiter, ticket(), 900000001, NOW);
    expect(started.payload.runs).toEqual([NOW]);
    for (let pn = 2; pn <= 10; pn += 1) {
      const page = limiter.consumeMediaPage({ payload: started.payload, mediaId: 900000001, pn, now: NOW + pn * 100 });
      expect(page).toMatchObject({ allowed: true, changed: false });
      expect(page.payload.runs).toEqual([NOW]);
    }
    for (let i = 0; i < 100; i += 1) {
      const part = limiter.consumePartDuration({ payload: started.payload, now: NOW + 5000 + i });
      expect(part).toMatchObject({ allowed: true, changed: false });
    }
    expect(limiter.remainingRuns(started.payload, NOW + 6000)).toBe(4);
  });

  it('a cold instance still enforces the limit from the cookie alone', () => {
    const warm = createRateLimiter();
    let payload = ticket();
    for (let i = 0; i < 5; i += 1) payload = startRun(warm, payload, 100 + i, NOW + i).payload;

    const cold = createRateLimiter();
    expect(startRun(cold, payload, 999, NOW + 1000)).toMatchObject({ allowed: false, code: 'run-limit' });
  });

  it('instance memory wins over a stale cookie (cannot rewind the counter)', () => {
    const limiter = createRateLimiter();
    const stale = ticket();
    let payload = stale;
    for (let i = 0; i < 5; i += 1) payload = startRun(limiter, payload, 100 + i, NOW + i).payload;
    // Replaying the original cookie (no runs) on the same instance must not help.
    expect(startRun(limiter, stale, 999, NOW + 1000)).toMatchObject({ allowed: false, code: 'run-limit' });
  });

  it('enforces the per-IP run cap across different tickets', () => {
    const limiter = createRateLimiter({ policy: { maxRunsPerIpWindow: 3, maxRunsPerWindow: 99 } });
    for (let i = 0; i < 3; i += 1) {
      const id = `ticket-${i}`;
      expect(startRun(limiter, ticket({ id }), 100, NOW + i, { clientIp: '8.8.8.8' }).allowed).toBe(true);
    }
    const denied = startRun(limiter, ticket({ id: 'ticket-9' }), 100, NOW + 10, { clientIp: '8.8.8.8' });
    expect(denied).toMatchObject({ allowed: false, status: 429, code: 'ip-run-limit' });
    // A different IP is unaffected, and so is a request without an IP.
    expect(startRun(limiter, ticket({ id: 'ticket-a' }), 100, NOW + 11, { clientIp: '8.8.4.4' }).allowed).toBe(true);
    expect(startRun(limiter, ticket({ id: 'ticket-b' }), 100, NOW + 12).allowed).toBe(true);
  });
});

describe('active run gate', () => {
  it('rejects paging and part lookups without an active run', () => {
    const limiter = createRateLimiter();
    expect(limiter.consumeMediaPage({ payload: ticket(), mediaId: 1, pn: 2, now: NOW })).toMatchObject({
      allowed: false,
      status: 403,
      stage: 'run',
      code: 'missing-run',
    });
    expect(limiter.consumePartDuration({ payload: ticket(), now: NOW })).toMatchObject({
      allowed: false,
      status: 403,
      code: 'missing-run',
    });
  });

  it('rejects paging for another folder than the active run', () => {
    const limiter = createRateLimiter();
    const payload = ticket(activeRun(1));
    expect(limiter.consumeMediaPage({ payload, mediaId: 2, pn: 2, now: NOW })).toMatchObject({
      allowed: false,
      status: 403,
      code: 'missing-run',
    });
  });

  it('rejects an expired active run (boundary: runExp === now)', () => {
    const limiter = createRateLimiter();
    const payload = ticket(activeRun(1));
    expect(limiter.consumePartDuration({ payload, now: payload.runExp - 1 }).allowed).toBe(true);
    expect(limiter.consumePartDuration({ payload, now: payload.runExp })).toMatchObject({
      allowed: false,
      code: 'missing-run',
    });
  });

  it('caps pages and part lookups per run', () => {
    const limiter = createRateLimiter({ policy: { maxPagesPerRun: 3, maxPartsPerRun: 2 } });
    const started = startRun(limiter, ticket(), 7, NOW);
    expect(limiter.consumeMediaPage({ payload: started.payload, mediaId: 7, pn: 2, now: NOW }).allowed).toBe(true);
    expect(limiter.consumeMediaPage({ payload: started.payload, mediaId: 7, pn: 3, now: NOW }).allowed).toBe(true);
    expect(limiter.consumeMediaPage({ payload: started.payload, mediaId: 7, pn: 4, now: NOW })).toMatchObject({
      allowed: false,
      status: 429,
      code: 'run-too-large',
    });
    expect(limiter.consumePartDuration({ payload: started.payload, now: NOW }).allowed).toBe(true);
    expect(limiter.consumePartDuration({ payload: started.payload, now: NOW }).allowed).toBe(true);
    expect(limiter.consumePartDuration({ payload: started.payload, now: NOW })).toMatchObject({
      allowed: false,
      code: 'run-too-large',
    });
  });

  it('starting a new run resets the per-run page and part counters', () => {
    const limiter = createRateLimiter({ policy: { maxPartsPerRun: 1 } });
    let payload = startRun(limiter, ticket(), 7, NOW).payload;
    expect(limiter.consumePartDuration({ payload, now: NOW }).allowed).toBe(true);
    expect(limiter.consumePartDuration({ payload, now: NOW }).allowed).toBe(false);
    payload = startRun(limiter, payload, 8, NOW + 1000).payload;
    expect(limiter.consumePartDuration({ payload, now: NOW + 1000 }).allowed).toBe(true);
  });

  it('a pn beyond maxPagesPerRun is rejected even on a fresh counter', () => {
    const limiter = createRateLimiter({ policy: { maxPagesPerRun: 5 } });
    const payload = ticket(activeRun(1));
    expect(limiter.consumeMediaPage({ payload, mediaId: 1, pn: 6, now: NOW }).code).toBe('run-too-large');
  });
});

describe('folders limit', () => {
  it('allows 4 lookups per 10s and rejects the 5th with Retry-After', () => {
    const limiter = createRateLimiter();
    let payload = ticket();
    for (let i = 0; i < 4; i += 1) {
      const decision = limiter.consumeFolders({ payload, now: NOW + i * 1000 });
      expect(decision).toMatchObject({ allowed: true, changed: true });
      payload = decision.payload;
    }
    const denied = limiter.consumeFolders({ payload, now: NOW + 5000 });
    expect(denied).toMatchObject({ allowed: false, status: 429, code: 'rate-limited', retryAfterSec: 5 });
    expect(limiter.consumeFolders({ payload, now: NOW + 10_001 }).allowed).toBe(true);
  });

  it('caps 15 lookups per 10 minutes', () => {
    const limiter = createRateLimiter();
    let payload = ticket();
    for (let i = 0; i < 15; i += 1) {
      const decision = limiter.consumeFolders({ payload, now: NOW + i * 11_000 });
      expect(decision.allowed).toBe(true);
      payload = decision.payload;
    }
    const at = NOW + 15 * 11_000;
    const denied = limiter.consumeFolders({ payload, now: at });
    expect(denied).toMatchObject({ allowed: false, code: 'rate-limited' });
    expect(denied.retryAfterSec).toBe(Math.ceil((NOW + 10 * MIN - at) / 1000));
  });

  it('does not touch run quota', () => {
    const limiter = createRateLimiter();
    const payload = limiter.consumeFolders({ payload: ticket(), now: NOW }).payload;
    expect(limiter.remainingRuns(payload, NOW)).toBe(5);
    expect(payload.runs).toEqual([]);
  });
});

describe('IP protections', () => {
  it('limits new tickets per IP and recovers after the window', () => {
    const limiter = createRateLimiter();
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.checkAndRecordIssue('9.9.9.9', NOW + i)).toEqual({ allowed: true });
    }
    expect(limiter.checkAndRecordIssue('9.9.9.9', NOW + 10)).toMatchObject({
      allowed: false,
      status: 429,
      code: 'ip-ticket-limit',
    });
    expect(limiter.checkAndRecordIssue('9.9.9.9', NOW + 10 * MIN + 1)).toEqual({ allowed: true });
    expect(limiter.checkAndRecordIssue('1.1.1.1', NOW)).toEqual({ allowed: true });
  });

  it('never blocks when the client IP is unknown', () => {
    const limiter = createRateLimiter();
    for (let i = 0; i < 50; i += 1) expect(limiter.checkAndRecordIssue(null, NOW)).toEqual({ allowed: true });
  });

  it('applies an IP burst cap to every endpoint', () => {
    const limiter = createRateLimiter({ policy: { maxRequestsPerIpBurst: 3 } });
    const payload = ticket(activeRun(1));
    for (let i = 0; i < 3; i += 1) {
      expect(limiter.consumePartDuration({ payload, clientIp: '5.5.5.5', now: NOW + i }).allowed).toBe(true);
    }
    expect(limiter.consumePartDuration({ payload, clientIp: '5.5.5.5', now: NOW + 5 })).toMatchObject({
      allowed: false,
      status: 429,
      code: 'ip-rate-limited',
    });
    expect(limiter.consumeFolders({ payload, clientIp: '5.5.5.5', now: NOW + 6 }).code).toBe('ip-rate-limited');
    expect(limiter.consumePartDuration({ payload, clientIp: '5.5.5.5', now: NOW + 10_001 }).allowed).toBe(true);
  });
});

describe('memory bounds', () => {
  it('evicts the oldest tickets beyond maxEntries but keeps limiting via the cookie', () => {
    const limiter = createRateLimiter({ maxEntries: 2 });
    let first = ticket({ id: 'first' });
    for (let i = 0; i < 5; i += 1) first = startRun(limiter, first, 100 + i, NOW + i).payload;
    startRun(limiter, ticket({ id: 'second' }), 1, NOW);
    startRun(limiter, ticket({ id: 'third' }), 1, NOW);
    // `first` was evicted from memory, yet its cookie still carries 5 runs.
    expect(startRun(limiter, first, 200, NOW + 100)).toMatchObject({ allowed: false, code: 'run-limit' });
  });

  it('bounds the per-IP maps too', () => {
    const limiter = createRateLimiter({ maxEntries: 3 });
    for (let i = 0; i < 20; i += 1) limiter.checkAndRecordIssue(`10.0.0.${i}`, NOW);
    // Oldest IPs were forgotten, so they get a fresh allowance; the call must not throw.
    expect(limiter.checkAndRecordIssue('10.0.0.0', NOW)).toEqual({ allowed: true });
  });
});

describe('remainingRuns', () => {
  it('reports the quota left and recovers as runs age out', () => {
    const limiter = createRateLimiter();
    expect(limiter.remainingRuns(ticket(), NOW)).toBe(5);
    const payload = startRun(limiter, ticket(), 1, NOW).payload;
    expect(limiter.remainingRuns(payload, NOW + 1)).toBe(4);
    expect(limiter.remainingRuns(payload, NOW + 10 * MIN + 1)).toBe(5);
  });
});
