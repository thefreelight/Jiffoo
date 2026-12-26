import React from 'react';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, it, vi, expect } from 'vitest';
import { SupportChat as Main } from '@shop-themes/bokmoo/src/components/SupportChat';
import { SupportChat as Travel } from '@shop-themes/esim/src/components/SupportChat';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
for (const Chat of [Main, Travel]) {
  it('offers explicit opt in and acknowledges only the visible focused agent message', async () => {
    let observe = (_visible: boolean) => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(fn: (items: unknown[]) => void) {
          observe = (visible) => fn([{ isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
        }
        observe() {}
        disconnect() {}
      }
    );
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const actions: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.action) actions.push(body);
      const data = url.endsWith('config')
        ? { enabled: true, channels: [], chat: { enabled: true, followUp: true, welcomeMessage: 'hello' } }
        : url.includes('history')
        ? {
            conversationId: 'thread_123',
            handoff: true,
            subscribed: false,
            messages: [{ id: 'reply_123', sender: 'agent', role: 'assistant', content: 'answer' }],
          }
        : url.endsWith('profile')
        ? { email: 'user@example.test' }
        : { subscribed: body.action === 'subscribe' };
      return { ok: true, json: async () => ({ success: true, data }) };
    });
    render(<Chat locale="zh-Hans" />);
    fireEvent.click(await screen.findByLabelText('联系客服'));
    await screen.findByText('answer');
    await screen.findByDisplayValue('user@example.test');
    observe(true);
    expect(actions).toHaveLength(0);
    focus.mockReturnValue(true);
    observe(false);
    expect(actions).toHaveLength(0);
    observe(true);
    await waitFor(() => expect(actions[0]).toMatchObject({ action: 'read', messageId: 'reply_123' }));
    fireEvent.click(screen.getByText('回复时通知我'));
    await screen.findByText('关闭提醒');
    expect(actions[1]).toMatchObject({ email: 'user@example.test', action: 'subscribe', consent: true });
    fireEvent.click(screen.getByText('关闭提醒'));
    await screen.findByText('回复时通知我');
    expect(actions[2]).toMatchObject({ action: 'unsubscribe' });
  });
}
