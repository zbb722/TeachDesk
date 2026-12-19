// Lightweight dev-only frontend performance instrumentation.
// Enabled only when localStorage['teachdesk.perf'] === '1' or URL contains ?perf=1.
// Never logs API keys, screenshots, raw AX trees, or private titles.
export type PerfRecord = {
  ts: number
  span: string
  ms: number
  meta?: Record<string, string | number | boolean>
}

export function perfEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return false
    return (
      localStorage.getItem('teachdesk.perf') === '1' ||
      new URLSearchParams(window.location.search).get('perf') === '1'
    )
  } catch {
    return false
  }
}

export function startPerf(span: string) {
  if (!perfEnabled()) return (_meta?: Record<string, string | number | boolean>) => {}
  const t0 = performance.now()
  return (meta?: Record<string, string | number | boolean>) => {
    const rec: PerfRecord = {
      ts: Date.now(),
      span,
      ms: Math.round((performance.now() - t0) * 100) / 100,
      ...(meta ? { meta } : {}),
    }
    console.info('[TEACHDESK_PERF]', JSON.stringify(rec))
  }
}
