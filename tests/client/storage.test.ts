import { describe, it, expect } from 'vitest';
import { KEYS, loadValues, saveValues } from '../../src/storage';
import type { KeyValueStore } from '../../src/storage';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe('loadValues', () => {
  it('reads and validates all three persisted values', () => {
    const store = memoryStore({
      [KEYS.mid]: '100000001',
      [KEYS.mediaId]: '900000001',
      [KEYS.allParts]: '1',
    });
    expect(loadValues(store)).toEqual({ mid: '100000001', mediaId: '900000001', allParts: true });
  });

  it('reads allParts=0 as false', () => {
    expect(loadValues(memoryStore({ [KEYS.allParts]: '0' }))).toEqual({ allParts: false });
  });

  it('ignores invalid / non-numeric ids', () => {
    const store = memoryStore({
      [KEYS.mid]: 'abc',
      [KEYS.mediaId]: '0',
      [KEYS.allParts]: 'maybe',
    });
    expect(loadValues(store)).toEqual({});
  });

  it('returns {} for an empty store', () => {
    expect(loadValues(memoryStore())).toEqual({});
  });

  it('drops a pasted URL — callers must persist the normalized numeric id', () => {
    const store = memoryStore({
      [KEYS.mid]: 'https://space.bilibili.com/1933424790',
      [KEYS.mediaId]: 'https://www.bilibili.com/medialist/detail/ml3949753793',
    });
    expect(loadValues(store)).toEqual({});
  });

  it('never throws when localStorage access is denied (private mode)', () => {
    const blocked: KeyValueStore = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadValues(blocked)).toEqual({});
    expect(() => saveValues({ mid: '1' }, blocked)).not.toThrow();
  });

  it('accepts a null store', () => {
    expect(loadValues(null)).toEqual({});
    expect(() => saveValues({ mid: '1' }, null)).not.toThrow();
  });
});

describe('saveValues', () => {
  it('writes only the provided values', () => {
    const store = memoryStore();
    saveValues({ mid: '100000001', allParts: true }, store);
    expect(store.data).toEqual({ [KEYS.mid]: '100000001', [KEYS.allParts]: '1' });
  });

  it('serializes allParts=false as "0"', () => {
    const store = memoryStore();
    saveValues({ allParts: false }, store);
    expect(store.data[KEYS.allParts]).toBe('0');
  });

  it('round-trips through loadValues', () => {
    const store = memoryStore();
    saveValues({ mid: '42', mediaId: '900000001', allParts: true }, store);
    expect(loadValues(store)).toEqual({ mid: '42', mediaId: '900000001', allParts: true });
  });

  it('ignores undefined values', () => {
    const store = memoryStore();
    saveValues({ mid: undefined, mediaId: '7' }, store);
    expect(store.data).toEqual({ [KEYS.mediaId]: '7' });
  });
});
