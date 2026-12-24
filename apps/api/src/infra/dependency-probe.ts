import { performance } from 'node:perf_hooks';

export type DependencyResult = { status: 'ok' | 'error'; latency_ms: number; error?: string };

// Keep at most one real operation in flight, even after the probe response times out.
export function dependencyProbe(check: () => Promise<boolean>, budgetMs: number) {
  let pending: Promise<boolean> | undefined;
  let response: Promise<DependencyResult> | undefined;
  return (): Promise<DependencyResult> => {
    if (response) return response;
    if (pending) return Promise.resolve({ status: 'error', latency_ms: 0, error: 'Probe still pending' });
    const started = performance.now();
    pending = Promise.resolve().then(check).catch(() => false).finally(() => { pending = undefined; });
    let timer: NodeJS.Timeout | undefined;
    response = Promise.race([
      pending.then(ok => ({ status: ok ? 'ok' as const : 'error' as const, latency_ms: Math.round(performance.now() - started), ...(ok ? {} : { error: 'Dependency unavailable' }) })),
      new Promise<DependencyResult>(resolve => {
        timer = setTimeout(() => resolve({ status: 'error', latency_ms: Math.round(performance.now() - started), error: 'Probe timed out' }), budgetMs);
        timer.unref();
      }),
    ]).finally(() => { clearTimeout(timer); response = undefined; });
    return response;
  };
}
