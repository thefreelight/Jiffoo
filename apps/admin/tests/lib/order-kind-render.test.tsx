import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { getMessages } from 'shared/src/i18n';
import { I18nProvider } from 'shared/src/i18n/react';

// Where an order's kind shows on the overview: the mark of a gift or a test on
// an order's row, and the line under the sales figure that says what it leaves
// out. Rendered on the server in 简体中文 and in English, off the dictionary.
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
  };
});

import { OverviewStatCard } from '@/components/dashboard/overview/stat-cards';
import { RecentOrdersCard, type RecentOrderRow } from '@/components/dashboard/overview/recent-orders-card';
import { OrderKindBadge } from '@/components/orders/OrderKindBadge';
import { Gift } from 'lucide-react';

const html = (node: React.ReactNode, locale: 'zh-Hans' | 'en') =>
  renderToString(<I18nProvider locale={locale} messages={getMessages(locale, 'tenant')}>{node}</I18nProvider>);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** Reads a line the way the pages do — by its key, in the given language, and the fallback where the dictionary has none. */
const translatorOf = (locale: 'zh-Hans' | 'en') => {
  const lines = new Map<string, string>();
  const walk = (value: unknown, prefix: string) => {
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      const full = prefix ? `${prefix}.${key}` : key;
      if (inner && typeof inner === 'object') walk(inner, full);
      else lines.set(full, String(inner));
    }
  };
  walk(getMessages(locale, 'tenant'), '');
  return (key: string, fallback: string) => lines.get(key) ?? lines.get(key.replace(/^merchant\./, '')) ?? fallback;
};
const zh = translatorOf('zh-Hans');
const en = translatorOf('en');

const row = (kind: RecentOrderRow['kind']): RecentOrderRow => ({
  id: 'ord_1', code: '#ord_1', customer: 'buyer@example.test', product: 'Card', extraItems: 0,
  amount: 50, currency: 'USD', status: 'PAID', time: '', kind,
});

describe('the mark of a gift or a test', () => {
  it('is worn by a gift and by a test, in the language of the admin', () => {
    expect(text(html(<OrderKindBadge kind="gift" getText={zh} />, 'zh-Hans'))).toBe('赠送');
    expect(text(html(<OrderKindBadge kind="test" getText={zh} />, 'zh-Hans'))).toBe('测试');
    expect(text(html(<OrderKindBadge kind="gift" getText={en} />, 'en'))).toBe('Gift');
    expect(text(html(<OrderKindBadge kind="test" getText={en} />, 'en'))).toBe('Test');
    // Without a translator the line is the one written beside the key.
    expect(text(html(<OrderKindBadge kind="gift" getText={() => 'fallback'} />, 'en'))).toBe('fallback');
  });

  it('is not worn by a sale, nor by an order a core sent without a kind', () => {
    expect(html(<OrderKindBadge kind="normal" getText={zh} />, 'zh-Hans')).toBe('');
    expect(html(<OrderKindBadge kind={null} getText={zh} />, 'zh-Hans')).toBe('');
  });

  it('sits beside the newest orders that carry it, and nowhere else', () => {
    const marked = html(<RecentOrdersCard rows={[row('gift'), row('normal'), row(undefined)]} />, 'zh-Hans');
    expect(marked.match(/data-testid="order-kind-gift"/g)).toHaveLength(1);
    expect(marked).not.toContain('order-kind-test');
    // Every row is still a row.
    expect(text(marked).match(/#ord_1/g)).toHaveLength(3);
  });
});

describe('the line under a figure that says what it leaves out', () => {
  const card = (note?: string) => html(
    <OverviewStatCard label="销售额" value="$1.00" change={null} comparisonLabel="较上期同期" icon={Gift} tone="blue" sparkGradientId="sparkBlue" note={note} />,
    'zh-Hans',
  );

  it('is there when there is something to say', () => {
    const markup = card('不含赠送和测试订单：赠送 $50.00（1 单）');
    expect(markup).toContain('data-testid="stat-note"');
    expect(text(markup)).toContain('不含赠送和测试订单：赠送 $50.00（1 单）');
  });

  it('is not there when there is nothing to say, on a core that does not split by kind', () => {
    expect(card()).not.toContain('stat-note');
    expect(card('')).not.toContain('stat-note');
  });
});
