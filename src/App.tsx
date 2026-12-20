import { useEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import { createInitialState, reducer, type Folder } from './reducer';
import {
  clearRiskBlockedUntil,
  loadCachedFolders,
  loadRiskBlockedUntil,
  loadValues,
  saveCachedFolders,
  saveRiskBlockedUntil,
  saveValues,
} from './storage';
import { resolveSubmission } from './input';
import { acquireTicket, getFolders, isRiskControlError, RISK_LIMIT_MESSAGE } from './api';
import { collectSummary } from './collect-summary';
import { sourceLabel } from './format';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : '请求失败，请稍后重试';

export default function App() {
  const [state, dispatch] = useReducer(reducer, undefined, () =>
    createInitialState({ ...loadValues(), riskBlockedUntil: loadRiskBlockedUntil() }),
  );
  const [fieldError, setFieldError] = useState<string | null>(null);
  const runIdRef = useRef(0);
  const isRiskBlocked = state.riskBlockedUntil !== null && state.riskBlockedUntil > Date.now();

  // Pre-fetch the visit ticket cookie and sync global risk-control status.
  useEffect(() => {
    acquireTicket()
      .then((res) => {
        if (res.riskBlocked) {
          const until = Date.now() + (res.riskRetryAfter && res.riskRetryAfter > 0 ? res.riskRetryAfter * 1000 : 10 * 60 * 1000);
          saveRiskBlockedUntil(until);
          dispatch({ type: 'SET_RISK_BLOCKED', until });
        }
      })
      .catch(() => undefined);
  }, []);

  // Automatically unlock the UI when the 10-minute cooldown expires.
  useEffect(() => {
    if (state.riskBlockedUntil === null) return undefined;
    const remaining = state.riskBlockedUntil - Date.now();
    if (remaining <= 0) {
      clearRiskBlockedUntil();
      dispatch({ type: 'SET_RISK_BLOCKED', until: null });
      return undefined;
    }
    const timer = setTimeout(() => {
      clearRiskBlockedUntil();
      dispatch({ type: 'SET_RISK_BLOCKED', until: null });
    }, remaining);
    return () => clearTimeout(timer);
  }, [state.riskBlockedUntil]);

  // Persist mid / folder id / the multi-part toggle so returning users are
  // prefilled. Best-effort: storage.ts swallows private-mode errors.
  useEffect(() => {
    saveValues({
      mid: state.midInput.trim() || undefined,
      mediaId: state.favIdInput.trim() || undefined,
      allParts: state.allParts,
    });
  }, [state.midInput, state.favIdInput, state.allParts]);

  function changeMode(mode: 'mid' | 'favId') {
    setFieldError(null);
    dispatch({ type: 'SET_MODE', mode });
  }

  async function submitMid(event: FormEvent) {
    event.preventDefault();
    if (isRiskBlocked) return;
    const submission = resolveSubmission(state.midInput, 'mid');
    if (!submission.ok) {
      setFieldError(submission.message);
      return;
    }
    setFieldError(null);
    saveValues({ mid: submission.normalized });
    dispatch({ type: 'SUBMIT_MID', mid: submission.mid });

    const cached = loadCachedFolders(submission.mid);
    if (cached !== null) {
      if (cached.length === 0) {
        dispatch({ type: 'FOLDERS_FAIL', message: '该用户没有公开收藏夹' });
        return;
      }
      dispatch({ type: 'FOLDERS_OK', folders: cached, session: state.session });
      return;
    }

    try {
      const { folders, session } = await getFolders(submission.mid);
      if (folders.length === 0) {
        dispatch({ type: 'FOLDERS_FAIL', message: '该用户没有公开收藏夹' });
        return;
      }
      saveCachedFolders(submission.mid, folders);
      dispatch({ type: 'FOLDERS_OK', folders, session });
    } catch (error) {
      if (isRiskControlError(error)) {
        dispatch({ type: 'SET_RISK_BLOCKED', until: error.blockedUntil });
      }
      dispatch({ type: 'FOLDERS_FAIL', message: messageOf(error) });
    }
  }

  async function submitFavId(event: FormEvent) {
    event.preventDefault();
    const submission = resolveSubmission(state.favIdInput, 'favId');
    if (!submission.ok) {
      setFieldError(submission.message);
      return;
    }
    setFieldError(null);
    saveValues({
      mediaId: submission.normalized,
      mid: submission.mid === null ? undefined : String(submission.mid),
    });
    dispatch({ type: 'SUBMIT_FAVID', mediaId: submission.mediaId, mid: submission.mid });
  }

  function selectFolder(folder: Folder) {
    saveValues({ mediaId: String(folder.mediaId) });
    dispatch({ type: 'SELECT_FOLDER', folder });
  }

  async function start() {
    if (state.mediaId === null || isRiskBlocked) return;
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    dispatch({ type: 'START' });
    try {
      const summary = await collectSummary(
        {
          mediaId: state.mediaId,
          allParts: state.allParts,
          mid: state.mid,
          session: state.session,
        },
        {
          onProgress: (progress) => {
            if (runIdRef.current !== runId) return;
            dispatch({ type: 'PROGRESS', progress });
          },
        },
      );
      if (runIdRef.current !== runId) return;
      dispatch({ type: 'SUMMARY_OK', summary });
    } catch (error) {
      if (runIdRef.current !== runId) return;
      if (isRiskControlError(error)) {
        dispatch({ type: 'SET_RISK_BLOCKED', until: error.blockedUntil });
      }
      dispatch({ type: 'SUMMARY_FAIL', message: messageOf(error) });
    }
  }

  function abandonInFlight() {
    runIdRef.current += 1;
  }

  const isMid = state.mode === 'mid';
  const inputValue = isMid ? state.midInput : state.favIdInput;

  return (
    <div className="app">
      <header className="app-header">
        <span className="logo">⏱</span>
        <h1>B 站收藏夹时长</h1>
        <p>统计指定<strong>公开</strong>收藏夹内视频的<strong>总时长</strong></p>
      </header>

      <main>
        {isRiskBlocked && (
          <section className="risk-banner" role="alert">
            {RISK_LIMIT_MESSAGE}
          </section>
        )}

        {state.step === 'input' && (
          <section className="card">
            <div className="segmented" role="tablist" aria-label="输入方式">
              <button
                type="button"
                role="tab"
                aria-selected={isMid}
                className={isMid ? 'active' : ''}
                onClick={() => changeMode('mid')}
              >
                按用户
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isMid}
                className={!isMid ? 'active' : ''}
                onClick={() => changeMode('favId')}
              >
                按收藏夹
              </button>
            </div>

            <form onSubmit={isMid ? submitMid : submitFavId}>
              <input
                id="main-input"
                aria-label={isMid ? '用户 UID 或空间链接' : '收藏夹 ID 或链接'}
                type="text"
                autoComplete="off"
                placeholder={
                  isMid
                    ? '可填入用户个人空间链接或用户 UID'
                    : '可填入收藏夹链接或收藏夹 ID'
                }
                value={inputValue}
                onChange={(event) =>
                  dispatch(
                    isMid
                      ? { type: 'SET_MID_INPUT', value: event.target.value }
                      : { type: 'SET_FAVID_INPUT', value: event.target.value },
                  )
                }
              />
              {fieldError && <p className="field-error">{fieldError}</p>}
              <p className="hint">
                {isMid
                  ? '可填入用户个人空间链接或用户 UID。输入会被记住，下次自动填充。'
                  : '可填入收藏夹链接或收藏夹 ID。'}
              </p>
              <button className="primary" type="submit" disabled={isRiskBlocked}>
                {isMid ? '查询收藏夹' : '下一步'}
              </button>
            </form>
          </section>
        )}

        {state.step === 'loadingFolders' && (
          <section className="card center">
            <div className="spinner" />
            <p>正在拉取公开收藏夹…</p>
          </section>
        )}

        {state.step === 'selectFolder' && (
          <section className="card">
            <h2>选择收藏夹</h2>
            <p className="hint">共 {state.folders.length} 个公开收藏夹</p>
            <ul className="folder-list">
              {state.folders.map((folder) => (
                <li key={folder.mediaId}>
                  <button type="button" className="folder" onClick={() => selectFolder(folder)}>
                    <span className="folder-title">{folder.title || `收藏夹 ${folder.mediaId}`}</span>
                    <span className="folder-count">{folder.mediaCount} 个视频</span>
                  </button>
                </li>
              ))}
            </ul>
            <button
              className="ghost"
              type="button"
              onClick={() => {
                abandonInFlight();
                dispatch({ type: 'BACK_TO_INPUT' });
              }}
            >
              重新输入
            </button>
          </section>
        )}

        {state.step === 'config' && (
          <section className="card">
            <h2>统计设置</h2>
            <p className="hint">
              {state.folderTitle ? `收藏夹：${state.folderTitle}` : `收藏夹 id：${state.mediaId}`}
            </p>
            <label className="toggle" htmlFor="all-parts">
              <input
                id="all-parts"
                type="checkbox"
                checked={state.allParts}
                onChange={() => dispatch({ type: 'TOGGLE_ALL_PARTS' })}
              />
              <span>
                <strong>统计多 P 时长</strong>
                <small>关闭时，多 P 视频只计入第 1P 的时长</small>
              </span>
            </label>
            <button className="primary" type="button" onClick={start} disabled={isRiskBlocked}>
              开始统计
            </button>
            <button
              className="ghost"
              type="button"
              onClick={() => {
                abandonInFlight();
                dispatch({ type: 'BACK_TO_INPUT' });
              }}
            >
              更换收藏夹
            </button>
          </section>
        )}

        {state.step === 'loading' && (
          <section className="card center">
            <div className="spinner" />
            <p>
              {state.progress?.phase === 'parts'
                ? `正在查询多 P 时长（${state.progress.loaded}/${state.progress.total ?? 0}）…`
                : `已读取 ${state.progress?.loaded ?? 0} 条…`}
            </p>
          </section>
        )}

        {state.step === 'error' && (
          <section className="card center">
            <span className="error-icon">!</span>
            <h2>统计失败</h2>
            <p className="error-text">{state.error}</p>
            <button
              className="primary"
              type="button"
              onClick={() => {
                abandonInFlight();
                dispatch({ type: state.mediaId === null ? 'BACK_TO_INPUT' : 'BACK_TO_CONFIG' });
              }}
            >
              返回修改
            </button>
            <button
              className="ghost"
              type="button"
              onClick={() => {
                abandonInFlight();
                dispatch({ type: 'BACK_TO_INPUT' });
              }}
            >
              重新输入
            </button>
          </section>
        )}

        {state.step === 'result' && state.summary && (
          <ResultView
            summary={state.summary}
            mediaId={state.mediaId}
            disabled={isRiskBlocked}
            onRetry={start}
            onChange={() => {
              abandonInFlight();
              dispatch({ type: 'BACK_TO_INPUT' });
            }}
          />
        )}
      </main>

      <footer className="app-footer">
        <span>数据来自 B 站公开接口 · 匿名只读</span>
        <span>
          本工具由{' '}
          <a href="https://www.xxmfans.cn/home" target="_blank" rel="noopener noreferrer">
            咻咻满 reaction 数据站
          </a>{' '}
          免费提供
        </span>
      </footer>
    </div>
  );
}

