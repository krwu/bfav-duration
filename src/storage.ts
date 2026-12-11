import type { Folder } from './reducer';

export const KEYS = {
  mid: 'favdur.mid',
  mediaId: 'favdur.mediaId',
  allParts: 'favdur.allParts',
  riskBlockedUntil: 'favdur.riskBlockedUntil',
  foldersCache: 'favdur.foldersCache',
} as const;

export const RISK_COOLDOWN_MS = 10 * 60 * 1000;
export const FOLDERS_CACHE_TTL_MS = 10 * 60 * 1000;
export const FOLDERS_CACHE_MAX_ENTRIES = 10;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface StoredValues {
  mid?: string;
  mediaId?: string;
  allParts?: boolean;
  riskBlockedUntil?: number | null;
}

interface CachedFoldersEntry {
  folders: Folder[];
  expiresAt: number;
}

const ID_RE = /^[1-9]\d*$/;

/** Accessing localStorage can throw in private mode — degrade to "no store". */
function defaultStore(): KeyValueStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const validId = (value: string | null): value is string =>
  value !== null && ID_RE.test(value) && Number.isSafeInteger(Number(value));

function removeKey(store: KeyValueStore, key: string): void {
  try {
    if (typeof store.removeItem === 'function') {
      store.removeItem(key);
    } else {
      store.setItem(key, '');
    }
  } catch {
    // Best-effort cleanup only.
  }
}

export function loadValues(store: KeyValueStore | null = defaultStore()): StoredValues {
  if (!store) return {};
  const values: StoredValues = {};
  try {
    const mid = store.getItem(KEYS.mid);
    if (validId(mid)) values.mid = mid;
    const mediaId = store.getItem(KEYS.mediaId);
    if (validId(mediaId)) values.mediaId = mediaId;
    const allParts = store.getItem(KEYS.allParts);
    if (allParts === '1' || allParts === '0') values.allParts = allParts === '1';
  } catch {
    return {};
  }
  return values;
}

export function saveValues(
  values: StoredValues,
  store: KeyValueStore | null = defaultStore(),
): void {
  if (!store) return;
  try {
    if (values.mid !== undefined) store.setItem(KEYS.mid, values.mid);
    if (values.mediaId !== undefined) store.setItem(KEYS.mediaId, values.mediaId);
    if (values.allParts !== undefined) store.setItem(KEYS.allParts, values.allParts ? '1' : '0');
  } catch {
    // Private mode / quota exceeded: persistence is best-effort only.
  }
}

export function loadRiskBlockedUntil(
  now: number = Date.now(),
  store: KeyValueStore | null = defaultStore(),
): number | null {
  if (!store) return null;
  try {
    const raw = store.getItem(KEYS.riskBlockedUntil);
    if (!raw) return null;
    const until = Number(raw);
    if (Number.isFinite(until) && until > now) {
      return Math.floor(until);
    }
    removeKey(store, KEYS.riskBlockedUntil);
    return null;
  } catch {
    return null;
  }
}

export function saveRiskBlockedUntil(
  untilMs: number,
  store: KeyValueStore | null = defaultStore(),
): void {
  if (!store || !Number.isFinite(untilMs) || untilMs <= 0) return;
  try {
    store.setItem(KEYS.riskBlockedUntil, String(Math.floor(untilMs)));
  } catch {
    // Private mode / quota exceeded: best-effort only.
  }
}

export function clearRiskBlockedUntil(store: KeyValueStore | null = defaultStore()): void {
  if (!store) return;
  removeKey(store, KEYS.riskBlockedUntil);
}

function isValidFolder(item: unknown): item is Folder {
  if (!item || typeof item !== 'object') return false;
  const f = item as Record<string, unknown>;
  return (
    typeof f.mediaId === 'number' &&
    Number.isFinite(f.mediaId) &&
    (f.fid === null || (typeof f.fid === 'number' && Number.isFinite(f.fid))) &&
    typeof f.title === 'string' &&
    typeof f.mediaCount === 'number' &&
    Number.isFinite(f.mediaCount)
  );
}

function readFoldersCacheMap(
  now: number,
  store: KeyValueStore,
): Record<string, CachedFoldersEntry> {
  try {
    const raw = store.getItem(KEYS.foldersCache);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, CachedFoldersEntry> = {};
    for (const [midKey, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!ID_RE.test(midKey) || !entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      if (
        typeof obj.expiresAt !== 'number' ||
        !Number.isFinite(obj.expiresAt) ||
        obj.expiresAt <= now ||
        !Array.isArray(obj.folders)
      ) {
        continue;
      }
      const folders = obj.folders.filter(isValidFolder);
      out[midKey] = { folders, expiresAt: obj.expiresAt };
    }
    return out;
  } catch {
    return {};
  }
}

export function loadCachedFolders(
  mid: number,
  now: number = Date.now(),
  store: KeyValueStore | null = defaultStore(),
): Folder[] | null {
  if (!store || !Number.isSafeInteger(mid) || mid <= 0) return null;
  const map = readFoldersCacheMap(now, store);
  const entry = map[String(mid)];
  return entry ? entry.folders : null;
}

export function saveCachedFolders(
  mid: number,
  folders: Folder[],
  now: number = Date.now(),
  store: KeyValueStore | null = defaultStore(),
): void {
  if (!store || !Number.isSafeInteger(mid) || mid <= 0) return;
  const map = readFoldersCacheMap(now, store);
  map[String(mid)] = {
    folders,
    expiresAt: now + FOLDERS_CACHE_TTL_MS,
  };
  const entries = Object.entries(map);
  if (entries.length > FOLDERS_CACHE_MAX_ENTRIES) {
    entries.sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    const trimmed = entries.slice(entries.length - FOLDERS_CACHE_MAX_ENTRIES);
    for (const key of Object.keys(map)) delete map[key];
    for (const [key, val] of trimmed) map[key] = val;
  }
  try {
    store.setItem(KEYS.foldersCache, JSON.stringify(map));
  } catch {
    // Private mode / quota exceeded: best-effort only.
  }
}
