/** Human-readable label for a duration source tag. */
export function sourceLabel(source: string): string {
  switch (source) {
    case 'list':
      return '全片时长';
    case 'pagelist':
      return '仅第 1P';
    case 'skipped':
      return '已跳过';
    default:
      return '未知';
  }
}
