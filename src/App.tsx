import { useEffect, useReducer, useRef, useState, type FormEvent } from 'react';
import { createInitialState, reducer, type Folder, type SummaryItem } from './reducer';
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
import { collectMediaList, collectPartGroups, type CollectProgress } from './collect';
import {
  groupTotals,
  multiPartMedias,
  partKey,
  selectionTotals,
  summarizeSelection,
  type PartGroup,
  type PartSelection,
} from './part-selection';
import { skipReasonLabel, sourceLabel } from './format';
import { formatHMS } from '../shared/duration.js';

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

  // Persist mid / folder id so returning users are prefilled. Best-effort:
  // storage.ts swallows private-mode errors.
  useEffect(() => {
    saveValues({
      mid: state.midInput.trim() || undefined,
      mediaId: state.favIdInput.trim() || undefined,
    });
  }, [state.midInput, state.favIdInput]);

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

  function submitFavId(event: FormEvent) {
    event.preventDefault();
    if (isRiskBlocked) return;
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
    void run(submission.mediaId, submission.mid);
  }

  function selectFolder(folder: Folder) {
    saveValues({ mediaId: String(folder.mediaId) });
    dispatch({ type: 'SELECT_FOLDER', folder });
    void run(folder.mediaId, state.mid);
  }

  /**
   * One statistic run: read the folder list, then — only when the folder holds
   * multi-part videos — fetch their part lists so the user can choose. The
   * final statistic is computed after the user confirms the selection.
   */
  async function run(mediaId: number, mid: number | null) {
    if (isRiskBlocked) return;
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    dispatch({ type: 'START' });
    const report = (progress: CollectProgress) => {
      if (runIdRef.current !== runId) return;
      dispatch({ type: 'PROGRESS', progress });
    };
    try {
      const list = await collectMediaList(
        { mediaId, mid, session: state.session },
        { onProgress: report },
      );
      if (runIdRef.current !== runId) return;
      dispatch({
        type: 'MEDIA_LIST_OK',
        medias: list.medias,
        folderTitle: list.folderTitle,
        truncated: list.truncated,
        session: list.session,
      });

      if (multiPartMedias(list.medias).length === 0) {
        dispatch({
          type: 'SUMMARY_OK',
          summary: summarizeSelection({
            medias: list.medias,
            folderTitle: list.folderTitle,
            mediaId,
            partial: list.truncated,
          }),
        });
        return;
      }

      const parts = await collectPartGroups(
        { medias: list.medias, mid, session: list.session },
        { onProgress: report },
      );
      if (runIdRef.current !== runId) return;
      dispatch({ type: 'PARTS_READY', groups: parts.groups, session: parts.session });
    } catch (error) {
      if (runIdRef.current !== runId) return;
      if (isRiskControlError(error)) {
        dispatch({ type: 'SET_RISK_BLOCKED', until: error.blockedUntil });
      }
      dispatch({ type: 'SUMMARY_FAIL', message: messageOf(error) });
    }
  }

  function confirmSelection() {
    dispatch({
      type: 'SUMMARY_OK',
      summary: summarizeSelection({
        medias: state.medias,
        groups: state.partGroups,
        selection: state.selection,
        folderTitle: state.folderTitle,
        mediaId: state.mediaId,
        partial: state.truncated,
      }),
    });
  }

  function abandonInFlight() {
    runIdRef.current += 1;
  }

  function backToInput() {
    abandonInFlight();
    dispatch({ type: 'BACK_TO_INPUT' });
  }

  const isMid = state.mode === 'mid';
  const inputValue = isMid ? state.midInput : state.favIdInput;
  const singleCount = Math.max(0, state.medias.length - state.partGroups.length);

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
                {isMid ? '查询收藏夹' : '开始统计'}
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
            <button className="ghost" type="button" onClick={backToInput}>
              重新输入
            </button>
          </section>
        )}

        {state.step === 'loading' && (
          <section className="card center">
            <div className="spinner" />
            <p>
              {state.progress?.phase === 'parts'
                ? `正在查询分P信息（${state.progress.loaded}/${state.progress.total ?? 0}）…`
                : `正在读取收藏夹视频列表… 已读取 ${state.progress?.loaded ?? 0} 条`}
            </p>
          </section>
        )}

        {state.step === 'selectParts' && (
          <PartSelectionView
            groups={state.partGroups}
            selection={state.selection}
            singleCount={singleCount}
            folderTitle={state.folderTitle}
            mediaId={state.mediaId}
            truncated={state.truncated}
            disabled={isRiskBlocked}
            onTogglePart={(key, checked) => dispatch({ type: 'TOGGLE_PART', key, checked })}
            onToggleGroup={(groupKey, checked) =>
              dispatch({ type: 'SET_GROUP_SELECTION', groupKey, checked })
            }
            onSetAll={(checked) => dispatch({ type: 'SET_ALL_SELECTION', checked })}
            onConfirm={confirmSelection}
            onCancel={backToInput}
          />
        )}

        {state.step === 'error' && (
          <section className="card center">
            <span className="error-icon">!</span>
            <h2>统计失败</h2>
            <p className="error-text">{state.error}</p>
            {state.mediaId !== null && (
              <button
                className="primary"
                type="button"
                onClick={() => {
                  if (state.mediaId !== null) void run(state.mediaId, state.mid);
                }}
                disabled={isRiskBlocked}
              >
                重试
              </button>
            )}
            <button className="ghost" type="button" onClick={backToInput}>
              重新输入
            </button>
          </section>
        )}

        {state.step === 'result' && state.summary && (
          <ResultView
            summary={state.summary}
            mediaId={state.mediaId}
            canReselect={state.partGroups.length > 0}
            disabled={isRiskBlocked}
            onRetry={() => {
              if (state.mediaId !== null) void run(state.mediaId, state.mid);
            }}
            onReselect={() => dispatch({ type: 'BACK_TO_SELECTION' })}
            onChange={backToInput}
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

function PartSelectionView({
  groups,
  selection,
  singleCount,
  folderTitle,
  mediaId,
  truncated,
  disabled,
  onTogglePart,
  onToggleGroup,
  onSetAll,
  onConfirm,
  onCancel,
}: {
  groups: PartGroup[];
  selection: PartSelection;
  singleCount: number;
  folderTitle: string;
  mediaId: number | null;
  truncated: boolean;
  disabled: boolean;
  onTogglePart: (key: string, checked: boolean) => void;
  onToggleGroup: (groupKey: string, checked: boolean) => void;
  onSetAll: (checked: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const totals = selectionTotals(groups, selection);
  return (
    <section className="card">
      <h2>选择需要统计的分P</h2>
      <p className="hint">
        {folderTitle ? `收藏夹：${folderTitle} · ` : mediaId !== null ? `收藏夹 id：${mediaId} · ` : ''}
        共 {groups.length} 个多P视频，默认全选；另有 {singleCount} 个单P视频默认全部计入。勾选完成后点击「确认统计」。
      </p>
      {truncated && <p className="warning">⚠ 已达到分页/数量上限，收藏夹可能未读取完整。</p>}

      <div className="part-toolbar">
        <button type="button" className="chip" onClick={() => onSetAll(true)}>
          全选
        </button>
        <button type="button" className="chip" onClick={() => onSetAll(false)}>
          全不选
        </button>
        <span className="part-summary">
          已选 {totals.selected} / {totals.selectable} 个分P，合计 {formatHMS(totals.seconds)}
        </span>
      </div>

      <ul className="group-list">
        {groups.map((group) => (
          <PartGroupView
            key={group.key || group.title}
            group={group}
            selection={selection}
            onTogglePart={onTogglePart}
            onToggleGroup={onToggleGroup}
          />
        ))}
      </ul>

      <button className="primary" type="button" onClick={onConfirm} disabled={disabled}>
        确认统计
      </button>
      <button className="ghost" type="button" onClick={onCancel}>
        更换收藏夹
      </button>
    </section>
  );
}

function PartGroupView({
  group,
  selection,
  onTogglePart,
  onToggleGroup,
}: {
  group: PartGroup;
  selection: PartSelection;
  onTogglePart: (key: string, checked: boolean) => void;
  onToggleGroup: (groupKey: string, checked: boolean) => void;
}) {
  const totals = groupTotals(group, selection);
  const allSelected = totals.selectable > 0 && totals.selected === totals.selectable;
  const partial = totals.selected > 0 && totals.selected < totals.selectable;

  return (
    <li className="part-group">
      <div className="part-group-head">
        {!group.error && (
          <input
            type="checkbox"
            aria-label={`全选「${group.title}」的分P`}
            checked={allSelected}
            disabled={totals.selectable === 0}
            ref={(element) => {
              if (element) element.indeterminate = partial;
            }}
            onChange={(event) => onToggleGroup(group.key, event.target.checked)}
          />
        )}
        <span className="part-group-title">{group.title}</span>
        <span className="part-group-meta">
          {group.error
            ? `${group.partCount} P`
            : `${totals.selected}/${totals.selectable} P · ${formatHMS(totals.seconds)}`}
        </span>
      </div>

      {group.error ? (
        <p className="warning">获取分P失败：{group.error}（该视频不会计入统计）</p>
      ) : (
        <>
          <ul className="part-list">
            {group.parts.map((part) => {
              const key = partKey(group.key, part.index);
              const invalid = part.duration === null;
              return (
                <li key={key}>
                  <label className={invalid ? 'part-row invalid' : 'part-row'}>
                    <input
                      type="checkbox"
                      checked={!invalid && selection[key] === true}
                      disabled={invalid}
                      onChange={(event) => onTogglePart(key, event.target.checked)}
                    />
                    <span className="part-idx">P{part.index}</span>
                    <span className="part-title">{part.title}</span>
                    <span className="part-dur">
                      {invalid ? '时长无效' : formatHMS(part.duration as number)}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {group.parts.length !== group.partCount && (
            <p className="hint">
              提示：列表标记为 {group.partCount} P，分P接口实际返回 {group.parts.length} 个
            </p>
          )}
        </>
      )}
    </li>
  );
}

function ResultView({
  summary,
  mediaId,
  canReselect,
  disabled,
  onRetry,
  onReselect,
  onChange,
}: {
  summary: NonNullable<ReturnType<typeof createInitialState>['summary']>;
  mediaId: number | null;
  canReselect: boolean;
  disabled: boolean;
  onRetry: () => void;
  onReselect: () => void;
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
                  <span>{partMeta(item)}</span>
                  <span className={`tag tag-${item.source}`}>{sourceLabel(item.source)}</span>
                  {item.skipped && item.reason && <span>{skipReasonLabel(item.reason)}</span>}
                </div>
                {item.parts && item.parts.length > 0 && (
                  <ul className="item-parts">
                    {item.parts.map((part) => (
                      <li key={part.index}>
                        <span className="part-idx">P{part.index}</span>
                        <span className="part-title">{part.title}</span>
                        <span className="part-dur">{formatHMS(part.seconds)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section className="card actions">
        {canReselect && (
          <button className="primary" type="button" onClick={onReselect} disabled={disabled}>
            重新选择分P
          </button>
        )}
        <button className={canReselect ? 'ghost' : 'primary'} type="button" onClick={onRetry} disabled={disabled}>
          重新统计
        </button>
        <button className="ghost" type="button" onClick={onChange}>
          更换收藏夹
        </button>
      </section>
    </>
  );
}

function partMeta(item: SummaryItem): string {
  if (item.selectedPartCount !== undefined) {
    return `已选 ${item.selectedPartCount}/${item.partCount} P`;
  }
  return `${item.partCount} P`;
}
