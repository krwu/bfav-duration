import { describe, it, expect } from 'vitest';
import {
  KEYS,
  FOLDERS_CACHE_MAX_ENTRIES,
  FOLDERS_CACHE_TTL_MS,
  clearRiskBlockedUntil,
  loadCachedFolders,
  loadRiskBlockedUntil,
  loadValues,
  saveCachedFolders,
  saveRiskBlockedUntil,
  saveValues,
} from '../../src/storage';
import type { KeyValueStore } from '../../src/storage';
import type { Folder } from '../../src/reducer';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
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

describe('riskBlockedUntil persistence', () => {
  const NOW = 1_700_000_000_000;

  it('saves, loads while active, and clears on expiry', () => {
    const store = memoryStore();
    expect(loadRiskBlockedUntil(NOW, store)).toBeNull();

    saveRiskBlockedUntil(NOW + 600_000, store);
    expect(loadRiskBlockedUntil(NOW + 1000, store)).toBe(NOW + 600_000);

    expect(loadRiskBlockedUntil(NOW + 600_000, store)).toBeNull();
    expect(store.data[KEYS.riskBlockedUntil]).toBeUndefined();
  });

  it('clearRiskBlockedUntil works even without removeItem', () => {
    const data: Record<string, string> = { [KEYS.riskBlockedUntil]: String(NOW + 10_000) };
    const minimal: KeyValueStore = {
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => {
        data[k] = v;
      },
    };
    clearRiskBlockedUntil(minimal);
    expect(loadRiskBlockedUntil(NOW, minimal)).toBeNull();
  });
});

describe('UID folders 10-minute cache', () => {
  const NOW = 1_700_000_000_000;
  const sample: Folder[] = [{ mediaId: 900000001, fid: 90000001, title: '示例UP主', mediaCount: 29 }];

  it('returns cached folders within 10 minutes and misses after expiry', () => {
    const store = memoryStore();
    expect(loadCachedFolders(100000001, NOW, store)).toBeNull();

    saveCachedFolders(100000001, sample, NOW, store);
    expect(loadCachedFolders(100000001, NOW + FOLDERS_CACHE_TTL_MS - 1, store)).toEqual(sample);
    expect(loadCachedFolders(100000001, NOW + FOLDERS_CACHE_TTL_MS, store)).toBeNull();
    expect(loadCachedFolders(100000002, NOW + 1, store)).toBeNull();
  });

  it('evicts oldest entries beyond FOLDERS_CACHE_MAX_ENTRIES and survives corrupt JSON', () => {
    const store = memoryStore();
    for (let i = 1; i <= FOLDERS_CACHE_MAX_ENTRIES + 2; i += 1) {
      saveCachedFolders(i, [{ mediaId: i, fid: null, title: `F${i}`, mediaCount: 1 }], NOW + i * 1000, store);
    }
    expect(loadCachedFolders(1, NOW + 20_000, store)).toBeNull();
    expect(loadCachedFolders(2, NOW + 20_000, store)).toBeNull();
    expect(loadCachedFolders(3, NOW + 20_000, store)).toHaveLength(1);
    expect(loadCachedFolders(FOLDERS_CACHE_MAX_ENTRIES + 2, NOW + 20_000, store)).toHaveLength(1);

    const corrupt = memoryStore({ [KEYS.foldersCache]: '{bad-json' });
    expect(loadCachedFolders(1, NOW, corrupt)).toBeNull();
    expect(() => saveCachedFolders(1, sample, NOW, corrupt)).not.toThrow();
    expect(loadCachedFolders(1, NOW, corrupt)).toEqual(sample);
  });
});
