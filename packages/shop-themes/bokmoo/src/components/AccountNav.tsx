import React from 'react';
import { Mail, Plane, Settings, ShoppingBag, UserRound, Users } from 'lucide-react';
import { pickCopy } from '../site';

export function AccountNav({
  locale,
  active,
  go,
  layout,
}: {
  locale?: string;
  active: 'profile' | 'orders';
  go: (path: string) => void;
  layout: 'sidebar' | 'chip';
}) {
  const navItems = [
    {
      label: pickCopy(locale, { en: 'My Account', hans: '我的账户', hant: '我的帳戶' }),
      icon: UserRound,
      active: active === 'profile',
      onClick: () => go('/profile'),
    },
    {
      label: pickCopy(locale, { en: 'Order History', hans: '订单记录', hant: '訂單紀錄' }),
      icon: ShoppingBag,
      active: active === 'orders',
      onClick: () => go('/orders'),
    },
    {
      label: pickCopy(locale, { en: 'My Trips', hans: '我的行程', hant: '我的行程' }),
      icon: Plane,
      onClick: () => go('/orders'),
    },
    {
      label: pickCopy(locale, { en: 'Travel Credits', hans: '旅游点数', hant: '旅遊點數' }),
      icon: Mail,
      onClick: () => go('/affiliate'),
    },
    {
      label: pickCopy(locale, { en: 'Affiliate Program', hans: '推广计划', hant: '推廣計劃' }),
      icon: Users,
      onClick: () => go('/affiliate'),
    },
    {
      label: pickCopy(locale, { en: 'Settings', hans: '设定', hant: '設定' }),
      icon: Settings,
      onClick: () => go('/profile/settings'),
    },
  ];

  const renderNavButton = (item: (typeof navItems)[number], layout: 'sidebar' | 'chip') => {
    const Icon = item.icon;
    const base =
      layout === 'sidebar'
        ? 'flex w-full shrink-0 items-center gap-3 rounded-[0.9rem] px-4 py-3 text-[0.92rem] font-medium transition-colors'
        : 'inline-flex shrink-0 items-center gap-2 rounded-full border px-4 py-2.5 text-[0.85rem] font-medium transition-colors';
    const tone = item.active
      ? layout === 'sidebar'
        ? 'bg-[color:color-mix(in_oklab,var(--bokmoo-gold)_13%,transparent)] text-[var(--bokmoo-ink)] shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--bokmoo-gold)_22%,transparent)]'
        : 'border-[color:color-mix(in_oklab,var(--bokmoo-gold)_36%,transparent)] bg-[color:color-mix(in_oklab,var(--bokmoo-gold)_13%,transparent)] text-[var(--bokmoo-ink)]'
      : 'border-transparent text-[var(--bokmoo-copy-soft)] hover:bg-[color:color-mix(in_oklab,var(--bokmoo-gold)_8%,transparent)] hover:text-[var(--bokmoo-ink)]';
    return (
      <button
        aria-current={item.active ? 'page' : undefined}
        key={item.label}
        onClick={item.active ? () => window.scrollTo({ top: 0 }) : item.onClick}
        className={`${base} ${tone}`}
        type="button"
      >
        <Icon
          className={`h-[1.05rem] w-[1.05rem] ${
            item.active
              ? 'text-[var(--bokmoo-gold)]'
              : 'text-[color:color-mix(in_oklab,var(--bokmoo-copy-soft)_80%,var(--bokmoo-gold))]'
          }`}
        />
        {item.label}
      </button>
    );
  };

  return (
    <nav className={layout === 'sidebar' ? 'flex flex-col gap-1.5' : 'flex w-max gap-2'}>
      {navItems.map((item) => renderNavButton(item, layout))}
    </nav>
  );
}
