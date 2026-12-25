import { describe, it, expect } from 'vitest';
import { createInitialState, reducer } from '../../src/reducer';
import type { Folder, Summary } from '../../src/reducer';
import type { Media, PartGroup } from '../../src/part-selection';

const folder: Folder = { mediaId: 900000001, fid: 90000001, title: '示例UP主', mediaCount: 29 };

const summary: Summary = {
  ok: true,
  folderTitle: '示例UP主',
  mediaId: 900000001,
  videoCount: 29,
  countedCount: 29,
  skippedCount: 0,
  skipped: [],
  totalSeconds: 7447,
  durationText: '02:04:07',
  items: [],
  partial: false,
  warnings: [],
};

const medias: Media[] = [
  { id: 1, bvid: 'BV1TG411W7yx', title: '单P', page: 1, duration: 100 },
  { id: 2, bvid: 'BV1pBxjeGEPb', title: '多P', page: 2, duration: 400 },
];

const groups: PartGroup[] = [
  {
    key: 'BV1pBxjeGEPb',
    bvid: 'BV1pBxjeGEPb',
    title: '多P',
    partCount: 2,
    parts: [
      { index: 1, title: 'P1', duration: 200 },
      { index: 2, title: 'P2', duration: 120 },
    ],
    error: null,
  },
];

describe('createInitialState', () => {
  it('starts in the input step with an empty run', () => {
    const state = createInitialState();
    expect(state.step).toBe('input');
    expect(state.mode).toBe('favId');
    expect(state.folders).toEqual([]);
    expect(state.medias).toEqual([]);
    expect(state.partGroups).toEqual([]);
    expect(state.selection).toEqual({});
    expect(state.truncated).toBe(false);
    expect(state.summary).toBeNull();
    expect(state.session).toBeNull();
    expect(state.progress).toBeNull();
    expect(state.error).toBeNull();
    expect(state.riskBlockedUntil).toBeNull();
  });

  it('tracks SET_RISK_BLOCKED across state transitions', () => {
    let state = createInitialState({ riskBlockedUntil: 12345 });
    expect(state.riskBlockedUntil).toBe(12345);
    state = reducer(state, { type: 'BACK_TO_INPUT' });
    expect(state.riskBlockedUntil).toBe(12345);
    state = reducer(state, { type: 'SET_RISK_BLOCKED', until: 99999 });
    expect(state.riskBlockedUntil).toBe(99999);
    state = reducer(state, { type: 'SET_RISK_BLOCKED', until: null });
    expect(state.riskBlockedUntil).toBeNull();
  });

  it('autofills a stored mid and defaults to mid mode', () => {
    const state = createInitialState({ mid: '100000001', mediaId: '900000001' });
    expect(state.mode).toBe('mid');
    expect(state.midInput).toBe('100000001');
    expect(state.favIdInput).toBe('900000001');
  });

  it('stays in favId mode when only a folder id was stored', () => {
    const state = createInitialState({ mediaId: '900000001' });
    expect(state.mode).toBe('favId');
    expect(state.favIdInput).toBe('900000001');
    expect(state.midInput).toBe('');
  });
});

