import { describe, it, expect } from 'vitest';
import { sourceLabel, skipReasonLabel } from '../../src/format';

describe('sourceLabel', () => {
  it('labels each duration source', () => {
    expect(sourceLabel('list')).toBe('全片时长');
    expect(sourceLabel('pagelist')).toBe('已选分P');
    expect(sourceLabel('skipped')).toBe('已跳过');
  });

  it('has a safe fallback for unknown sources', () => {
    expect(sourceLabel('whatever')).toBe('未知');
    expect(sourceLabel('')).toBe('未知');
  });
});

describe('skipReasonLabel', () => {
  it('explains the known skip reasons', () => {
    expect(skipReasonLabel('no-part-selected')).toBe('未选择任何分P');
    expect(skipReasonLabel('pagelist-unavailable')).toBe('分P信息不可用');
    expect(skipReasonLabel('missing-duration')).toBe('列表时长无效');
  });

  it('passes unknown reasons through and tolerates null', () => {
    expect(skipReasonLabel('missing-resolution')).toBe('missing-resolution');
    expect(skipReasonLabel(null)).toBe('');
  });
});
