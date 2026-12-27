'use client';

import { useState } from 'react';
import { useT } from 'shared/src/i18n/react';

import Image from 'next/image';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  Archive,
  Banknote,
  BellRing,
  Bluetooth,
  BookOpen,
  BriefcaseBusiness,
  Cable,
  CalendarClock,
  ChartColumn,
  ChartNoAxesCombined,
  ClipboardList,
  Coins,
  Contact,
  Cpu,
  CreditCard,
  FileText,
  Files,
  Fingerprint,
  Gamepad2,
  Handshake,
  Headset,
  Heart,
  ImagePlus,
  Images,
  Import,
  Inbox,
  KeyRound,
  Languages,
  LockKeyhole,
  Mail,
  MailCheck,
  Megaphone,
  MessageSquareHeart,
  MessageSquareText,
  MessagesSquare,
  Network,
  PackageCheck,
  Palette,
  PanelsTopLeft,
  Puzzle,
  ReceiptText,
  Route,
  Search,
  Send,
  SendHorizontal,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TicketPercent,
  Truck,
  UserPlus,
  Wallet,
  WalletCards,
  Waypoints,
  Workflow,
  type LucideIcon,
} from 'lucide-react';

const pluginIcons = new Map<string, [LucideIcon, string]>([
  ['seo', [Search, 'bg-blue-600 text-white']],
  ['programmatic-seo', [Files, 'bg-blue-600 text-white']],
  ['aeo-booster', [MessageSquareText, 'bg-blue-600 text-white']],
  ['creator-crm', [Contact, 'bg-blue-600 text-white']],
  ['lead-capture', [UserPlus, 'bg-blue-600 text-white']],
  ['google-auth', [KeyRound, 'bg-blue-600 text-white']],
  ['facebook-auth', [LockKeyhole, 'bg-blue-600 text-white']],
  ['apple-auth', [Fingerprint, 'bg-blue-600 text-white']],
  ['identity', [Fingerprint, 'bg-blue-600 text-white']],
  ['security', [ShieldCheck, 'bg-blue-600 text-white']],
  ['ai-api-hub', [Cpu, 'bg-violet-600 text-white']],
  ['ai', [Cpu, 'bg-violet-600 text-white']],
  ['imager-ai', [ImagePlus, 'bg-violet-600 text-white']],
  ['media-storage', [Images, 'bg-violet-600 text-white']],
  ['i18n', [Languages, 'bg-violet-600 text-white']],
  ['stripe', [CreditCard, 'bg-violet-600 text-white']],
  ['subscription', [CalendarClock, 'bg-violet-600 text-white']],
  ['wallet', [Wallet, 'bg-emerald-600 text-white']],
  ['payment', [CreditCard, 'bg-emerald-600 text-white']],
  ['currency', [Coins, 'bg-emerald-600 text-white']],
  ['yipay', [Banknote, 'bg-emerald-600 text-white']],
  ['paypal', [WalletCards, 'bg-emerald-600 text-white']],
  ['affiliate', [Handshake, 'bg-emerald-600 text-white']],
  ['attribution', [Network, 'bg-emerald-600 text-white']],
  ['analytics', [ChartColumn, 'bg-emerald-600 text-white']],
  ['traffic-analytics', [ChartNoAxesCombined, 'bg-emerald-600 text-white']],
  ['shipping', [Truck, 'bg-orange-600 text-white']],
  ['fulfillment', [PackageCheck, 'bg-orange-600 text-white']],
  ['tax', [ReceiptText, 'bg-orange-600 text-white']],
  ['pdf-invoice', [FileText, 'bg-orange-600 text-white']],
  ['coupon', [TicketPercent, 'bg-orange-600 text-white']],
  ['marketing', [Megaphone, 'bg-orange-600 text-white']],
  ['push', [BellRing, 'bg-orange-600 text-white']],
  ['notification', [BellRing, 'bg-orange-600 text-white']],
  ['reviews', [MessageSquareHeart, 'bg-rose-600 text-white']],
  ['wishlist', [Heart, 'bg-rose-600 text-white']],
  ['support-hub', [Headset, 'bg-rose-600 text-white']],
  ['social', [MessagesSquare, 'bg-rose-600 text-white']],
  ['email-campaigns', [Send, 'bg-rose-600 text-white']],
  ['email', [Mail, 'bg-rose-600 text-white']],
  ['smtp-email', [MailCheck, 'bg-rose-600 text-white']],
  ['email-inbox', [Inbox, 'bg-rose-600 text-white']],
  ['resend', [SendHorizontal, 'bg-rose-600 text-white']],
  ['odoo', [Workflow, 'bg-teal-600 text-white']],
  ['integration', [Cable, 'bg-teal-600 text-white']],
  ['operations', [SlidersHorizontal, 'bg-teal-600 text-white']],
  ['cms', [PanelsTopLeft, 'bg-teal-600 text-white']],
  ['content', [BookOpen, 'bg-teal-600 text-white']],
  ['content-archive', [Archive, 'bg-teal-600 text-white']],
  ['game-stats', [Gamepad2, 'bg-teal-600 text-white']],
  ['bokmoo-connect', [Bluetooth, 'bg-teal-600 text-white']],
  ['hermes-bridge', [Waypoints, 'bg-teal-600 text-white']],
  ['remoteradar-jobs', [BriefcaseBusiness, 'bg-teal-600 text-white']],
  ['remoteradar-applications', [ClipboardList, 'bg-teal-600 text-white']],
  ['girls-importer', [Import, 'bg-teal-600 text-white']],
  ['firepath-core', [Route, 'bg-teal-600 text-white']],
]);