describe('reducer — input handling', () => {
  it('SET_MODE / SET_MID_INPUT / SET_FAVID_INPUT', () => {
    let state = createInitialState();
    state = reducer(state, { type: 'SET_MODE', mode: 'mid' });
    expect(state.mode).toBe('mid');
    state = reducer(state, { type: 'SET_MID_INPUT', value: '100000001' });
    expect(state.midInput).toBe('100000001');
    state = reducer(state, { type: 'SET_FAVID_INPUT', value: '42' });
    expect(state.favIdInput).toBe('42');
  });

  it('SUBMIT_MID normalizes the input and clears previous errors', () => {
    const state = reducer(
      {
        ...createInitialState(),
        midInput: 'https://space.bilibili.com/100000001',
        error: 'old',
      },
      { type: 'SUBMIT_MID', mid: 100000001 },
    );
    expect(state.step).toBe('loadingFolders');
    expect(state.mid).toBe(100000001);
    expect(state.midInput).toBe('100000001');
    expect(state.error).toBeNull();
  });

  it('FOLDERS_OK moves to selectFolder; FOLDERS_FAIL moves to error', () => {
    const loading = reducer(createInitialState(), { type: 'SUBMIT_MID', mid: 1 });
    const ok = reducer(loading, { type: 'FOLDERS_OK', folders: [folder], session: 'tok' });
    expect(ok.step).toBe('selectFolder');
    expect(ok.folders).toEqual([folder]);
    expect(ok.session).toBe('tok');
    const fail = reducer(loading, { type: 'FOLDERS_FAIL', message: '风控' });
    expect(fail.step).toBe('error');
    expect(fail.error).toBe('风控');
  });

  it('SELECT_FOLDER records mediaId/title and starts loading the video list', () => {
    const state = reducer(
      { ...createInitialState(), folders: [folder], summary, error: 'old' },
      { type: 'SELECT_FOLDER', folder },
    );
    expect(state.step).toBe('loading');
    expect(state.mediaId).toBe(900000001);
    expect(state.folderTitle).toBe('示例UP主');
    expect(state.summary).toBeNull();
    expect(state.error).toBeNull();
  });

  it('SUBMIT_FAVID skips the folder list, keeps the forwarded mid and starts loading', () => {
    const state = reducer(
      {
        ...createInitialState(),
        midInput: '100000001',
        favIdInput: 'https://www.bilibili.com/medialist/detail/ml900000001',
      },
      { type: 'SUBMIT_FAVID', mediaId: 900000001, mid: 28802351 },
    );
    expect(state.step).toBe('loading');
    expect(state.mediaId).toBe(900000001);
    expect(state.mid).toBe(28802351);
    expect(state.midInput).toBe('28802351');
    expect(state.favIdInput).toBe('900000001');
    expect(state.folderTitle).toBe('');
  });

  it('SUBMIT_FAVID defaults the mid to null and normalizes a bare numeric id', () => {
    const state = reducer(
      {
        ...createInitialState({ mid: '100000001' }),
        favIdInput: '  900000001  ',
      },
      { type: 'SUBMIT_FAVID', mediaId: 900000001 },
    );
    expect(state.mid).toBeNull();
    expect(state.midInput).toBe('100000001');
    expect(state.favIdInput).toBe('900000001');
  });
});

