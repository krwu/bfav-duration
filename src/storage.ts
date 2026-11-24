export const KEYS = {
  mid: 'favdur.mid',
  mediaId: 'favdur.mediaId',
  allParts: 'favdur.allParts',
} as const;

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StoredValues {
  mid?: string;
  mediaId?: string;
  allParts?: boolean;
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