type ExtensionKind = 'plugin' | 'theme';

interface ExtensionAvatarProps {
  slug: string;
  name: string;
  kind: ExtensionKind;
  category?: string;
  thumbnailUrl?: string | null;
  className?: string;
}

function resolveExtensionPalette(slug: string, kind: ExtensionKind, category?: string) {
  if (kind === 'theme') {
    if (slug === 'yevbi') {
      return {
        icon: Palette,
        shell: 'bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-900 text-white shadow-indigo-500/20',
      };
    }

    if (slug === 'esim-mall') {
      return {
        icon: Sparkles,
        shell: 'bg-gradient-to-br from-emerald-500 via-teal-500 to-cyan-500 text-white shadow-emerald-500/20',
      };
    }

    return {
      icon: Palette,
      shell: 'bg-gradient-to-br from-slate-900 to-slate-700 text-white shadow-slate-500/10',
    };
  }

  const [icon, shell] = pluginIcons.get(slug) ??
    pluginIcons.get(category ?? '') ?? [Puzzle, 'bg-slate-100 text-slate-600'];
  return { icon, shell };
}

export function ExtensionAvatar({ slug, name, kind, thumbnailUrl, category, className }: ExtensionAvatarProps) {
  const [failedThumbnail, setFailedThumbnail] = useState<string>();
  const palette = resolveExtensionPalette(slug, kind, category);
  const Icon = palette.icon;

  if (thumbnailUrl && thumbnailUrl !== failedThumbnail && (kind === 'theme' || !pluginIcons.has(slug))) {
    return (
      <div
        className={cn('relative overflow-hidden rounded-2xl border border-white/60 bg-white shadow-sm', className)}
      >
        <Image
          src={thumbnailUrl}
          onError={() => setFailedThumbnail(thumbnailUrl)}
          alt={name}
          fill
          className="object-cover"
          sizes="96px"
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex items-center justify-center',
        kind === 'plugin' ? 'rounded-xl' : 'rounded-2xl shadow-lg',
        palette.shell,
        className
      )}
    >
      <Icon aria-hidden="true" strokeWidth={1.8} className="h-1/2 w-1/2" />
    </div>
  );
}

interface OfficialBadgeProps {
  className?: string;
  compact?: boolean;
}

export function OfficialBadge({ className, compact = false }: OfficialBadgeProps) {
  const t = useT();
  const label =
    t && t('merchant.extensions.badgeOfficial') !== 'merchant.extensions.badgeOfficial'
      ? t('merchant.extensions.badgeOfficial')
      : '官方';
  return (
    <Badge
      variant="outline"
      className={cn(
        'gap-1.5 rounded-full border-blue-200 bg-blue-50 text-blue-700',
        compact
          ? 'px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.18em]'
          : 'px-2.5 py-1 text-[11px] font-semibold',
        className
      )}
    >
      <ShieldCheck className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
      {label}
    </Badge>
  );
}

export function InstalledPluginBadge({ className }: { className?: string }) {
  const t = useT();
  const translated = t ? t('merchant.extensions.badgeInstalled') : 'merchant.extensions.badgeInstalled';
  const label = translated === 'merchant.extensions.badgeInstalled' ? 'Installed' : translated;
  return (
    <Badge
      variant="outline"
      className={cn(
        'gap-1.5 rounded-full border-slate-200 bg-slate-50 text-slate-600 px-2.5 py-1 text-[11px] font-semibold',
        className
      )}
    >
      <Puzzle className="h-3.5 w-3.5" />
      {label}
    </Badge>
  );
}