describe('reducer — statistics flow', () => {
  const loading = reducer(createInitialState(), { type: 'SUBMIT_FAVID', mediaId: 900000001 });

  it('START clears the previous run and reports page progress', () => {
    const dirty = { ...loading, medias, partGroups: groups, summary, error: 'old' };
    const started = reducer(dirty, { type: 'START' });
    expect(started.step).toBe('loading');
    expect(started.medias).toEqual([]);
    expect(started.partGroups).toEqual([]);
    expect(started.selection).toEqual({});
    expect(started.summary).toBeNull();
    expect(started.error).toBeNull();
    expect(started.progress).toEqual({ phase: 'pages', loaded: 0 });
  });

  it('MEDIA_LIST_OK stores the fetched list and session', () => {
    const state = reducer(loading, {
      type: 'MEDIA_LIST_OK',
      medias,
      folderTitle: '示例UP主',
      truncated: true,
      session: 'tok',
    });
    expect(state.medias).toEqual(medias);
    expect(state.folderTitle).toBe('示例UP主');
    expect(state.truncated).toBe(true);
    expect(state.session).toBe('tok');
    expect(state.step).toBe('loading');
  });

  it('MEDIA_LIST_OK keeps the folder title when the list has none', () => {
    const withTitle = reducer(createInitialState(), { type: 'SELECT_FOLDER', folder });
    const state = reducer(withTitle, {
      type: 'MEDIA_LIST_OK',
      medias,
      folderTitle: '',
      truncated: false,
    });
    expect(state.folderTitle).toBe('示例UP主');
  });

  it('PARTS_READY opens the part selection with every valid part ticked', () => {
    const listed = reducer(loading, {
      type: 'MEDIA_LIST_OK',
      medias,
      folderTitle: '示例UP主',
      truncated: false,
      session: 'tok',
    });
    const state = reducer(listed, { type: 'PARTS_READY', groups, session: 'tok2' });
    expect(state.step).toBe('selectParts');
    expect(state.partGroups).toEqual(groups);
    expect(state.selection).toEqual({ 'BV1pBxjeGEPb#1': true, 'BV1pBxjeGEPb#2': true });
    expect(state.session).toBe('tok2');
  });

  it('TOGGLE_PART / SET_GROUP_SELECTION / SET_ALL_SELECTION only touch the selection', () => {
    const selecting = reducer(loading, { type: 'PARTS_READY', groups });
    const off = reducer(selecting, { type: 'TOGGLE_PART', key: 'BV1pBxjeGEPb#1', checked: false });
    expect(off.selection).toEqual({ 'BV1pBxjeGEPb#1': false, 'BV1pBxjeGEPb#2': true });
    expect(off.step).toBe('selectParts');

    const groupOff = reducer(selecting, {
      type: 'SET_GROUP_SELECTION',
      groupKey: 'BV1pBxjeGEPb',
      checked: false,
    });
    expect(groupOff.selection).toEqual({ 'BV1pBxjeGEPb#1': false, 'BV1pBxjeGEPb#2': false });

    const allOn = reducer(groupOff, { type: 'SET_ALL_SELECTION', checked: true });
    expect(allOn.selection).toEqual({ 'BV1pBxjeGEPb#1': true, 'BV1pBxjeGEPb#2': true });
  });

  it('SET_GROUP_SELECTION ignores an unknown group', () => {
    const selecting = reducer(loading, { type: 'PARTS_READY', groups });
    expect(reducer(selecting, { type: 'SET_GROUP_SELECTION', groupKey: 'nope', checked: false })).toBe(
      selecting,
    );
  });

  it('PROGRESS → SUMMARY_OK → result', () => {
    const started = reducer(loading, { type: 'START' });
    const progressed = reducer(started, { type: 'PROGRESS', progress: { phase: 'parts', loaded: 2, total: 3 } });
    expect(progressed.progress).toEqual({ phase: 'parts', loaded: 2, total: 3 });
    const result = reducer(progressed, { type: 'SUMMARY_OK', summary });
    expect(result.step).toBe('result');
    expect(result.summary).toEqual(summary);
    expect(result.progress).toBeNull();
  });

  it('SUMMARY_FAIL moves to error with a friendly message', () => {
    const started = { ...createInitialState(), step: 'loading' as const };
    const error = reducer(started, { type: 'SUMMARY_FAIL', message: '网络异常' });
    expect(error.step).toBe('error');
    expect(error.error).toBe('网络异常');
    expect(error.progress).toBeNull();
  });

  it('BACK_TO_SELECTION returns from the result to the part selection, keeping the ticks', () => {
    const selecting = reducer(loading, { type: 'PARTS_READY', groups });
    const ticked = reducer(selecting, { type: 'TOGGLE_PART', key: 'BV1pBxjeGEPb#2', checked: false });
    const result = reducer(ticked, { type: 'SUMMARY_OK', summary });
    const back = reducer(result, { type: 'BACK_TO_SELECTION' });
    expect(back.step).toBe('selectParts');
    expect(back.summary).toBeNull();
    expect(back.selection).toEqual({ 'BV1pBxjeGEPb#1': true, 'BV1pBxjeGEPb#2': false });
  });

  it('BACK_TO_SELECTION is a no-op when the folder has no multi-part video', () => {
    const result = { ...createInitialState(), step: 'result' as const, summary };
    expect(reducer(result, { type: 'BACK_TO_SELECTION' })).toBe(result);
  });

  it('BACK_TO_INPUT clears the selection but keeps typed inputs', () => {
    const state = {
      ...createInitialState({ mid: '100000001' }),
      step: 'result' as const,
      mediaId: 900000001,
      folderTitle: '示例UP主',
      folders: [folder],
      medias,
      partGroups: groups,
      selection: { 'BV1pBxjeGEPb#1': true },
      summary,
    };
    const back = reducer(state, { type: 'BACK_TO_INPUT' });
    expect(back.step).toBe('input');
    expect(back.mediaId).toBeNull();
    expect(back.folders).toEqual([]);
    expect(back.medias).toEqual([]);
    expect(back.partGroups).toEqual([]);
    expect(back.selection).toEqual({});
    expect(back.summary).toBeNull();
    expect(back.session).toBeNull();
    expect(back.progress).toBeNull();
    expect(back.midInput).toBe('100000001');
  });

  it('RESET returns a clean initial state', () => {
    const dirty = { ...createInitialState(), step: 'result' as const, summary, mediaId: 1 };
    const reset = reducer(dirty, { type: 'RESET' });
    expect(reset.step).toBe('input');
    expect(reset.summary).toBeNull();
    expect(reset.mediaId).toBeNull();
    expect(reset.partGroups).toEqual([]);
  });
});
