import {
  defaultSelection,
  setAllSelection,
  setGroupSelection,
  setPartSelection,
  type Media,
  type PartGroup,
  type PartSelection,
} from './part-selection';
import type { CollectProgress } from './collect';

export type Step =
  | 'input'
  | 'loadingFolders'
  | 'selectFolder'
  | 'loading'
  | 'selectParts'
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
  /** only for multi-part videos that contributed seconds */
  selectedPartCount?: number;
  /** the parts the user ticked, in part order */
  parts?: { index: number; title: string; seconds: number }[];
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
  riskBlockedUntil?: number | null;
}

export type { CollectProgress };

export interface State {
  step: Step;
  mode: Mode;
  midInput: string;
  favIdInput: string;
  mid: number | null;
  mediaId: number | null;
  folderTitle: string;
  folders: Folder[];
  session: string | null;
  progress: CollectProgress | null;
  /** videos fetched from the folder list */
  medias: Media[];
  /** one group per multi-part video; empty when the folder has none */
  partGroups: PartGroup[];
  selection: PartSelection;
  truncated: boolean;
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
  | { type: 'START' }
  | { type: 'PROGRESS'; progress: CollectProgress }
  | { type: 'MEDIA_LIST_OK'; medias: Media[]; folderTitle: string; truncated: boolean; session?: string | null }
  | { type: 'PARTS_READY'; groups: PartGroup[]; session?: string | null }
  | { type: 'TOGGLE_PART'; key: string; checked: boolean }
  | { type: 'SET_GROUP_SELECTION'; groupKey: string; checked: boolean }
  | { type: 'SET_ALL_SELECTION'; checked: boolean }
  | { type: 'SUMMARY_OK'; summary: Summary }
  | { type: 'SUMMARY_FAIL'; message: string }
  | { type: 'SET_RISK_BLOCKED'; until: number | null }
  | { type: 'BACK_TO_SELECTION' }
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
    session: null,
    progress: null,
    medias: [],
    partGroups: [],
    selection: {},
    truncated: false,
    summary: null,
    error: null,
    riskBlockedUntil: stored.riskBlockedUntil ?? null,
  };
}

/** Everything that belongs to one statistic run; cleared whenever a run starts. */
const clearedRun = {
  progress: null,
  medias: [] as Media[],
  partGroups: [] as PartGroup[],
  selection: {} as PartSelection,
  truncated: false,
  summary: null,
  error: null,
};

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
        ...clearedRun,
        step: 'loading',
        mediaId: action.folder.mediaId,
        folderTitle: action.folder.title,
      };
    case 'SUBMIT_FAVID':
      return {
        ...state,
        ...clearedRun,
        step: 'loading',
        mediaId: action.mediaId,
        mid: action.mid ?? null,
        midInput: action.mid == null ? state.midInput : String(action.mid),
        favIdInput: String(action.mediaId),
        folderTitle: '',
      };
    case 'START':
      return {
        ...state,
        ...clearedRun,
        step: 'loading',
        progress: { phase: 'pages', loaded: 0 },
      };
    case 'PROGRESS':
      return { ...state, progress: action.progress };
    case 'MEDIA_LIST_OK':
      return {
        ...state,
        medias: action.medias,
        folderTitle: action.folderTitle || state.folderTitle,
        truncated: action.truncated,
        session: action.session ?? state.session,
      };
    case 'PARTS_READY':
      return {
        ...state,
        step: 'selectParts',
        partGroups: action.groups,
        selection: defaultSelection(action.groups),
        session: action.session ?? state.session,
      };
    case 'TOGGLE_PART':
      return { ...state, selection: setPartSelection(state.selection, action.key, action.checked) };
    case 'SET_GROUP_SELECTION': {
      const group = state.partGroups.find((item) => item.key === action.groupKey);
      if (!group) return state;
      return { ...state, selection: setGroupSelection(state.selection, group, action.checked) };
    }
    case 'SET_ALL_SELECTION':
      return { ...state, selection: setAllSelection(state.selection, state.partGroups, action.checked) };
    case 'SUMMARY_OK':
      return { ...state, step: 'result', summary: action.summary, progress: null };
    case 'SUMMARY_FAIL':
      return { ...state, step: 'error', error: action.message, progress: null };
    case 'SET_RISK_BLOCKED':
      return { ...state, riskBlockedUntil: action.until };
    case 'BACK_TO_SELECTION':
      if (state.partGroups.length === 0) return state;
      return { ...state, step: 'selectParts', summary: null, error: null, progress: null };
    case 'BACK_TO_INPUT':
      return {
        ...state,
        ...clearedRun,
        step: 'input',
        mediaId: null,
        folderTitle: '',
        folders: [],
        session: null,
      };
    case 'RESET':
      return createInitialState();
    default:
      return state;
  }
}
