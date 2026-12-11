import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  GEN_WEB_TICKET_URL,
  WEB_TICKET_KEY_ID,
  WEB_TICKET_REFRESH_SECONDS,
  webTicketHexSign,
  parseWebTicket,
} from '../../shared/bili-ticket.js';

const ticketFixture = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/gen-web-ticket.json'), 'utf8'),
) as Record<string, unknown>;

describe('bili-ticket constants', () => {
  it('exposes the expected endpoint, key id and refresh window', () => {
    expect(GEN_WEB_TICKET_URL).toBe(
      'https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket',
    );
    expect(WEB_TICKET_KEY_ID).toBe('ec02');
    expect(WEB_TICKET_REFRESH_SECONDS).toBe(1800);
  });
});

describe('webTicketHexSign', () => {
  it('computes HMAC-SHA256("XgwSnGZ1p", "ts" + ts) lowercase hex', async () => {
    const ts = 1700000000;
    const expected = createHmac('sha256', 'XgwSnGZ1p').update(`ts${ts}`).digest('hex');
    await expect(webTicketHexSign(ts)).resolves.toBe(expected);
    await expect(webTicketHexSign(0)).resolves.toBe(
      createHmac('sha256', 'XgwSnGZ1p').update('ts0').digest('hex'),
    );
  });

  it.each([1.5, NaN, Infinity, '1700000000', null, undefined, true])(
    'rejects non-integer ts: %s',
    async (bad) => {
      await expect(webTicketHexSign(bad as unknown as number)).rejects.toThrow('ts 必须是整数');
    },
  );
});

describe('parseWebTicket', () => {
  it('parses the GenWebTicket contract fixture', () => {
    expect(parseWebTicket(ticketFixture)).toEqual({
      ticket: 'eyJhbGciOiJIUzI1NiJ9.fake.ticket',
      createdAt: 1700000000,
      ttl: 259200,
      expiresAt: 1700259200,
    });
  });

  it('rejects non-object top-level or non-zero code', () => {
    expect(() => parseWebTicket(null)).toThrow('顶层不是对象');
    expect(() => parseWebTicket([])).toThrow('顶层不是对象');
    expect(() => parseWebTicket({ code: -352, data: {} })).toThrow('code=-352');
  });

  it('rejects missing or invalid data fields', () => {
    expect(() => parseWebTicket({ code: 0, data: null })).toThrow('data 缺失');
    expect(() => parseWebTicket({ code: 0, data: { ticket: '', created_at: 1, ttl: 1 } })).toThrow(
      'ticket 缺失',
    );
    expect(() =>
      parseWebTicket({ code: 0, data: { ticket: 't', created_at: 1.2, ttl: 1 } }),
    ).toThrow('created_at 非法');
    expect(() =>
      parseWebTicket({ code: 0, data: { ticket: 't', created_at: true, ttl: 1 } }),
    ).toThrow('created_at 非法');
    expect(() =>
      parseWebTicket({ code: 0, data: { ticket: 't', created_at: 1, ttl: 0 } }),
    ).toThrow('ttl 非法');
    expect(() =>
      parseWebTicket({ code: 0, data: { ticket: 't', created_at: 1, ttl: -5 } }),
    ).toThrow('ttl 非法');
  });
});
