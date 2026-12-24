export type CheckoutStageObserver = (stage: string, durationMs: number) => void;

export function timeCheckoutStage<T>(observe: CheckoutStageObserver | undefined, stage: string, work: () => Promise<T>): Promise<T> {
  if (!observe) return work();
  const start = performance.now();
  return (async () => {
    try { return await work(); }
    finally { observe(stage, performance.now() - start); }
  })();
}
