'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { AlertCircle, ArrowRight, Loader2, Search, Download, ShieldCheck, WifiOff } from 'lucide-react';
import type { OfficialCatalogItem } from '@/lib/api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ExtensionAvatar, OfficialBadge } from '@/components/extensions/ExtensionVisuals';
import type { ManagedPackageDefinition } from '@/lib/managed-mode';
import { localizeExtensionDescription, localizeExtensionName } from '@/lib/extension-catalog-zh';

// Canonical display order; must stay in sync with the official manifest category
// enum in jiffoo-extensions-official scripts/verify-plugin-zip.js.
const CATEGORY_ORDER = [
  'marketing',
  'seo',
  'ai',
  'email',
  'analytics',
  'payment',
  'integration',
  'content',
  'operations',
  'security',
  'shipping',
  'social',
  'theme',
  'other',
];

function categoryRank(value: string): number {
  const index = CATEGORY_ORDER.indexOf(value);
  return index === -1 ? CATEGORY_ORDER.length : index;
}

interface OfficialPluginsCatalogProps {
  locale: string;
  items: OfficialCatalogItem[];
  isLoading: boolean;
  marketOnline: boolean;
  marketError?: string;
  officialMarketOnly: boolean;
  marketplaceReady: boolean;
  installingSlug?: string | null;
  isProvisioningPackage?: boolean;
  onInstall: (item: OfficialCatalogItem) => void;
  onEnable: (item: OfficialCatalogItem) => void;
  onConfigure: (item: OfficialCatalogItem) => void;
  onManage: (item: OfficialCatalogItem) => void;
  getText: (key: string, fallback: string) => string;
  managedPackage?: ManagedPackageDefinition | null;
}

/** The price line of a catalog card, said through the dictionary so that the
 * card reads as one language on every admin. */
function formatPrice(item: OfficialCatalogItem, getText: (key: string, fallback: string) => string): string {
  if (item.freeBase) {
    // A membership item whose basic features everyone may use.
    return getText('merchant.extensions.priceFreeBase', 'Free · Pro features with membership');
  }
  if (item.pricingModel === 'free' || item.price <= 0) {
    return getText('merchant.extensions.priceFree', 'Free');
  }
  const amount = `${item.currency} ${item.price}`;
  if (item.pricingModel === 'member') {
    // Membership-priced items are unlocked by a Jiffoo Pro membership, not bought one by one.
    return `${getText('merchant.extensions.pricePro', 'Pro')} · ${amount}${getText(
      'merchant.extensions.pricePerYear',
      '/yr'
    )}`;
  }
  const kind =
    item.pricingModel === 'subscription'
      ? getText('merchant.extensions.priceSubscription', 'Subscription')
      : getText('merchant.extensions.priceOneTime', 'One-time');
  return `${kind} · ${amount}`;
}

/** Only an item that needs an entitlement waits for the platform connection; a
 * free item and an item with a free base install without one. */
function needsPlatformBinding(item: OfficialCatalogItem): boolean {
  return item.pricingModel !== 'free' && !item.freeBase;
}

function getReleaseTone(item: OfficialCatalogItem): string {
  if (item.releaseStatus === 'published') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  if (item.releaseStatus === 'offline') {
    return 'bg-amber-50 text-amber-700 border-amber-200';
  }
  return 'bg-slate-100 text-slate-600 border-slate-200';
}

function getInstallTone(item: OfficialCatalogItem): string {
  if (item.installState === 'enabled' || item.installState === 'active') {
    return 'bg-blue-50 text-blue-700 border-blue-200';
  }
  if (item.installState === 'installed') {
    return 'bg-slate-100 text-slate-700 border-slate-200';
  }
  return 'bg-white text-slate-500 border-slate-200';
}

