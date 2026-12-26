import { clearTimeout, setTimeout } from 'node:timers';

type TimeoutReason = 'header_timeout' | 'body_timeout';

function phaseFailure() {
  let reject!: (reason: unknown) => void;
  const promise = new Promise<never>((_, fail) => { reject = fail; });
  // A streaming consumer can observe the abort through its fetch body instead.
  void promise.catch(() => {});
  return { promise, reject };
}

/** A server exchange owns a header window followed by a separate body window. */
export function createExchangeDeadline({ headerMs, bodyMs }: { headerMs: number; bodyMs: number }) {
  const controller = new AbortController();
  const header = phaseFailure();
  const body = phaseFailure();
  let phase: 'header' | 'body' | 'closed' = 'header';
  let timer: ReturnType<typeof setTimeout>;
  let timeoutReason: TimeoutReason | undefined;

  function release() {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timer);
  }

  function cancel(reason: unknown = new DOMException('Exchange aborted', 'AbortError')) {
    if (phase === 'closed') return;
    const failure = phase === 'header' ? header : body;
    release();
    failure.reject(reason);
    controller.abort(reason);
  }

  function expire(reason: TimeoutReason) {
    timeoutReason = reason;
    cancel(new Error(reason === 'header_timeout' ? 'Exchange header deadline expired' : 'Exchange body deadline expired'));
  }

  timer = setTimeout(() => expire('header_timeout'), headerMs);
  return {
    signal: controller.signal,
    headerFailure: header.promise,
    bodyFailure: body.promise,
    get timeoutReason() { return timeoutReason; },
    endHeader() {
      if (phase !== 'header') return;
      clearTimeout(timer);
      phase = 'body';
      timer = setTimeout(() => expire('body_timeout'), bodyMs);
    },
    cancel,
    release,
  };
}
