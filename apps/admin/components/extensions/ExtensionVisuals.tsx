'use client';

import { LIST_ICON_TONES } from '@/components/list/list-kit';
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
  ['seo', [Search, LIST_ICON_TONES.blue]],
  ['programmatic-seo', [Files, LIST_ICON_TONES.blue]],
  ['aeo-booster', [MessageSquareText, LIST_ICON_TONES.blue]],
  ['creator-crm', [Contact, LIST_ICON_TONES.blue]],
  ['lead-capture', [UserPlus, LIST_ICON_TONES.blue]],
  ['google-auth', [KeyRound, LIST_ICON_TONES.blue]],
  ['facebook-auth', [LockKeyhole, LIST_ICON_TONES.blue]],
  ['apple-auth', [Fingerprint, LIST_ICON_TONES.blue]],
  ['identity', [Fingerprint, LIST_ICON_TONES.blue]],
  ['security', [ShieldCheck, LIST_ICON_TONES.blue]],
  ['ai-api-hub', [Cpu, LIST_ICON_TONES.purple]],
  ['ai', [Cpu, LIST_ICON_TONES.purple]],
  ['imager-ai', [ImagePlus, LIST_ICON_TONES.purple]],
  ['media-storage', [Images, LIST_ICON_TONES.purple]],
  ['i18n', [Languages, LIST_ICON_TONES.purple]],
  ['stripe', [CreditCard, LIST_ICON_TONES.purple]],
  ['subscription', [CalendarClock, LIST_ICON_TONES.purple]],
  ['wallet', [Wallet, LIST_ICON_TONES.green]],
  ['payment', [CreditCard, LIST_ICON_TONES.green]],
  ['currency', [Coins, LIST_ICON_TONES.green]],
  ['yipay', [Banknote, LIST_ICON_TONES.green]],
  ['paypal', [WalletCards, LIST_ICON_TONES.green]],
  ['affiliate', [Handshake, LIST_ICON_TONES.green]],
  ['attribution', [Network, LIST_ICON_TONES.green]],
  ['analytics', [ChartColumn, LIST_ICON_TONES.green]],
  ['traffic-analytics', [ChartNoAxesCombined, LIST_ICON_TONES.green]],
  ['shipping', [Truck, LIST_ICON_TONES.orange]],
  ['fulfillment', [PackageCheck, LIST_ICON_TONES.orange]],
  ['tax', [ReceiptText, LIST_ICON_TONES.orange]],
  ['pdf-invoice', [FileText, LIST_ICON_TONES.orange]],
  ['coupon', [TicketPercent, LIST_ICON_TONES.orange]],
  ['marketing', [Megaphone, LIST_ICON_TONES.orange]],
  ['push', [BellRing, LIST_ICON_TONES.orange]],
  ['notification', [BellRing, LIST_ICON_TONES.orange]],
  ['reviews', [MessageSquareHeart, LIST_ICON_TONES.red]],
  ['wishlist', [Heart, LIST_ICON_TONES.red]],
  ['support-hub', [Headset, LIST_ICON_TONES.red]],
  ['social', [MessagesSquare, LIST_ICON_TONES.red]],
  ['email-campaigns', [Send, LIST_ICON_TONES.red]],
  ['email', [Mail, LIST_ICON_TONES.red]],
  ['smtp-email', [MailCheck, LIST_ICON_TONES.red]],
  ['email-inbox', [Inbox, LIST_ICON_TONES.red]],
  ['resend', [SendHorizontal, LIST_ICON_TONES.red]],
  ['odoo', [Workflow, LIST_ICON_TONES.blue]],
  ['integration', [Cable, LIST_ICON_TONES.blue]],
  ['operations', [SlidersHorizontal, LIST_ICON_TONES.blue]],
  ['cms', [PanelsTopLeft, LIST_ICON_TONES.blue]],
  ['content', [BookOpen, LIST_ICON_TONES.blue]],
  ['content-archive', [Archive, LIST_ICON_TONES.blue]],
  ['game-stats', [Gamepad2, LIST_ICON_TONES.blue]],
  ['bokmoo-connect', [Bluetooth, LIST_ICON_TONES.blue]],
  ['hermes-bridge', [Waypoints, LIST_ICON_TONES.blue]],
  ['remoteradar-jobs', [BriefcaseBusiness, LIST_ICON_TONES.blue]],
  ['remoteradar-applications', [ClipboardList, LIST_ICON_TONES.blue]],
  ['girls-importer', [Import, LIST_ICON_TONES.blue]],
  ['firepath-core', [Route, LIST_ICON_TONES.blue]],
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
    pluginIcons.get(category ?? '') ?? [Puzzle, LIST_ICON_TONES.slate];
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
        kind === 'plugin' ? 'rounded-lg' : 'rounded-2xl shadow-lg',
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