export function OfficialPluginsCatalog({
  locale,
  items,
  isLoading,
  marketOnline,
  marketError,
  officialMarketOnly,
  marketplaceReady,
  installingSlug,
  isProvisioningPackage = false,
  onInstall,
  onEnable,
  onConfigure,
  onManage,
  getText,
  managedPackage,
}: OfficialPluginsCatalogProps) {
  const [sortByName, setSortByName] = useState(false);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const isThemeFirstSolution = managedPackage?.offerKind === 'theme_first_solution';

  const visibleItems = useMemo(() => {
    if (!managedPackage) {
      return items;
    }
    const allowed = new Set(managedPackage.includedPlugins);
    return items.filter((item) => allowed.has(item.slug));
  }, [items, managedPackage]);
  const zhName = (item: OfficialCatalogItem) => localizeExtensionName(item.slug, item.name, locale);
  const zhDescription = (item: OfficialCatalogItem) =>
    localizeExtensionDescription(item.slug, item.description, locale);

  const categories = useMemo(
    () =>
      Array.from(new Set(visibleItems.map((item) => item.category).filter(Boolean) as string[])).sort(
        (a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b)
      ),
    [visibleItems]
  );

  const filteredItems = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    const matches = visibleItems.filter((item) => {
      if (category !== 'all' && categories.includes(category) && item.category !== category) {
        return false;
      }

      if (!normalizedSearch) {
        return true;
      }

      return [
        item.name,
        item.slug,
        item.description,
        item.author,
        item.category,
        localizeExtensionName(item.slug, item.name, locale),
        localizeExtensionDescription(item.slug, item.description, locale),
        item.category && getText(`merchant.extensions.category.${item.category}`, item.category),
      ]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(normalizedSearch));
    });
    return sortByName
      ? matches.sort((a, b) =>
          localizeExtensionName(a.slug, a.name, locale).localeCompare(
            localizeExtensionName(b.slug, b.name, locale),
            locale
          )
        )
      : matches;
  }, [category, categories, visibleItems, search, sortByName, locale, getText]);

  return (
    <section className="space-y-5">
      <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-[0_8px_30px_rgba(15,23,42,0.04)] sm:p-5">
        {managedPackage ? (
          <Alert className="mt-4 border-blue-200 bg-blue-50 text-blue-900">
            <AlertTitle>{getText('merchant.plugins.managedModeActive', 'Managed Mode active')}</AlertTitle>
            <AlertDescription>
              {isThemeFirstSolution
                ? `${managedPackage.displaySolutionName} ships companion runtime capabilities through licensed plugins. Use Your Package for guided setup and recovery.`
                : `${managedPackage.displaySolutionName} unlocks the licensed plugin stack only.`}
            </AlertDescription>
          </Alert>
        ) : null}

        {!isLoading && !marketOnline ? (
          <Alert className="mt-4 border-amber-200 bg-amber-50/70 text-amber-900">
            <WifiOff className="h-4 w-4" />
            <AlertTitle>{getText('merchant.extensions.marketOffline', 'Official market is offline')}</AlertTitle>
            <AlertDescription>
              {marketError ||
                getText(
                  'merchant.extensions.marketOfflineDescription',
                  'Marketplace metadata is currently unavailable. Installed plugins continue to work, but new installs are paused.'
                )}
            </AlertDescription>
          </Alert>
        ) : null}

        {!isLoading && officialMarketOnly ? (
          <Alert className="mt-4 border-blue-200 bg-blue-50 text-blue-900">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{getText('merchant.extensions.officialOnly', 'Official catalog only')}</AlertTitle>
            <AlertDescription>
              {getText(
                'merchant.extensions.officialOnlyPluginsDescription',
                'Direct ZIP installs are disabled in this environment.'
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {!isLoading &&
        marketOnline &&
        !marketplaceReady &&
        !managedPackage &&
        visibleItems.some(needsPlatformBinding) ? (
          <Alert className="mt-4 border-slate-200 bg-slate-50 text-slate-900">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>
              {getText('merchant.extensions.platformConnectionRequired', 'Platform connection required')}
            </AlertTitle>
            <AlertDescription>
              {getText(
                'merchant.extensions.platformConnectionRequiredDescription',
                'Connect this instance and bind the default store before installing official plugins.'
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
          <div className="relative col-span-2 min-[400px]:col-span-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              type="search"
              aria-label={getText('merchant.extensions.searchOfficialPlugins', 'Search official plugins')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={getText('merchant.extensions.searchOfficialPlugins', 'Search official plugins')}
              className="h-11 rounded-lg border-slate-200 bg-white pl-11 shadow-none"
            />
          </div>
          <select
            aria-label={getText('common.actions.sort', 'Sort')}
            value={sortByName ? 'name' : 'featured'}
            onChange={(event) => setSortByName(event.target.value === 'name')}
            className="col-span-2 h-11 min-[400px]:col-span-1 rounded-lg border border-slate-200 bg-white px-3 text-sm"
          >
            <option value="featured">{getText('merchant.extensions.featured', 'Featured')}</option>
            <option value="name">{getText('merchant.plugins.sortName', 'Name')}</option>
          </select>
          <div className="col-span-2 flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:pb-0">
            {['all', ...categories].map((entry) => (
              <button
                key={entry}
                type="button"
                aria-pressed={(categories.includes(category) ? category : 'all') === entry}
                onClick={() => setCategory(entry)}
                className="shrink-0 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:border-blue-200 hover:text-blue-700 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
              >
                {entry === 'all'
                  ? getText('common.labels.all', 'All')
                  : getText(`merchant.extensions.category.${entry}`, entry)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Card key={`official-plugin-skeleton-${index}`} className="rounded-lg border-gray-100">
              <CardContent className="flex h-full flex-col justify-between p-5">
                <div className="flex items-start gap-4">
                  <div className="h-14 w-14 animate-pulse rounded-lg bg-slate-100" />
                  <div className="min-w-0 flex-1 space-y-3">
                    <div className="h-5 w-40 animate-pulse rounded bg-slate-100" />
                    <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                    <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="border border-slate-200 bg-white px-6 py-14 text-center shadow-sm">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
            <Search className="h-5 w-5" />
          </div>
          <h4 className="mt-4 text-base font-semibold text-slate-950">
            {marketOnline
              ? getText('merchant.extensions.noPluginsFound', 'No plugins found')
              : getText(
                  'merchant.extensions.marketplaceIsTemporarilyUnavailable',
                  'Marketplace is temporarily unavailable'
                )}
          </h4>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
            {marketOnline
              ? managedPackage
                ? getText(
                    'merchant.extensions.noIncludedPlugins',
                    'No licensed plugins are available for this package.'
                  )
                : getText('merchant.extensions.noOfficialMatches', 'No official plugins match the current filter.')
              : getText(
                  'merchant.extensions.installedPluginsRemainAvailableMarketplaceListin',
                  'Installed plugins remain available. Marketplace listings will return when the catalog service reconnects.'
                )}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <Button
              variant="outline"
              className="rounded-lg"
              onClick={() => {
                setSearch('');
                setCategory('all');
              }}
            >
              {getText('merchant.extensions.clearSearch', 'Clear search')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4">
            {filteredItems.map((item) => {
              const solutionMeta = item.solutionPackage;
              const controlPlaneSolution = item.solutionOffer;
              const hasSolutionSemantics =
                solutionMeta?.offerKind === 'theme_first_solution' ||
                controlPlaneSolution?.offerKind === 'theme_first_solution';
              const isInstalling =
                installingSlug === item.slug ||
                (isProvisioningPackage && solutionMeta?.offerKind === 'theme_first_solution');
              const showConfigure = item.installState === 'installed' && item.configRequired && !item.configReady;
              const requiresPlatformBinding = needsPlatformBinding(item);
              const isUpdateAction = Boolean(item.updateAvailable && item.installState !== 'not_installed');
              const installDisabled =
                item.installState === 'not_installed' &&
                (!marketOnline ||
                  !item.availableInMarket ||
                  (requiresPlatformBinding && !marketplaceReady) ||
                  isInstalling);
              const effectiveInstallDisabled =
                managedPackage && item.installState === 'not_installed'
                  ? isInstalling || managedPackage.status === 'SUSPENDED'
                  : installDisabled;
              const isUpdateDisabled =
                isUpdateAction &&
                (!marketOnline ||
                  !item.availableInMarket ||
                  isInstalling ||
                  managedPackage?.status === 'SUSPENDED');

              const primaryActionLabel = isUpdateAction
                ? getText('merchant.plugins.update', 'Update')
                : item.installState === 'not_installed'
                ? hasSolutionSemantics
                  ? controlPlaneSolution?.ctaLabel ||
                    getText('merchant.package.provisionSolution', 'Provision solution')
                  : getText('merchant.plugins.install', 'Install')
                : item.installState === 'installed'
                ? showConfigure
                  ? getText('common.actions.configure', 'Configure')
                  : getText('merchant.plugins.enable', 'Enable')
                : getText('common.actions.manage', 'Manage');

              const handlePrimaryAction = () => {
                if (item.installState === 'not_installed' || isUpdateAction) {
                  onInstall(item);
                  return;
                }
                if (item.installState === 'installed') {
                  if (showConfigure) {
                    onConfigure(item);
                    return;
                  }
                  onEnable(item);
                  return;
                }
                onManage(item);
              };

              const priceLabel = managedPackage
                ? getText('merchant.plugins.includedInPackage', 'Included in package')
                : formatPrice(item, getText);

              return (
                <Card
                  key={item.slug}
                  className="min-w-0 rounded-2xl border-slate-200/80 bg-white shadow-[0_8px_30px_rgba(15,23,42,0.04)] transition hover:border-blue-200 hover:shadow-md focus-within:border-blue-300"
                >
                  <CardContent className="flex h-full flex-col gap-4 p-5 [overflow-wrap:anywhere]">
                    <div className="flex items-center gap-3">
                      <ExtensionAvatar
                        slug={item.slug}
                        category={item.category ?? undefined}
                        name={zhName(item)}
                        kind="plugin"
                        thumbnailUrl={item.thumbnailUrl}
                        className="h-10 w-10 shrink-0"
                      />
                      <div className="min-w-0">
                        <h3 className="text-base font-semibold tracking-tight text-slate-950">{zhName(item)}</h3>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <OfficialBadge compact className="border-0 bg-transparent p-0 text-xs tracking-normal" />
                          {item.category && (
                            <span>{getText(`merchant.extensions.category.${item.category}`, item.category)}</span>
                          )}
                          <span>v{item.version}</span>
                        </div>
                      </div>
                    </div>
                    <p className="text-sm leading-6 text-slate-600">{zhDescription(item)}</p>
                    <div className="mt-auto space-y-3">
                      <div className="flex flex-wrap items-center gap-2 empty:hidden">
                        {hasSolutionSemantics ? (
                          <Badge
                            variant="outline"
                            className="rounded-full border-blue-200 bg-blue-50 text-blue-700"
                          >
                            <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                            {controlPlaneSolution?.badgeLabel ||
                              getText('merchant.package.solutionBadge', 'Theme-first solution')}
                          </Badge>
                        ) : null}
                        {item.releaseStatus !== 'published' && (
                          <Badge variant="outline" className={getReleaseTone(item)}>
                            {item.releaseStatus === 'offline'
                              ? getText('merchant.extensions.releaseOffline', 'Offline')
                              : getText('merchant.extensions.releaseCatalogOnly', 'Catalog only')}
                          </Badge>
                        )}
                        {item.installState !== 'not_installed' && (
                          <Badge variant="outline" className={getInstallTone(item)}>
                            {item.installState === 'installed'
                              ? getText('merchant.extensions.badgeInstalled', 'Installed')
                              : getText('merchant.plugins.installedPage.enabled', 'Enabled')}
                          </Badge>
                        )}
                        {item.updateAvailable && item.latestVersion ? (
                          <Badge
                            variant="outline"
                            className="rounded-full border-amber-200 bg-amber-50 text-amber-900"
                          >
                            {getText('merchant.plugins.updateAvailable', 'Update available')} · v
                            {item.latestVersion}
                          </Badge>
                        ) : null}
                      </div>

                      {hasSolutionSemantics ? (
                        <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/70 px-3 py-2 text-sm text-blue-900">
                          {controlPlaneSolution?.summary ||
                            getText(
                              'merchant.package.includedPluginExplanation',
                              'This plugin is part of the managed solution package and powers companion runtime capability behind the storefront theme.'
                            )}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                        <span>{item.author}</span>
                        <span>
                          {item.deliveryMode === 'service-managed'
                            ? getText('merchant.extensions.serviceDelivery', 'Hosted service')
                            : getText('merchant.extensions.packageDelivery', 'Plugin package')}
                        </span>
                        <span
                          className="ml-auto inline-flex items-center gap-1"
                          title={getText('merchant.extensions.downloads', 'Downloads')}
                        >
                          <Download aria-hidden="true" size={14} />
                          <span className="sr-only">{getText('merchant.extensions.downloads', 'Downloads')}</span>
                          {item.downloads ?? 0}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                      <span className="min-w-0 flex-1 text-sm font-semibold text-slate-900">{priceLabel}</span>
                      <Button
                        onClick={handlePrimaryAction}
                        disabled={isUpdateDisabled || effectiveInstallDisabled}
                        className="h-9 rounded-lg px-5"
                      >
                        {isInstalling ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                        {primaryActionLabel}
                      </Button>

                      <div className="flex w-full flex-wrap items-center gap-2 empty:hidden">
                        {hasSolutionSemantics ? (
                          <Button asChild variant="outline" className="rounded-lg">
                            <Link href={`/${locale}/package`}>
                              {getText('merchant.package.openPackageWorkspace', 'Open Your Package')}
                              <ArrowRight className="ml-2 h-4 w-4" />
                            </Link>
                          </Button>
                        ) : null}

                        {item.configRequired && !item.configReady ? (
                          <p className="text-xs font-medium text-amber-700">
                            {getText(
                              'merchant.plugins.needsConfiguration',
                              'Needs configuration before it can be enabled.'
                            )}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