function ResultView({
  summary,
  mediaId,
  disabled,
  onRetry,
  onChange,
}: {
  summary: NonNullable<ReturnType<typeof createInitialState>['summary']>;
  mediaId: number | null;
  disabled: boolean;
  onRetry: () => void;
  onChange: () => void;
}) {
  return (
    <>
      <section className="card">
        <h2 className="result-title">{summary.folderTitle || `收藏夹 ${mediaId ?? summary.mediaId}`}</h2>
        <div className="stat-grid">
          <div className="stat">
            <span className="stat-label">视频数量</span>
            <strong className="stat-value">{summary.videoCount}</strong>
            <span className="stat-unit">个</span>
          </div>
          <div className="stat">
            <span className="stat-label">总时长</span>
            <strong className="stat-value">{summary.durationText}</strong>
            <span className="stat-unit">时:分:秒</span>
          </div>
        </div>
        <p className="hint">
          已计入 {summary.countedCount} 条
          {summary.skippedCount > 0 ? ` · 跳过 ${summary.skippedCount} 条` : ''}
          {summary.partial ? ' · 结果不完整' : ''}
        </p>
        {summary.warnings.map((warning) => (
          <p className="warning" key={warning}>
            ⚠ {warning}
          </p>
        ))}
      </section>

      <section className="card">
        <details open={summary.items.length <= 30}>
          <summary className="details-title">视频明细（{summary.items.length}）</summary>
          <ul className="item-list">
            {summary.items.map((item, index) => (
              <li key={`${item.bvid || item.id || index}-${index}`} className={item.skipped ? 'skipped' : ''}>
                <div className="item-head">
                  <span className="item-title">{item.title || item.bvid || `视频 ${index + 1}`}</span>
                  <span className="item-duration">{item.skipped ? '—' : item.durationText}</span>
                </div>
                <div className="item-meta">
                  <span>{item.bvid}</span>
                  <span>{item.partCount} P</span>
                  <span className={`tag tag-${item.source}`}>{sourceLabel(item.source)}</span>
                </div>
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section className="card actions">
        <button className="primary" type="button" onClick={onRetry} disabled={disabled}>
          重新统计
        </button>
        <button className="ghost" type="button" onClick={onChange}>
          更换收藏夹
        </button>
      </section>
    </>
  );
}
