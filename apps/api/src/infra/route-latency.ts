const boundsMs = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000] as const;
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const maxSeries = 512;
type Series = { method: string; route: string; statusClass: string; count: number; sumMs: number; counts: number[] };

export function createRouteLatencyRecorder() {
  const series = new Map<string, Series>();
  return {
    record(method: string, routeTemplate: string | undefined, status: number, durationMs: number) {
      const safeMethod = methods.has(method) ? method : 'other';
      const route = routeTemplate || 'unmatched';
      const statusClass = status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other';
      const key = `${safeMethod} ${route} ${statusClass}`;
      let row = series.get(key);
      if (!row) {
        const overflow = series.size >= maxSeries;
        row = overflow ? series.get('overflow') : undefined;
        if (!row) {
          row = { method: overflow ? 'other' : safeMethod, route: overflow ? 'overflow' : route,
            statusClass: overflow ? 'other' : statusClass, count: 0, sumMs: 0, counts: Array<number>(boundsMs.length + 1).fill(0) };
          series.set(overflow ? 'overflow' : key, row);
        }
      }
      const bucket = boundsMs.findIndex(bound => durationMs <= bound);
      row.counts[bucket < 0 ? boundsMs.length : bucket]++;
      row.count++;
      row.sumMs += durationMs;
    },
    drain() {
      const rows = Array.from(series.values(), row => ({ ...row, sumMs: Math.round(row.sumMs) }));
      series.clear();
      return { boundsMs, rows };
    },
  };
}
