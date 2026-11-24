import { describe, it, expect } from 'vitest';
import { parseMidInput, parseMediaIdInput } from '../../shared/parse-bili-input.js';

describe('parseMidInput', () => {
  it.each(['1', '1933424790', '  1933424790  ', '900000001'])(
    'accepts numeric mid %s',
    (value) => {
      expect(parseMidInput(value)).toBe(Number(value.trim()));
    },
  );

  it.each([
    ['https://space.bilibili.com/1933424790', 1933424790],
    ['https://space.bilibili.com/1933424790/', 1933424790],
    ['https://space.bilibili.com/1933424790?spm_id_from=333.1387', 1933424790],
    ['space.bilibili.com/1933424790', 1933424790],
    ['http://space.bilibili.com/1933424790/video', 1933424790],
    ['HTTPS://SPACE.BILIBILI.COM/1933424790', 1933424790],
    ['https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create', 28802351],
    ['https://www.bilibili.com/medialist/detail/ml3949753793', null],
  ])('parses link %s as mid %s', (value, expected) => {
    expect(parseMidInput(value)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    '0',
    '-1',
    '0012',
    '1.5',
    '1e3',
    'abc',
    '12345678901234567890',
    'https://evil.com/1933424790',
    'https://bilibili.com.evil.com/1933424790',
    'https://evilbilibili.com/1933424790',
    'https://space.bilibili.com/abc',
    'https://space.bilibili.com/0',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (value) => {
    expect(parseMidInput(value)).toBeNull();
  });
});

describe('parseMediaIdInput', () => {
  it.each(['1', '85420451', '  85420451  ', '900000001'])(
    'accepts numeric mediaId %s',
    (value) => {
      expect(parseMediaIdInput(value)).toEqual({ mediaId: Number(value.trim()), mid: null });
    },
  );

  it.each([
    [
      'https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create',
      { mediaId: 85420451, mid: 28802351 },
    ],
    [
      'https://space.bilibili.com/28802351/favlist?ftype=create&fid=85420451',
      { mediaId: 85420451, mid: 28802351 },
    ],
    ['space.bilibili.com/28802351/favlist?fid=85420451', { mediaId: 85420451, mid: 28802351 }],
    [
      'https://space.bilibili.com/28802351/favlist/?fid=85420451',
      { mediaId: 85420451, mid: 28802351 },
    ],
    ['https://space.bilibili.com/28802351?fid=85420451', { mediaId: 85420451, mid: 28802351 }],
  ])('parses favlist link %s', (value, expected) => {
    expect(parseMediaIdInput(value)).toEqual(expected);
  });

  it.each([
    'https://www.bilibili.com/medialist/detail/ml3949753793?spm_id_from=333.1387.list.card_medialist.click',
    'https://www.bilibili.com/medialist/detail/ml3949753793/',
    'https://www.bilibili.com/medialist/play/ml3949753793',
    'https://www.bilibili.com/medialist/detail/ML3949753793',
  ])('parses medialist link %s', (value) => {
    expect(parseMediaIdInput(value)).toEqual({ mediaId: 3949753793, mid: null });
  });

  it('prefers the fid query param over an ml path segment', () => {
    expect(parseMediaIdInput('https://www.bilibili.com/medialist/detail/ml3949753793?fid=85420451')).toEqual({
      mediaId: 85420451,
      mid: null,
    });
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    '0',
    '-1',
    '0012',
    '1.5',
    '1e3',
    'abc',
    '12345678901234567890',
    'https://space.bilibili.com/1933424790',
    'https://space.bilibili.com/28802351/favlist',
    'https://space.bilibili.com/28802351/favlist?fid=abc',
    'https://space.bilibili.com/28802351/favlist?fid=0',
    'https://space.bilibili.com/28802351/favlist?fid=0012',
    'https://space.bilibili.com/28802351/favlist?fid=1.5',
    'https://evil.com/28802351/favlist?fid=85420451',
    'https://www.bilibili.com/medialist/detail/ml0123',
    'https://www.bilibili.com/medialist/detail/mlabc',
    'https://www.bilibili.com/medialist/detail/3949753793',
    'https://evil.com/medialist/detail/ml3949753793',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (value) => {
    expect(parseMediaIdInput(value)).toBeNull();
  });
});
