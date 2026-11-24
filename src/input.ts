import { parseMidInput, parseMediaIdInput } from '../shared/parse-bili-input.js';
import type { Mode } from './reducer';

export type MidSubmission =
  | { ok: true; mode: 'mid'; mid: number; normalized: string }
  | { ok: false; message: string };

export type FavSubmission =
  | { ok: true; mode: 'favId'; mediaId: number; mid: number | null; normalized: string }
  | { ok: false; message: string };

export type Submission = MidSubmission | FavSubmission;

/**
 * Turn first-screen text into a dispatchable decision. Numeric ids and pasted
 * Bilibili links are both accepted; `normalized` is always a plain numeric
 * string so localStorage keeps its existing "digits only" contract.
 * Each mode only accepts its own kind of link: mid takes a personal-space
 * link, favId takes a favlist / medialist link.
 */
export function resolveSubmission(raw: string, mode: 'mid'): MidSubmission;
export function resolveSubmission(raw: string, mode: 'favId'): FavSubmission;
export function resolveSubmission(raw: string, mode: Mode): Submission;
export function resolveSubmission(raw: string, mode: Mode): Submission {
  if (mode === 'mid') {
    const mid = parseMidInput(raw);
    if (mid === null) {
      return { ok: false, message: '请输入有效的 mid（数字或用户个人空间链接）' };
    }
    return { ok: true, mode: 'mid', mid, normalized: String(mid) };
  }

  const parsed = parseMediaIdInput(raw);
  if (parsed === null) {
    return { ok: false, message: '请输入有效的收藏夹 id（数字或收藏夹链接）' };
  }
  return {
    ok: true,
    mode: 'favId',
    mediaId: parsed.mediaId,
    mid: parsed.mid,
    normalized: String(parsed.mediaId),
  };
}
