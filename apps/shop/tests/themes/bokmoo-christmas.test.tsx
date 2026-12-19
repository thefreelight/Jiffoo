import React from 'react';
import {
  cleanup,
  render,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { Christmas } from '@shop-themes/bokmoo/src/components/Christmas';
import {
  resetSaleCachesForTests,
  useActiveSales,
} from '@shop-themes/bokmoo/src/lib/sale';

function Prices() {
  return <output>{useActiveSales('zh-Hans').length}</output>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSaleCachesForTests();
});
function setup(end = '2099-12-31T15:59:59.999Z', used: boolean | 'locked' = false) {
  let state = used === 'locked' ? 'locked' : used ? 'used' : 'available';
  const posts = vi.fn();
  const offer = {
    id: 'offer',
    slug: 'claim-christmas-2026',
    discountType: 'percent',
    discountValue: 10,
    endsAt: end,
    activeNow: true,
    requiresClaim: true,
    banner: {
      title: '圣诞礼遇',
      body: '每个账号限用一次',
      subject: '实体卡',
      cta: '立即领券',
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, options: RequestInit) => {
      if (options.method === 'POST') {
        posts();
        state = 'claimed';
      }
      const data = path.includes('/active') ? { items: [offer] } : { state };
      return { ok: true, json: async () => ({ success: true, data }) };
    })
  );
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  return {
    posts,
    view: render(
      <>
        <Christmas locale="zh-Hans" />
        <Prices />
      </>
    ),
  };
}

it('keeps partner codes out of the ticket, and unlocks pricing after a server claim', async () => {
  const { posts, view } = setup();
  fireEvent.click(await view.findByRole('button',{name:'圣诞礼遇'}));
  const dialog = view.getByRole('dialog');
  expect(dialog.textContent).toContain('9 折');
  expect(dialog.textContent).not.toMatch(/KOL|推广码|81|8\.1|推荐码/);
  expect(view.container.querySelector('output')?.textContent).toBe('0');
  fireEvent.click(view.getByText('立即领券'));
  await view.findByText('已领取，立即使用');
  await waitFor(() =>
    expect(view.container.querySelector('output')?.textContent).toBe('1')
  );
  expect(posts).toHaveBeenCalledTimes(1);
});
it('does not offer a consumed claim', async () => {
  const { view } = setup(undefined, true);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  expect(view.queryByLabelText('圣诞礼遇')).toBeNull();
  expect(view.container.querySelector('output')?.textContent).toBe('0');
});
it('rings only on interaction, throttles and mutes, expires at Shanghai midnight', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-31T15:59:50Z'));
  const start = vi.fn(),
    close = vi.fn(async () => {});
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      currentTime = 0;
      close = close;
      createOscillator() {
        return {
          frequency: { value: 0 },
          connect: () => ({ connect: vi.fn() }),
          start,
          stop: vi.fn(),
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
        };
      }
    }
  );
  const { view } = setup('2026-12-31T15:59:59.999Z');
  await act(async () => vi.advanceTimersByTimeAsync(5));
  const [mute, ball, bell] = view.getAllByLabelText('圣诞铃声');
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(ball);
  fireEvent.click(bell);
  expect(start).toHaveBeenCalledTimes(22);
  fireEvent.click(mute);
  expect(close).toHaveBeenCalled();
  fireEvent.click(ball);
  expect(start).toHaveBeenCalledTimes(22);
  fireEvent.click(view.getAllByLabelText('关闭')[0]);
  fireEvent.click(view.getByRole('button',{name:'圣诞礼遇'}));
  expect(view.getByRole('dialog')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(10001));
  expect(view.queryByLabelText('圣诞礼遇')).toBeNull();
});

it('explains an unpaid reservation and keeps it out of new cart pricing', async () => {
  const {view,posts}=setup(undefined, 'locked');
  fireEvent.click(await view.findByRole('button', {name:'圣诞礼遇'}));
  expect(view.getByRole('dialog').textContent).toContain('待付款订单已锁券');
  expect(view.getByRole('button', {name:'已锁券，查看订单'})).toBeTruthy();
  expect(view.queryByText('立即领券')).toBeNull();
  expect(view.container.querySelector('output')?.textContent).toBe('0');
  expect(posts).not.toHaveBeenCalled();
});
