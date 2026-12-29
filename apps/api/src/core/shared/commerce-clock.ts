import { AsyncLocalStorage } from 'node:async_hooks';

const offsetByExecution = new AsyncLocalStorage<number>();

export function commerceClockOffsetMs(): number {
  const offset = offsetByExecution.getStore();
  if (offset !== undefined && process.env.NODE_ENV !== 'test') throw new Error('Commerce clock controls are only permitted in tests');
  return offset ?? 0;
}

export function withCommerceTestClock<T>(enabled: boolean, offsetMs: number, run: () => T): T {
  if (!enabled || process.env.NODE_ENV !== 'test' || !Number.isSafeInteger(offsetMs)) throw new Error('Commerce clock requires an explicit test switch');
  return offsetByExecution.run(offsetMs, run);
}
