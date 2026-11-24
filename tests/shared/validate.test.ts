import { describe, it, expect } from 'vitest';
import { parsePositiveId, parseAllParts, parseBvid } from '../../shared/validate.js';

describe('parsePositiveId', () => {
  it.each(['1', '100000001', '900000001'])('accepts %s', (value) => {
    expect(parsePositiveId(value)).toBe(Number(value));
  });

  it.each([null, undefined, '', '0', '-1', 'abc', '1.5', ' 1 ', '1e3', '12345678901234567890', '0012'])(
    'rejects %s',
    (value) => {
      expect(parsePositiveId(value)).toBeNull();
    },
  );
});

describe('parseAllParts', () => {
  it.each(['1', 'true', 'TRUE', 'yes', 'on'])('treats %s as true', (value) => {
    expect(parseAllParts(value)).toBe(true);
  });

  it.each([null, undefined, '', '0', 'false', 'no', 'random'])('treats %s as false', (value) => {
    expect(parseAllParts(value)).toBe(false);
  });
});

describe('parseBvid', () => {
  it.each(['BV1TG411W7yx', 'BV1pBxjeGEPb', 'BV1L411j7PU'])('accepts %s', (value) => {
    expect(parseBvid(value)).toBe(value);
  });

  it.each([null, undefined, '', 'bv1TG411W7yx', 'BV1', 'AV1TG411W7yx', 'BV1TG411W7yx!', ' BV1TG411W7yx'])(
    'rejects %s',
    (value) => {
      expect(parseBvid(value)).toBeNull();
    },
  );
});
