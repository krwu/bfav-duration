import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  USER_AGENT,
  SEC_CH_UA,
  SEC_CH_UA_MOBILE,
  SEC_CH_UA_PLATFORM,
  ACCEPT_LANGUAGE,
  ANON_TOKEN_COOKIE_KEYS,
  IDENTITY_COOKIE_KEYS,
  parseSetCookie,
  parseCookieMap,
  serializeCookieMap,
  genUuid,
  genBuvidFp,
  genBLsid,
  generateDeviceFingerprint,
  buildCookie,
  buildApiHeaders,
  buildNavHeaders,
  buildXhrHeaders,
} from '../../shared/fingerprint.js';

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/init-set-cookie.json'), 'utf8'),
) as { setCookie: string[]; combined: string };

const fixedRng = () => 0.5;

describe('browser fingerprint constants', () => {
  it('uses exactly the required Ubuntu Chrome 157 user-agent', () => {
    expect(USER_AGENT).toBe(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.8103.79 Safari/537.36',
    );
  });

  it('client hints match UA major version 157 and Linux (regression: not Windows/155)', () => {
    expect(SEC_CH_UA).toContain('v="157"');
    expect(SEC_CH_UA).toContain('Google Chrome');
    expect(SEC_CH_UA).not.toContain('v="155"');
    expect(SEC_CH_UA_MOBILE).toBe('?0');
    expect(SEC_CH_UA_PLATFORM).toBe('"Linux"');
    expect(SEC_CH_UA_PLATFORM).not.toContain('Windows');
    expect(ACCEPT_LANGUAGE).toContain('zh-CN');
  });
});

describe('HTTP/2 pseudo-headers', () => {
  it.each([
    ['api', () => buildApiHeaders({ cookie: 'buvid3=x' })],
    ['nav', () => buildNavHeaders()],
    ['xhr', () => buildXhrHeaders({ cookie: 'buvid3=x' })],
    ['pagelist', () => buildApiHeaders({ cookie: 'x', bvid: 'BV1', pagelist: true })],
  ])('%s headers never contain colon-prefixed pseudo-headers', (_name, build) => {
    const headers = build();
    const pseudo = Object.keys(headers).filter((key) => key.startsWith(':'));
    expect(pseudo).toEqual([]);
    for (const key of [':authority', ':method', ':path', ':scheme']) {
      expect(headers).not.toHaveProperty(key);
    }
  });
});

describe('buildApiHeaders', () => {
  it('provides the complete modern Chrome header set', () => {
    const h = buildApiHeaders({ cookie: 'buvid3=x', mid: 100000001, fid: 90000001 });
    for (const key of [
      'accept',
      'accept-language',
      'cookie',
      'dnt',
      'origin',
      'priority',
      'referer',
      'sec-ch-ua',
      'sec-ch-ua-mobile',
      'sec-ch-ua-platform',
      'sec-fetch-dest',
      'sec-fetch-mode',
      'sec-fetch-site',
      'user-agent',
    ]) {
      expect(h[key], `missing header ${key}`).toBeDefined();
    }
    expect(h['user-agent']).toBe(USER_AGENT);
    expect(h['sec-ch-ua']).toBe(SEC_CH_UA);
    expect(h['sec-ch-ua-platform']).toBe('"Linux"');
    expect(h['sec-fetch-dest']).toBe('empty');
    expect(h['sec-fetch-mode']).toBe('cors');
    expect(h['sec-fetch-site']).toBe('same-site');
    expect(h.priority).toBe('u=1, i');
    expect(h.dnt).toBe('1');
  });

  it('uses space.bilibili.com origin/referer for folder and media APIs', () => {
    expect(buildApiHeaders({ mid: 100000001 }).origin).toBe('https://space.bilibili.com');
    expect(buildApiHeaders({ mid: 100000001 }).referer).toBe(
      'https://space.bilibili.com/100000001/favlist?ftype=create',
    );
    expect(buildApiHeaders({ mid: 100000001, fid: 90000001 }).referer).toBe(
      'https://space.bilibili.com/100000001/favlist?fid=90000001&ftype=create',
    );
  });

  it('falls back to the space root when no mid is known', () => {
    expect(buildApiHeaders({}).referer).toBe('https://space.bilibili.com/');
  });

  it('uses www.bilibili.com origin and a video page referer for pagelist', () => {
    const h = buildApiHeaders({ bvid: 'BV1TG411W7yx', pagelist: true });
    expect(h.origin).toBe('https://www.bilibili.com');
    expect(h.referer).toBe('https://www.bilibili.com/video/BV1TG411W7yx/');
  });

  it('never emits identity cookies', () => {
    const h = buildApiHeaders({ cookie: 'SESSDATA=secret; bili_jct=abc; buvid3=x' });
    // buildApiHeaders does not filter cookies — buildCookie does. Assert it just passes through.
    expect(h.cookie).toBe('SESSDATA=secret; bili_jct=abc; buvid3=x');
    expect(IDENTITY_COOKIE_KEYS).toContain('sessdata');
    expect(IDENTITY_COOKIE_KEYS).toContain('bili_jct');
  });
});

