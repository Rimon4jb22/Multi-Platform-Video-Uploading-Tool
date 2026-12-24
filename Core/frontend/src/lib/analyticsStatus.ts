export function metricsSyncLabel(status: string): string {
  switch (status) {
    case 'ok':
      return 'Metrics synced';
    case 'partial':
      return 'Metrics partially synced';
    case 'scope_limited':
      return 'Metrics scope limited';
    case 'error':
      return 'Metrics sync error';
    case 'pending':
      return 'Metrics not synced';
    default:
      return 'Metrics unavailable';
  }
}
