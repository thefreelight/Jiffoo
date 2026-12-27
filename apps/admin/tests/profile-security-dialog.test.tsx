// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ProfileSecurityCard } from '../components/profile/ProfileSecurityCard';

vi.mock('shared/src/i18n/react', () => ({ useT: () => (key: string) => key }));

it.each(['cancel', 'Escape'])('returns focus to the password trigger after %s without submitting', async close => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  const button = (scope: ParentNode, label: string) => [...scope.querySelectorAll('button')].find(element => element.textContent === label)!;
  try {
    await act(async () => root.render(<ProfileSecurityCard initialEmail="qa@example.test" isProfileLoading={false}
      isUpdatingEmail={false} isChangingPassword={false} onUpdateEmail={vi.fn()} onChangePassword={change} />));
    const trigger = button(container, 'merchant.profileView.changePassword');
    await act(async () => trigger.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => {
      if (close === 'cancel') button(dialog, 'common.actions.cancel').click();
      else dialog.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(change).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