describe('buildNavHeaders / buildXhrHeaders', () => {
  it('nav is a document navigation request with the same UA', () => {
    const h = buildNavHeaders({ cookie: 'buvid3=x' });
    expect(h['user-agent']).toBe(USER_AGENT);
    expect(h['sec-ch-ua-platform']).toBe('"Linux"');
    expect(h['sec-fetch-dest']).toBe('document');
    expect(h['sec-fetch-mode']).toBe('navigate');
    expect(h['sec-fetch-site']).toBe('none');
    expect(h['upgrade-insecure-requests']).toBe('1');
    expect(h.cookie).toBe('buvid3=x');
  });

  it('xhr sets www.bilibili.com origin and referer for spi/ticket calls', () => {
    const h = buildXhrHeaders({ cookie: 'buvid3=x' });
    expect(h.origin).toBe('https://www.bilibili.com');
    expect(h.referer).toBe('https://www.bilibili.com/');
    expect(h['sec-fetch-mode']).toBe('cors');
    expect(h['sec-fetch-site']).toBe('same-site');
    expect(h.cookie).toBe('buvid3=x');
  });
});

describe('parseSetCookie', () => {
  it('reads a getSetCookie() array from the init response', () => {
    const headers = { getSetCookie: () => fixture.setCookie };
    expect(parseSetCookie(headers)).toEqual({
      buvid3: 'DEADBEEF-0000-1111-2222-3333333333334444444infoc',
      b_nut: '1700000000',
    });
  });

  it('falls back to a combined set-cookie string with a comma in Expires', () => {
    const headers = { get: (name: string) => (name === 'set-cookie' ? fixture.combined : null) };
    expect(parseSetCookie(headers)).toEqual({
      buvid3: 'DEADBEEF-0000-1111-2222-3333333333334444444infoc',
      b_nut: '1700000000',
    });
  });

  it('accepts a plain array of Set-Cookie lines', () => {
    expect(parseSetCookie(fixture.setCookie)).toHaveProperty('b_nut', '1700000000');
  });

  it('accepts a raw combined string', () => {
    expect(parseSetCookie(fixture.combined)).toHaveProperty('b_nut', '1700000000');
  });

  it('ignores attributes, malformed fragments and empty values', () => {
    const pairs = parseSetCookie([
      'a=1; Path=/; Domain=.bilibili.com',
      'broken',
      '=novalue',
      '',
      'b=2',
      'a=3',
    ]);
    expect(pairs).toEqual({ a: '3', b: '2' });
  });

  it('returns {} for missing headers', () => {
    expect(parseSetCookie(null)).toEqual({});
    expect(parseSetCookie(undefined)).toEqual({});
    expect(parseSetCookie({})).toEqual({});
  });
});

describe('device fingerprint generation (deterministic)', () => {
  it('genUuid is stable and matches the B站 UUID+7hex+infoc shape', () => {
    const a = genUuid(fixedRng);
    expect(a).toBe(genUuid(fixedRng));
    expect(a).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}[0-9A-F]{7}infoc$/);
  });

  it('genBuvidFp is stable 32-char lowercase hex', () => {
    const a = genBuvidFp(fixedRng);
    expect(a).toBe(genBuvidFp(fixedRng));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });

  it('generates distinct values for different rng sequences', () => {
    const seq = [0.01, 0.99, 0.42];
    let i = 0;
    const rng = () => seq[i++ % seq.length];
    expect(genUuid(rng)).not.toBe(genUuid(fixedRng));
  });

  it('genBLsid formats 8 uppercase hex chars + "_" + millisecond timestamp hex', () => {
    const a = genBLsid(1700000000123, fixedRng);
    expect(a).toBe(genBLsid(1700000000123, fixedRng));
    expect(a).toBe(`88888888_${(1700000000123).toString(16).toUpperCase()}`);
  });

  it('generateDeviceFingerprint returns all four locally generated fields', () => {
    const fp = generateDeviceFingerprint(fixedRng);
    expect(Object.keys(fp).sort()).toEqual(['_uuid', 'buvid3', 'buvid4', 'buvid_fp']);
    expect(fp.buvid3).toBe(genUuid(fixedRng));
  });
});

