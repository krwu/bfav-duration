import { describe, it, expect } from 'vitest';
import { sourceLabel } from '../../src/format';

describe('sourceLabel', () => {
  it('labels each duration source', () => {
    expect(sourceLabel('list')).toBe('全片时长');
    expect(sourceLabel('pagelist')).toBe('仅第 1P');
    expect(sourceLabel('skipped')).toBe('已跳过');
  });

  it('has a safe fallback for unknown sources', () => {
    expect(sourceLabel('whatever')).toBe('未知');
    expect(sourceLabel('')).toBe('未知');
  });
});
