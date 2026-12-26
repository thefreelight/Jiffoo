import timers from 'node:timers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createExchangeDeadline } from 'shared/src/proxy/exchange-deadline';

describe('server exchange deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(timers, 'setTimeout').mockImplementation(globalThis.setTimeout);
    vi.spyOn(timers, 'clearTimeout').mockImplementation(globalThis.clearTimeout);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('expires only the header phase when no headers arrive', async () => {
    const deadline = createExchangeDeadline({ headerMs: 20, bodyMs: 50 });
    const failure = deadline.headerFailure.catch((error: unknown) => error);
    vi.advanceTimersByTime(20);
    expect(deadline.signal.aborted).toBe(true);
    expect(await failure).toBe(deadline.signal.reason);
    expect(deadline.timeoutReason).toBe('header_timeout');
    deadline.endHeader();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts a fresh body window once and expires at its own deadline', async () => {
    const deadline = createExchangeDeadline({ headerMs: 20, bodyMs: 50 });
    vi.advanceTimersByTime(15);
    deadline.endHeader();
    vi.advanceTimersByTime(49);
    deadline.endHeader();
    expect(deadline.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(1);
    const failure = deadline.bodyFailure.catch((error: unknown) => error);
    vi.advanceTimersByTime(1);
    expect(await failure).toBe(deadline.signal.reason);
    expect(deadline.timeoutReason).toBe('body_timeout');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['header', 'body'] as const)('cancels the active %s phase with the original reason', async (phase) => {
    const deadline = createExchangeDeadline({ headerMs: 20, bodyMs: 50 });
    if (phase === 'body') deadline.endHeader();
    const failure = (phase === 'header' ? deadline.headerFailure : deadline.bodyFailure).catch((error: unknown) => error);
    const reason = new Error('Consumer disconnected');
    deadline.cancel(reason);
    deadline.cancel(new Error('Duplicate cancellation'));
    deadline.release();
    expect(await failure).toBe(reason);
    expect(deadline.signal.reason).toBe(reason);
    expect(deadline.timeoutReason).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases a completed exchange without aborting it', () => {
    const deadline = createExchangeDeadline({ headerMs: 20, bodyMs: 50 });
    deadline.endHeader();
    deadline.release();
    deadline.release();
    deadline.endHeader();
    vi.advanceTimersByTime(100);
    expect(deadline.signal.aborted).toBe(false);
    expect(deadline.timeoutReason).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
