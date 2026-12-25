/** Human-readable label for a duration source tag. */
export function sourceLabel(source: string): string {
  switch (source) {
    case 'list':
      return '全片时长';
    case 'pagelist':
      return '已选分P';
    case 'skipped':
      return '已跳过';
    default:
      return '未知';
  }
}

/** Why a video contributed no seconds. */
export function skipReasonLabel(reason: string | null): string {
  switch (reason) {
    case 'no-part-selected':
      return '未选择任何分P';
    case 'pagelist-unavailable':
      return '分P信息不可用';
    case 'missing-duration':
      return '列表时长无效';
    default:
      return reason ?? '';
  }
}