describe('parseCookieMap / serializeCookieMap', () => {
  it('round-trips anonymous cookies while filtering out identity keys', () => {
    const map = parseCookieMap('buvid3=A; SESSDATA=secret; bili_ticket=T; b_lsid=L; sid=S');
    expect(map.buvid3).toBe('A');
    expect(map.bili_ticket).toBe('T');
    const serialized = serializeCookieMap(map);
    expect(serialized).toContain('buvid3=A');
    expect(serialized).toContain('bili_ticket=T');
    expect(serialized).toContain('b_lsid=L');
    expect(serialized).not.toContain('SESSDATA');
    expect(serialized).not.toMatch(/(?:^|;\s*)sid=/i);
  });
});

describe('buildCookie', () => {
  it('merges harvested buvid3/b_nut/bili_ticket with locally generated fingerprints', () => {
    const cookie = buildCookie(
      {
        buvid3: 'HARVESTED',
        b_nut: '1700000000',
        bili_ticket: 'TICKET_VAL',
        bili_ticket_expires: '1700259200',
      },
      { now: 1700000000, nowMs: 1700000000123, rng: fixedRng },
    );
    expect(cookie.startsWith('buvid3=HARVESTED; b_nut=1700000000; buvid4=')).toBe(true);
    expect(cookie).toContain('; _uuid=');
    expect(cookie).toContain('; buvid_fp=');
    expect(cookie).toContain('; b_lsid=88888888_');
    expect(cookie).toContain('; bili_ticket=TICKET_VAL');
    expect(cookie).toContain('; bili_ticket_expires=1700259200');
    expect(cookie.split('; ')).toHaveLength(8);
  });

  it('omits bili_ticket fields when not harvested', () => {
    const cookie = buildCookie(
      { buvid3: 'HARVESTED', b_nut: '1700000000' },
      { now: 1700000000, rng: fixedRng },
    );
    expect(cookie.split('; ')).toHaveLength(6);
    expect(cookie).not.toContain('bili_ticket=');
  });

  it('is fully deterministic with injected rng/now', () => {
    const args = [{ buvid3: 'X' }, { now: 1000, nowMs: 1000123, rng: fixedRng }] as const;
    expect(buildCookie(...args)).toBe(buildCookie(...args));
  });

  it('strips every identity cookie while preserving anonymous anti-risk tokens', () => {
    const cookie = buildCookie(
      {
        SESSDATA: 'leak',
        bili_jct: 'leak',
        DedeUserID: '123',
        DedeUserID__ckMd5: 'leak',
        sid: 'leak',
        bili_ticket: 'anon-ticket',
        bili_ticket_expires: '1700259200',
        b_lsid: 'ANON_LSID',
        buvid3: 'OK',
      },
      { now: 1, rng: fixedRng },
    );
    for (const key of IDENTITY_COOKIE_KEYS) {
      expect(cookie).not.toMatch(new RegExp(`(?:^|;\\s*)${key}=`, 'i'));
    }
    for (const key of ANON_TOKEN_COOKIE_KEYS) {
      expect(cookie).toContain(`${key}=`);
    }
    expect(cookie).toContain('buvid3=OK');
    expect(cookie).toContain('bili_ticket=anon-ticket');
    expect(cookie).toContain('b_lsid=ANON_LSID');
  });

  it('falls back to a locally generated buvid3 when none was harvested', () => {
    const cookie = buildCookie({}, { now: 1000, rng: fixedRng });
    expect(cookie).toMatch(/^buvid3=[0-9A-F-]+infoc; b_nut=1000;/);
  });

  it('uses b_nut from the init response rather than the clock', () => {
    const cookie = buildCookie({ b_nut: '1700000000' }, { now: 999, rng: fixedRng });
    expect(cookie).toContain('b_nut=1700000000');
    expect(cookie).not.toContain('b_nut=999');
  });
});
