export type Step =
  | 'input'
  | 'loadingFolders'
  | 'selectFolder'
  | 'config'
  | 'loading'
  | 'result'
  | 'error';

export type Mode = 'mid' | 'favId';

export interface Folder {
  mediaId: number;
  fid: number | null;
  title: string;
  mediaCount: number;
}

export interface SummaryItem {
  id: number | null;
  bvid: string;
  title: string;
  cover: string;
  partCount: number;
  seconds: number;
  durationText: string;
  source: 'list' | 'pagelist' | 'skipped';
  skipped: boolean;
  reason: string | null;
}

export interface Summary {
  ok: boolean;
  folderTitle: string;
  mediaId: number | string | null;
  videoCount: number;
  countedCount: number;
  skippedCount: number;
  skipped: { bvid: string; title: string; reason: string | null }[];
  totalSeconds: number;
  durationText: string;
  items: SummaryItem[];
  partial: boolean;
  warnings: string[];
}

export interface StoredValues {
  mid?: string;
  mediaId?: string;
  allParts?: boolean;
  riskBlockedUntil?: number | null;
}

export interface CollectProgress {
  phase: 'pages' | 'parts';
  loaded: number;
  total?: number;
}

export interface State {
  step: Step;
  mode: Mode;
  midInput: string;
  favIdInput: string;
  mid: number | null;
  mediaId: number | null;
  folderTitle: string;
  folders: Folder[];
  allParts: boolean;
  session: string | null;
  progress: CollectProgress | null;
  summary: Summary | null;
  error: string | null;
  riskBlockedUntil: number | null;
}

export type Action =
  | { type: 'SET_MODE'; mode: Mode }
  | { type: 'SET_MID_INPUT'; value: string }
  | { type: 'SET_FAVID_INPUT'; value: string }
  | { type: 'SUBMIT_MID'; mid: number }
  | { type: 'FOLDERS_OK'; folders: Folder[]; session?: string | null }
  | { type: 'FOLDERS_FAIL'; message: string }
  | { type: 'SELECT_FOLDER'; folder: Folder }
  | { type: 'SUBMIT_FAVID'; mediaId: number; mid?: number | null }
  | { type: 'TOGGLE_ALL_PARTS' }
  | { type: 'START' }
  | { type: 'PROGRESS'; progress: CollectProgress }
  | { type: 'SUMMARY_OK'; summary: Summary }
  | { type: 'SUMMARY_FAIL'; message: string }
  | { type: 'SET_RISK_BLOCKED'; until: number | null }
  | { type: 'BACK_TO_CONFIG' }
  | { type: 'BACK_TO_INPUT' }
  | { type: 'RESET' };

export function createInitialState(stored: StoredValues = {}): State {
  return {
    step: 'input',
    mode: stored.mid ? 'mid' : 'favId',
    midInput: stored.mid ?? '',
    favIdInput: stored.mediaId ?? '',
    mid: null,
    mediaId: null,
    folderTitle: '',
    folders: [],
    allParts: stored.allParts ?? false,
    session: null,
    progress: null,
    summary: null,
    error: null,
    riskBlockedUntil: stored.riskBlockedUntil ?? null,
  };
}

/** Pure state machine — no async, no DOM, fully unit-testable offline. */
export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'SET_MODE':
      return { ...state, mode: action.mode };
    case 'SET_MID_INPUT':
      return { ...state, midInput: action.value };
    case 'SET_FAVID_INPUT':
      return { ...state, favIdInput: action.value };
    case 'SUBMIT_MID':
      return {
        ...state,
        step: 'loadingFolders',
        mid: action.mid,
        midInput: String(action.mid),
        error: null,
      };
    case 'FOLDERS_OK':
      return {
        ...state,
        step: 'selectFolder',
        folders: action.folders,
        session: action.session ?? state.session,
      };
    case 'FOLDERS_FAIL':
      return { ...state, step: 'error', error: action.message };
    case 'SELECT_FOLDER':
      return {
        ...state,
        step: 'config',
        mediaId: action.folder.mediaId,
        folderTitle: action.folder.title,
      };
    case 'SUBMIT_FAVID':
      return {
        ...state,
        step: 'config',
        mediaId: action.mediaId,
        mid: action.mid ?? null,
        midInput: action.mid == null ? state.midInput : String(action.mid),
        favIdInput: String(action.mediaId),
        folderTitle: '',
      };
    case 'TOGGLE_ALL_PARTS':
      return { ...state, allParts: !state.allParts };
    case 'START':
      return { ...state, step: 'loading', error: null, progress: { phase: 'pages', loaded: 0 } };
    case 'PROGRESS':
      return { ...state, progress: action.progress };
    case 'SUMMARY_OK':
      return { ...state, step: 'result', summary: action.summary, progress: null };
    case 'SUMMARY_FAIL':
      return { ...state, step: 'error', error: action.message, progress: null };
    case 'SET_RISK_BLOCKED':
      return { ...state, riskBlockedUntil: action.until };
    case 'BACK_TO_CONFIG':
      return { ...state, step: 'config', error: null, progress: null };
    case 'BACK_TO_INPUT':
      return {
        ...state,
        step: 'input',
        mediaId: null,
        folderTitle: '',
        folders: [],
        session: null,
        summary: null,
        progress: null,
        error: null,
      };
    case 'RESET':
      return createInitialState();
    default:
      return state;
  }
}
