import { describe, it, expect } from 'vitest';
import { resolveSubmission } from '../../src/input';
import { parsePositiveId } from '../../shared/validate.js';

describe('resolveSubmission — mid mode', () => {
  it('accepts a numeric mid and normalizes it', () => {
    expect(resolveSubmission('  1933424790  ', 'mid')).toEqual({
      ok: true,
      mode: 'mid',
      mid: 1933424790,
      normalized: '1933424790',
    });
  });

  it('accepts a personal space link', () => {
    expect(resolveSubmission('https://space.bilibili.com/1933424790', 'mid')).toEqual({
      ok: true,
      mode: 'mid',
      mid: 1933424790,
      normalized: '1933424790',
    });
  });

  it('rejects a medialist link in mid mode with a link-aware hint', () => {
    const result = resolveSubmission('https://www.bilibili.com/medialist/detail/ml3949753793', 'mid');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('链接');
  });

  it.each(['', '0', '0012', 'abc', 'https://evil.com/1933424790'])(
    'rejects invalid mid %s',
    (value) => {
      expect(resolveSubmission(value, 'mid').ok).toBe(false);
    },
  );
});

describe('resolveSubmission — favId mode', () => {
  it('accepts a numeric mediaId without a mid', () => {
    expect(resolveSubmission('85420451', 'favId')).toEqual({
      ok: true,
      mode: 'favId',
      mediaId: 85420451,
      mid: null,
      normalized: '85420451',
    });
  });

  it('accepts a favlist link and forwards its mid', () => {
    expect(
      resolveSubmission('https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create', 'favId'),
    ).toEqual({
      ok: true,
      mode: 'favId',
      mediaId: 85420451,
      mid: 28802351,
      normalized: '85420451',
    });
  });

  it('accepts a medialist link without a mid', () => {
    expect(
      resolveSubmission(
        'https://www.bilibili.com/medialist/detail/ml3949753793?spm_id_from=333.1387.list.card_medialist.click',
        'favId',
      ),
    ).toEqual({
      ok: true,
      mode: 'favId',
      mediaId: 3949753793,
      mid: null,
      normalized: '3949753793',
    });
  });

  it('rejects a personal space link in favId mode with a link-aware hint', () => {
    const result = resolveSubmission('https://space.bilibili.com/1933424790', 'favId');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('链接');
  });

  it.each(['', '0', '0012', 'abc', 'https://space.bilibili.com/28802351/favlist?fid=abc'])(
    'rejects invalid mediaId %s',
    (value) => {
      expect(resolveSubmission(value, 'favId').ok).toBe(false);
    },
  );
});

describe('resolveSubmission — normalized output', () => {
  it.each([
    [resolveSubmission(' 1933424790 ', 'mid'), 1933424790],
    [resolveSubmission('https://space.bilibili.com/1933424790/', 'mid'), 1933424790],
    [resolveSubmission(' 85420451 ', 'favId'), 85420451],
    [resolveSubmission('https://space.bilibili.com/28802351/favlist?fid=85420451', 'favId'), 85420451],
    [resolveSubmission('https://www.bilibili.com/medialist/detail/ml3949753793', 'favId'), 3949753793],
  ] as const)('returns a persistable numeric id for %s', (result, expected) => {
    if (!result.ok) throw new Error('expected a successful submission');
    expect(result.normalized).toBe(String(expected));
    expect(parsePositiveId(result.normalized)).toBe(expected);
  });
});
