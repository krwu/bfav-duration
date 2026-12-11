import { describe, it, expect } from 'vitest';
import { createInitialState, reducer } from '../../src/reducer';
import type { Folder, Summary } from '../../src/reducer';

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

describe('createInitialState', () => {
  it('starts in the input step with allParts OFF', () => {
    const state = createInitialState();
    expect(state.step).toBe('input');
    expect(state.mode).toBe('favId');
    expect(state.allParts).toBe(false);
    expect(state.folders).toEqual([]);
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
    const state = createInitialState({ mid: '100000001', mediaId: '900000001', allParts: true });
    expect(state.mode).toBe('mid');
    expect(state.midInput).toBe('100000001');
    expect(state.favIdInput).toBe('900000001');
    expect(state.allParts).toBe(true);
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

  it('SELECT_FOLDER records mediaId/title and moves to config', () => {
    const state = reducer(
      { ...createInitialState(), folders: [folder] },
      { type: 'SELECT_FOLDER', folder },
    );
    expect(state.step).toBe('config');
    expect(state.mediaId).toBe(900000001);
    expect(state.folderTitle).toBe('示例UP主');
  });

  it('SUBMIT_FAVID skips the folder list and keeps the forwarded mid', () => {
    const state = reducer(
      {
        ...createInitialState(),
        midInput: '100000001',
        favIdInput: 'https://www.bilibili.com/medialist/detail/ml900000001',
      },
      { type: 'SUBMIT_FAVID', mediaId: 900000001, mid: 28802351 },
    );
    expect(state.step).toBe('config');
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

  it('TOGGLE_ALL_PARTS flips the flag', () => {
    const config = reducer(createInitialState(), { type: 'SUBMIT_FAVID', mediaId: 1 });
    expect(reducer(config, { type: 'TOGGLE_ALL_PARTS' }).allParts).toBe(true);
    const on = reducer(config, { type: 'TOGGLE_ALL_PARTS' });
    expect(reducer(on, { type: 'TOGGLE_ALL_PARTS' }).allParts).toBe(false);
  });
});

describe('reducer — statistics flow', () => {
  it('START → SUMMARY_OK → result', () => {
    const config = reducer(createInitialState(), { type: 'SUBMIT_FAVID', mediaId: 1 });
    const loading = reducer(config, { type: 'START' });
    expect(loading.step).toBe('loading');
    expect(loading.error).toBeNull();
    expect(loading.progress).toEqual({ phase: 'pages', loaded: 0 });
    const progressed = reducer(loading, { type: 'PROGRESS', progress: { phase: 'parts', loaded: 2, total: 3 } });
    expect(progressed.progress).toEqual({ phase: 'parts', loaded: 2, total: 3 });
    const result = reducer(progressed, { type: 'SUMMARY_OK', summary });
    expect(result.step).toBe('result');
    expect(result.summary).toEqual(summary);
    expect(result.progress).toBeNull();
  });

  it('SUMMARY_FAIL moves to error with a friendly message', () => {
    const loading = { ...createInitialState(), step: 'loading' as const };
    const error = reducer(loading, { type: 'SUMMARY_FAIL', message: '网络异常' });
    expect(error.step).toBe('error');
    expect(error.error).toBe('网络异常');
  });

  it('BACK_TO_CONFIG returns from error to config, keeping inputs', () => {
    const error = { ...createInitialState({ mid: '1' }), step: 'error' as const, error: 'x' };
    const back = reducer(error, { type: 'BACK_TO_CONFIG' });
    expect(back.step).toBe('config');
    expect(back.midInput).toBe('1');
    expect(back.error).toBeNull();
  });

  it('BACK_TO_INPUT clears the selection but keeps typed inputs', () => {
    const state = {
      ...createInitialState({ mid: '100000001' }),
      step: 'result' as const,
      mediaId: 900000001,
      folderTitle: '示例UP主',
      folders: [folder],
      summary,
    };
    const back = reducer(state, { type: 'BACK_TO_INPUT' });
    expect(back.step).toBe('input');
    expect(back.mediaId).toBeNull();
    expect(back.folders).toEqual([]);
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
    expect(reset.allParts).toBe(false);
  });
});
