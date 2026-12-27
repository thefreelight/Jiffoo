'use client';

/**
 * Plugin-specific native panels that are not schema-driven settings forms.
 * Like every other section they carry no save button: a panel that edits a
 * persisted resource registers it with the page-level Save instead.
 */

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Cable, Globe2, Loader2, Package, Printer, RefreshCw, Send, ShieldCheck, Truck, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, shipFormApi, unwrapApiResponse } from '@/lib/api';
import { openPickupLabelPrintWindow } from '@/lib/waybill-print';
import { readShippingPrefs, saveShippingPrefs } from '@/lib/shipping-prefs';
import { parseChineseAddress } from '@/lib/smart-address-parse';
import type { PluginInstance } from '@/lib/api';
import type { PickupLabelData } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { isPlainObject, isSameConfigValue } from '@/components/plugins/plugin-config-utils';
import { usePluginSaveContribution, usePluginSaveRegistry } from '@/components/plugins/plugin-save-registry';
import {
  WorkspaceCard,
  WorkspaceField,
  WorkspaceNotice,
  workspaceFieldLabelClass,
  workspaceInputClass,
  workspaceOutlineButtonClass,
  workspacePrimaryButtonClass,
  workspaceSelectTriggerClass,
} from '@/components/plugins/plugin-workspace-ui';
import { useWorkspaceText } from '@/components/plugins/use-workspace-text';

type I18nLocalizationState = {
  availableLocales: Array<{ code: string; name: string }>;
  store: {
    defaultLocale?: string;
    supportedLocales?: string[];
  };
};

type OdooConfig = {
  mode?: 'test' | 'production';
  test?: {
    channelId?: string;
    authSecret?: string;
  };
  production?: {
    channelId?: string;
    authSecret?: string;
  };
};

type OdooHealthPayload = {
  status?: string;
  plugin?: string;
  version?: string;
  timestamp?: string;
};

type OdooJobPayload = {
  jobId: string;
  status?: string;
  progressDone?: number | null;
  progressTotal?: number | null;
  productType?: string | null;
  lastError?: string | null;
};

type ShippingProvider = 'kuaidi100' | 'kuaimai' | 'fourpx';

type ShippingProviderAction = {
  value: string;
  /** the English name, and the dictionary key that names the operation in the store's language */
  label: string;
  labelKey: string;
  endpoint: string;
  needsMerchantReference?: boolean;
};

const shippingProviderActions: Record<ShippingProvider, ShippingProviderAction[]> = {
  kuaidi100: [
    { value: 'label-order', label: 'Create label order', labelKey: 'shipping.action.createLabelOrder', endpoint: 'kuaidi100/label-orders', needsMerchantReference: true },
    { value: 'reprint-label', label: 'Reprint cloud label', labelKey: 'shipping.action.reprintLabel', endpoint: 'kuaidi100/reprint' },
    { value: 'cancel-label', label: 'Cancel label order', labelKey: 'shipping.action.cancelLabelOrder', endpoint: 'kuaidi100/label-orders/cancel' },
    { value: 'pickup-order', label: 'Create pickup order', labelKey: 'shipping.action.createPickupOrder', endpoint: 'kuaidi100/pickup-orders', needsMerchantReference: true },
    { value: 'tracking-query', label: 'Query tracking', labelKey: 'shipping.action.queryTracking', endpoint: 'kuaidi100/tracking/query' },
    { value: 'tracking-subscribe', label: 'Subscribe to tracking', labelKey: 'shipping.action.subscribeTracking', endpoint: 'kuaidi100/tracking/subscribe' },
  ],
  kuaimai: [
    { value: 'bind-device', label: 'Bind KuaiMai printer (SN + key)', labelKey: 'shipping.action.kuaimaiBind', endpoint: 'kuaimai/bind' },
    { value: 'device-status', label: 'Check printer online status', labelKey: 'shipping.action.kuaimaiStatus', endpoint: 'kuaimai/status' },
    { value: 'print-images', label: 'Print base64 label images', labelKey: 'shipping.action.kuaimaiPrintImages', endpoint: 'kuaimai/print-images' },
  ],
  fourpx: [
    { value: 'create-order', label: 'Create shipment order', labelKey: 'shipping.action.createShipmentOrder', endpoint: 'fourpx/orders', needsMerchantReference: true },
    { value: 'get-order', label: 'Get shipment order', labelKey: 'shipping.action.getShipmentOrder', endpoint: 'fourpx/orders/get' },
    { value: 'cancel-order', label: 'Cancel shipment order', labelKey: 'shipping.action.cancelShipmentOrder', endpoint: 'fourpx/orders/cancel' },
    { value: 'get-label', label: 'Get shipping label', labelKey: 'shipping.action.getShippingLabel', endpoint: 'fourpx/labels' },
    { value: 'get-tracking', label: 'Query tracking', labelKey: 'shipping.action.queryTracking', endpoint: 'fourpx/tracking' },
  ],
};

function formatDate(value?: string): string {
  if (!value) return 'n/a';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

/** Omits empty credential fields, matching the shape the Odoo adapter reads. */
function buildOdooConfig(input: {
  mode: 'test' | 'production';
  testChannelId: string;
  testAuthSecret: string;
  productionChannelId: string;
  productionAuthSecret: string;
}): OdooConfig {
  const test = {
    ...(input.testChannelId.trim() ? { channelId: input.testChannelId.trim() } : {}),
    ...(input.testAuthSecret.trim() ? { authSecret: input.testAuthSecret.trim() } : {}),
  };
  const production = {
    ...(input.productionChannelId.trim() ? { channelId: input.productionChannelId.trim() } : {}),
    ...(input.productionAuthSecret.trim() ? { authSecret: input.productionAuthSecret.trim() } : {}),
  };

  return {
    mode: input.mode,
    test,
    production,
  };
}

function readOdooConfig(config: OdooConfig): Parameters<typeof buildOdooConfig>[0] {
  return {
    mode: config.mode === 'production' ? 'production' : 'test',
    testChannelId: typeof config.test?.channelId === 'string' ? config.test.channelId : '',
    testAuthSecret: typeof config.test?.authSecret === 'string' ? config.test.authSecret : '',
    productionChannelId: typeof config.production?.channelId === 'string' ? config.production.channelId : '',
    productionAuthSecret: typeof config.production?.authSecret === 'string' ? config.production.authSecret : '',
  };
}

type StatusTone = 'default' | 'error' | 'success';

const STATUS_NOTICE: Record<StatusTone, string> = {
  default: 'border-gray-100 bg-gray-50/60 text-gray-700',
  error: 'border-red-200 bg-red-50 text-red-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
};

function StatusLine({ tone, children }: { tone: StatusTone; children: string }) {
  return <div className={`rounded-2xl border px-4 py-3 text-sm leading-6 ${STATUS_NOTICE[tone]}`}>{children}</div>;
}

export function NativeConnectionTest(props: {
  slug: string;
  /** True while the selected instance is disabled; the test needs a live plugin. */
  disabled: boolean;
  /** Enables the selected instance (saving pending edits first). Resolves false when it could not. */
  onEnable: () => Promise<boolean>;
}) {
  const { slug, disabled, onEnable } = props;
  const tf = useWorkspaceText();
  const { hasDirty } = usePluginSaveRegistry();
  const [recipient, setRecipient] = useState('');
  const [testing, setTesting] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const enablePlugin = async () => {
    setEnabling(true);
    try {
      if (await onEnable()) setResult(null);
    } finally {
      setEnabling(false);
    }
  };

  const testConnection = async () => {
    const email = recipient.trim();
    if (slug === 'smtp-email' && !email) {
      setResult({ tone: 'error', text: tf('testSmtpRecipientRequired', 'Enter a recipient for the SMTP delivery test.') });
      return;
    }

    setTesting(true);
    setResult(null);

    try {
      const response = await apiClient.post(`/extensions/plugin/${slug}/api/admin/test`, slug === 'smtp-email' ? { to: email } : {});
      const data = unwrapApiResponse<Record<string, unknown>>(response);
      const text =
        slug === 'stripe' && typeof data.accountId === 'string'
          ? tf('testSuccessStripe', 'Connection successful. Stripe account {id}.', { id: data.accountId })
          : slug === 'odoo' && typeof data.database === 'string'
            ? tf('testSuccessOdoo', 'Connection successful. Odoo database {name}.', { name: data.database })
            : slug === 'smtp-email'
              ? tf('testSuccessSmtp', 'Connection successful. Test email accepted for {email}.', { email })
              : tf('testSuccess', 'Connection successful.');
      setResult({ tone: 'success', text });
    } catch (error) {
      setResult({
        tone: 'error',
        text: error instanceof Error ? error.message : tf('testFailed', 'Connection test failed.'),
      });
    } finally {
      setTesting(false);
    }
  };

  // The test runs against the saved configuration, so it would report on stale settings while edits are pending.
  const hint = disabled
    ? tf('testEnableFirst', 'Enable the plugin before running the connection test.')
    : hasDirty
      ? tf('testSaveFirst', 'Save your changes before running the connection test.')
      : null;

  return (
    <WorkspaceCard
      icon={<Cable className="h-6 w-6" />}
      title={tf('connectionTitle', 'Connection test')}
      description={tf('connectionDescription', 'Validate the saved configuration without exposing stored credentials.')}
    >
      <div className="space-y-5">
        {slug === 'smtp-email' ? (
          <WorkspaceField label={tf('testRecipient', 'Test recipient')} htmlFor="smtp-test-recipient">
            <Input
              id="smtp-test-recipient"
              type="email"
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
              placeholder="you@example.com"
              disabled={disabled || testing || enabling}
              className={workspaceInputClass}
            />
          </WorkspaceField>
        ) : null}

        {result ? <WorkspaceNotice tone={result.tone}>{result.text}</WorkspaceNotice> : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm leading-6 text-gray-500">{hint}</p>
          {disabled ? (
            <Button type="button" onClick={() => void enablePlugin()} disabled={enabling} className={workspacePrimaryButtonClass}>
              {enabling ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {tf('enablePlugin', 'Enable plugin')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              onClick={() => void testConnection()}
              disabled={testing || hasDirty}
              className={workspaceOutlineButtonClass}
            >
              {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Cable className="mr-2 h-4 w-4" />}
              {tf('testConnection', 'Test connection')}
            </Button>
          )}
        </div>
      </div>
    </WorkspaceCard>
  );
}

export function I18nNativeWorkspace(props: {
  installationId: string;
  disabled: boolean;
}) {
  const { installationId, disabled } = props;
  const tf = useWorkspaceText();
  const [state, setState] = useState<I18nLocalizationState | null>(null);
  const [defaultLocale, setDefaultLocale] = useState('');
  const [supportedLocales, setSupportedLocales] = useState<string[]>([]);
  // The last state the server confirmed; the draft is unsaved when it differs.
  const [savedDraft, setSavedDraft] = useState<{ defaultLocale: string; supportedLocales: string[] } | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadLocalizationState = useCallback(async () => {
    setIsLoading(true);

    try {
      const response = await apiClient.get('/extensions/plugin/i18n/api/localization', {
        params: { installationId },
      });
      const data = unwrapApiResponse<I18nLocalizationState>(response);
      const nextDefaultLocale = data.store.defaultLocale || data.availableLocales[0]?.code || '';
      const nextSupportedLocales = Array.isArray(data.store.supportedLocales)
        ? data.store.supportedLocales
        : nextDefaultLocale
          ? [nextDefaultLocale]
          : [];

      setState(data);
      setDefaultLocale(nextDefaultLocale);
      setSupportedLocales(nextSupportedLocales);
      setSavedDraft({ defaultLocale: nextDefaultLocale, supportedLocales: nextSupportedLocales });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tf('localization.loadFailed', 'Failed to load storefront languages.'));
    } finally {
      setIsLoading(false);
    }
  }, [installationId, tf]);

  useEffect(() => {
    if (disabled) {
      setState(null);
      setSavedDraft(null);
      setIsLoading(false);
      return;
    }

    void loadLocalizationState();
  }, [disabled, loadLocalizationState]);

  const isDirty = Boolean(savedDraft) && !isLoading && (
    defaultLocale !== savedDraft?.defaultLocale
    || !isSameConfigValue(supportedLocales, savedDraft?.supportedLocales)
  );

  const saveLocalization = async () => {
    if (!defaultLocale) {
      const message = tf('localization.chooseDefault', 'Choose a default language before saving.');
      toast.error(message);
      throw new Error(message);
    }

    const nextSupportedLocales = supportedLocales.includes(defaultLocale)
      ? supportedLocales
      : [...supportedLocales, defaultLocale];

    try {
      const response = await apiClient.put('/extensions/plugin/i18n/api/localization', {
        defaultLocale,
        supportedLocales: nextSupportedLocales,
      }, {
        params: { installationId },
      });
      unwrapApiResponse(response);
      setSupportedLocales(nextSupportedLocales);
      setSavedDraft({ defaultLocale, supportedLocales: nextSupportedLocales });
      toast.success(tf('saved', 'Changes saved'));
    } catch (error) {
      const message = error instanceof Error ? error.message : tf('localization.saveFailed', 'Failed to update storefront languages.');
      toast.error(message);
      throw error;
    }
  };

  usePluginSaveContribution('i18n-localization', isDirty, saveLocalization);

  const toggleLocale = (code: string, enabled: boolean) => {
    setSupportedLocales((current) => {
      if (enabled) {
        return current.includes(code) ? current : [...current, code];
      }

      if (code === defaultLocale) {
        return current;
      }

      return current.filter((entry) => entry !== code);
    });
  };

  return (
    <WorkspaceCard
      icon={<Globe2 className="h-6 w-6" />}
      title={tf('localization.title', 'Storefront languages')}
      description={tf('localization.description', 'Set the storefront default language and which languages shoppers can switch to.')}
      actions={
        <Button
          variant="outline"
          className={workspaceOutlineButtonClass}
          onClick={() => void loadLocalizationState()}
          disabled={isLoading || disabled}
        >
          {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          {tf('refresh', 'Refresh')}
        </Button>
      }
    >
      <div className="space-y-6">
        <WorkspaceField
          label={tf('localization.defaultLocale', 'Default language')}
          htmlFor="i18n-default-locale"
          className="max-w-md"
        >
          <Select value={defaultLocale} onValueChange={setDefaultLocale} disabled={disabled || isLoading}>
            <SelectTrigger id="i18n-default-locale" className={workspaceSelectTriggerClass}>
              <SelectValue placeholder={tf('localization.selectDefault', 'Select default language')} />
            </SelectTrigger>
            <SelectContent>
              {(state?.availableLocales || []).map((locale) => (
                <SelectItem key={locale.code} value={locale.code}>
                  {locale.name} ({locale.code})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </WorkspaceField>

        <div className="space-y-2">
          <p className={workspaceFieldLabelClass}>
            {tf('localization.supportedLocales', 'Languages available to shoppers')}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {(state?.availableLocales || []).map((locale) => {
              const checked = supportedLocales.includes(locale.code) || locale.code === defaultLocale;
              return (
                <div
                  key={locale.code}
                  className="flex items-center justify-between gap-6 rounded-2xl border border-gray-100 bg-gray-50/40 py-3.5 pl-5 pr-4"
                >
                  <div>
                    <p className="text-sm font-semibold text-gray-900">{locale.name}</p>
                    <p className="text-xs text-gray-500">{locale.code}</p>
                  </div>
                  <Switch
                    checked={checked}
                    disabled={disabled || isLoading || locale.code === defaultLocale}
                    onCheckedChange={(nextValue) => toggleLocale(locale.code, nextValue)}
                    aria-label={locale.name}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </WorkspaceCard>
  );
}

export function OdooNativeWorkspace(props: {
  installationId: string;
  selectedInstance: PluginInstance | null;
  onSaveConfig: (config: Record<string, unknown>) => Promise<void>;
}) {
  const { installationId, selectedInstance, onSaveConfig } = props;
  const tf = useWorkspaceText();
  const persistedConfig = useMemo(
    () => (
      isPlainObject(selectedInstance?.config)
        ? (selectedInstance.config as OdooConfig)
        : {}
    ),
    [selectedInstance?.config]
  );
  const [mode, setMode] = useState<'test' | 'production'>('test');
  const [testChannelId, setTestChannelId] = useState('');
  const [testAuthSecret, setTestAuthSecret] = useState('');
  const [productionChannelId, setProductionChannelId] = useState('');
  const [productionAuthSecret, setProductionAuthSecret] = useState('');
  const [healthMessage, setHealthMessage] = useState(() => tf('odoo.health.notChecked', 'Health has not been checked yet.'));
  const [healthTone, setHealthTone] = useState<StatusTone>('default');
  const [healthPayload, setHealthPayload] = useState<OdooHealthPayload | null>(null);
  const [productType, setProductType] = useState('all');
  const [jobId, setJobId] = useState('');
  const [syncMessage, setSyncMessage] = useState(() => tf('odoo.sync.ready', 'Ready to submit a product sync job.'));
  const [syncTone, setSyncTone] = useState<StatusTone>('default');
  const [jobPayload, setJobPayload] = useState<OdooJobPayload | null>(null);
  const [isLoadingHealth, setIsLoadingHealth] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isLoadingJob, setIsLoadingJob] = useState(false);

  useEffect(() => {
    const persisted = readOdooConfig(persistedConfig);
    setMode(persisted.mode);
    setTestChannelId(persisted.testChannelId);
    setTestAuthSecret(persisted.testAuthSecret);
    setProductionChannelId(persisted.productionChannelId);
    setProductionAuthSecret(persisted.productionAuthSecret);
  }, [selectedInstance?.installationId, persistedConfig]);

  const currentConfig = buildOdooConfig({
    mode,
    testChannelId,
    testAuthSecret,
    productionChannelId,
    productionAuthSecret,
  });
  const isDirty = !isSameConfigValue(currentConfig, buildOdooConfig(readOdooConfig(persistedConfig)));

  const saveConfiguration = async () => {
    const activeConfig = currentConfig.mode === 'production' ? currentConfig.production : currentConfig.test;

    if (!activeConfig?.channelId || !activeConfig?.authSecret) {
      const message = tf('odoo.error.credentialsRequired', 'Channel ID and Auth Secret are required for the selected environment.');
      toast.error(message);
      throw new Error(message);
    }

    // Errors propagate to the save registry so the section stays dirty; the
    // mutation hook has already surfaced the failure.
    await onSaveConfig(currentConfig as Record<string, unknown>);
  };

  usePluginSaveContribution('odoo-config', isDirty, saveConfiguration);

  const checkHealth = async () => {
    setIsLoadingHealth(true);
    setHealthMessage(tf('odoo.health.checking', 'Checking Odoo plugin health...'));
    setHealthTone('default');

    try {
      const response = await apiClient.get('/extensions/plugin/odoo/health', {
        params: { installationId },
      });
      const data = unwrapApiResponse<OdooHealthPayload>(response);
      setHealthPayload(data);
      setHealthMessage(tf('odoo.health.passed', 'Health check passed{detail}', { detail: data.status ? `: ${data.status}` : '.' }));
      setHealthTone('success');
    } catch (error) {
      setHealthMessage(error instanceof Error ? error.message : tf('odoo.health.failed', 'Failed to load Odoo health.'));
      setHealthTone('error');
    } finally {
      setIsLoadingHealth(false);
    }
  };

  const startSync = async () => {
    if (!selectedInstance?.enabled) {
      setSyncMessage(tf('odoo.sync.enableFirst', 'Enable the selected Odoo instance before starting a sync.'));
      setSyncTone('error');
      return;
    }

    setIsSyncing(true);
    setSyncMessage(tf('odoo.sync.submitting', 'Submitting sync job...'));
    setSyncTone('default');

    try {
      const response = await apiClient.post('/extensions/plugin/odoo/api/sync/products', {
        productType,
      }, {
        params: { installationId },
      });
      const data = unwrapApiResponse<{ jobId?: string }>(response);
      if (data.jobId) {
        setJobId(data.jobId);
      }
      setSyncMessage(data.jobId ? tf('odoo.sync.acceptedJob', 'Sync accepted. Job: {jobId}', { jobId: data.jobId }) : tf('odoo.sync.accepted', 'Sync accepted.'));
      setSyncTone('success');
      toast.success(tf('odoo.sync.started', 'Odoo sync job started'));
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : tf('odoo.sync.submitFailed', 'Failed to submit Odoo sync job.'));
      setSyncTone('error');
      toast.error(error instanceof Error ? error.message : tf('odoo.sync.submitFailed', 'Failed to submit Odoo sync job.'));
    } finally {
      setIsSyncing(false);
    }
  };

  const loadJob = async () => {
    if (!jobId.trim()) {
      setSyncMessage(tf('odoo.job.enterId', 'Enter a sync job id first.'));
      setSyncTone('error');
      return;
    }

    setIsLoadingJob(true);
    setSyncMessage(tf('odoo.job.loading', 'Loading sync job status...'));
    setSyncTone('default');

    try {
      const response = await apiClient.get(`/extensions/plugin/odoo/api/sync/jobs/${encodeURIComponent(jobId.trim())}`, {
        params: { installationId },
      });
      const data = unwrapApiResponse<OdooJobPayload>(response);
      const progress =
        typeof data.progressDone === 'number' && typeof data.progressTotal === 'number'
          ? ` (${data.progressDone}/${data.progressTotal})`
          : '';
      setJobPayload(data);
      setSyncMessage(tf('odoo.job.state', 'Job {jobId} is {status}{progress}.', { jobId: data.jobId, status: String(data.status || 'unknown').toLowerCase(), progress }));
      setSyncTone(String(data.status || '').toUpperCase() === 'FAILED' ? 'error' : 'success');
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : tf('odoo.job.loadFailed', 'Failed to load sync job status.'));
      setSyncTone('error');
    } finally {
      setIsLoadingJob(false);
    }
  };

  return (
    <div className="space-y-5">
      <WorkspaceCard
        icon={<Workflow className="h-6 w-6" />}
        title={tf('odoo.config.title', 'Odoo configuration')}
        description={tf('odoo.config.description', 'Manage Odoo credentials and mode from a native Merchant Admin form instead of a plugin iframe.')}
      >
        <div className="space-y-6">
          <WorkspaceField label={tf('odoo.config.environmentMode', 'Environment mode')} htmlFor="odoo-mode" className="max-w-md">
            <Select value={mode} onValueChange={(value) => setMode(value === 'production' ? 'production' : 'test')}>
              <SelectTrigger id="odoo-mode" className={workspaceSelectTriggerClass}>
                <SelectValue placeholder={tf('odoo.config.environmentPlaceholder', 'Select environment mode')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="test">{tf('odoo.mode.test', 'test')}</SelectItem>
                <SelectItem value="production">{tf('odoo.mode.production', 'production')}</SelectItem>
              </SelectContent>
            </Select>
          </WorkspaceField>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-4 rounded-2xl border border-gray-100 bg-gray-50/40 p-5">
              <p className="text-sm font-semibold text-gray-900">{tf('odoo.config.testCredentials', 'Test credentials')}</p>
              <WorkspaceField label={tf('odoo.config.channelId', 'Channel ID')} htmlFor="odoo-test-channel-id">
                <Input
                  id="odoo-test-channel-id"
                  value={testChannelId}
                  onChange={(event) => setTestChannelId(event.target.value)}
                  className={workspaceInputClass}
                />
              </WorkspaceField>
              <WorkspaceField label={tf('odoo.config.authSecret', 'Auth Secret')} htmlFor="odoo-test-auth-secret">
                <Input
                  id="odoo-test-auth-secret"
                  type="password"
                  value={testAuthSecret}
                  onChange={(event) => setTestAuthSecret(event.target.value)}
                  autoComplete="off"
                  className={workspaceInputClass}
                />
              </WorkspaceField>
            </div>

            <div className="space-y-4 rounded-2xl border border-gray-100 bg-gray-50/40 p-5">
              <p className="text-sm font-semibold text-gray-900">{tf('odoo.config.productionCredentials', 'Production credentials')}</p>
              <WorkspaceField label={tf('odoo.config.channelId', 'Channel ID')} htmlFor="odoo-production-channel-id">
                <Input
                  id="odoo-production-channel-id"
                  value={productionChannelId}
                  onChange={(event) => setProductionChannelId(event.target.value)}
                  className={workspaceInputClass}
                />
              </WorkspaceField>
              <WorkspaceField label={tf('odoo.config.authSecret', 'Auth Secret')} htmlFor="odoo-production-auth-secret">
                <Input
                  id="odoo-production-auth-secret"
                  type="password"
                  value={productionAuthSecret}
                  onChange={(event) => setProductionAuthSecret(event.target.value)}
                  autoComplete="off"
                  className={workspaceInputClass}
                />
              </WorkspaceField>
            </div>
          </div>
        </div>
      </WorkspaceCard>

      <div className="grid gap-5 xl:grid-cols-2">
        <WorkspaceCard
          icon={<ShieldCheck className="h-6 w-6" />}
          title={tf('odoo.health.title', 'Health')}
          description={tf('odoo.health.description', 'Check whether the Odoo plugin runtime is reachable through the extension gateway.')}
        >
          <div className="space-y-4">
            <StatusLine tone={healthTone}>{healthMessage}</StatusLine>

            {healthPayload ? (
              <div className="grid gap-3 rounded-2xl border border-gray-100 p-4 text-sm text-gray-600">
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.health.plugin', 'Plugin')}</span>
                  <span className="font-medium text-gray-900">{healthPayload.plugin || 'odoo'}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.health.version', 'Version')}</span>
                  <span className="font-medium text-gray-900">{healthPayload.version || 'n/a'}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.health.reportedAt', 'Reported at')}</span>
                  <span className="font-medium text-gray-900">{formatDate(healthPayload.timestamp)}</span>
                </div>
              </div>
            ) : null}

            <Button variant="outline" onClick={() => void checkHealth()} disabled={isLoadingHealth} className={workspaceOutlineButtonClass}>
              {isLoadingHealth ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}{tf('odoo.health.check', 'Check health')}</Button>
          </div>
        </WorkspaceCard>

        <WorkspaceCard
          icon={<RefreshCw className="h-6 w-6" />}
          title={tf('odoo.sync.title', 'Product sync')}
          description={tf('odoo.sync.description', 'Trigger sync jobs and inspect their runtime status from Merchant Admin.')}
        >
          <div className="space-y-4">
            <WorkspaceField label={tf('odoo.sync.productType', 'Product type')} htmlFor="odoo-product-type">
              <Select value={productType} onValueChange={setProductType}>
                <SelectTrigger id="odoo-product-type" className={workspaceSelectTriggerClass}>
                  <SelectValue placeholder={tf('odoo.sync.productTypePlaceholder', 'Select product type')} />
                </SelectTrigger>
                <SelectContent>
                  {['all', 'esim', 'data', 'esim-card', 'ota-card', 'effective_date', 'external_data', 'sign_data'].map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </WorkspaceField>

            <Button onClick={() => void startSync()} disabled={isSyncing} className={workspacePrimaryButtonClass}>
              {isSyncing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Workflow className="mr-2 h-4 w-4" />}{tf('odoo.sync.start', 'Start sync')}</Button>

            <WorkspaceField label={tf('odoo.job.id', 'Job ID')} htmlFor="odoo-job-id">
              <Input
                id="odoo-job-id"
                value={jobId}
                onChange={(event) => setJobId(event.target.value)}
                placeholder={tf('odoo.job.idPlaceholder', 'Paste a sync job id')}
                className={workspaceInputClass}
              />
            </WorkspaceField>

            <Button variant="outline" onClick={() => void loadJob()} disabled={isLoadingJob} className={workspaceOutlineButtonClass}>
              {isLoadingJob ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}{tf('odoo.job.load', 'Load job status')}</Button>

            <StatusLine tone={syncTone}>{syncMessage}</StatusLine>

            {jobPayload ? (
              <div className="grid gap-3 rounded-2xl border border-gray-100 p-4 text-sm text-gray-600">
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.job.job', 'Job')}</span>
                  <span className="font-medium text-gray-900">{jobPayload.jobId}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.job.status', 'Status')}</span>
                  <span className="font-medium text-gray-900">{jobPayload.status || 'unknown'}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.job.productType', 'Product type')}</span>
                  <span className="font-medium text-gray-900">{jobPayload.productType || 'n/a'}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-gray-500">{tf('odoo.job.progress', 'Progress')}</span>
                  <span className="font-medium text-gray-900">
                    {typeof jobPayload.progressDone === 'number' && typeof jobPayload.progressTotal === 'number'
                      ? `${jobPayload.progressDone}/${jobPayload.progressTotal}`
                      : 'n/a'}
                  </span>
                </div>
                {jobPayload.lastError ? (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-red-700">
                    {jobPayload.lastError}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </WorkspaceCard>
      </div>
    </div>
  );
}

export function ShippingNativeWorkspace(props: {
  installationId: string;
  enabled: boolean;
}) {
  const { installationId, enabled } = props;
  const tf = useWorkspaceText();
  const [provider, setProvider] = useState<ShippingProvider>('kuaidi100');
  const [action, setAction] = useState(shippingProviderActions.kuaidi100[0].value);
  const [merchantReference, setMerchantReference] = useState('');
  const [orderId, setOrderId] = useState('');
  const [requestDraft, setRequestDraft] = useState('{}');
  const [responseDraft, setResponseDraft] = useState('');
  const readyMessage = tf('shipping.ready', 'Ready');
  const [statusMessage, setStatusMessage] = useState(readyMessage);
  const [statusTone, setStatusTone] = useState<StatusTone>('default');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Quick Ship (ad-hoc / samples / KOL) + Shipments list state
  const [qsCarrier, setQsCarrier] = useState(() => readShippingPrefs().carrierCode || 'sf');
  const [qsPlatform, setQsPlatform] = useState<'yunyang' | 'kuaidi100'>(() => readShippingPrefs().platform || 'kuaidi100');
  const [qsYunyangReady, setQsYunyangReady] = useState(false);
  const [qsChannelId, setQsChannelId] = useState<string>('');
  const [qsPayMode, setQsPayMode] = useState<'online' | 'offline'>(() => readShippingPrefs().payMode || 'online');
  const [qsPrintMode, setQsPrintMode] = useState<'kuaimai' | 'browser' | 'none'>(() => readShippingPrefs().printMode || 'kuaimai');
  const [qsKuaiMaiSn, setQsKuaiMaiSn] = useState('');
  const [qsRecName, setQsRecName] = useState('');
  const [qsRecMobile, setQsRecMobile] = useState('');
  const [qsRecAddr, setQsRecAddr] = useState('');
  const [qsCargo, setQsCargo] = useState('');
  const [qsWeight, setQsWeight] = useState('1');
  const [qsRemark, setQsRemark] = useState('');
  const [qsSmartText, setQsSmartText] = useState('');
  const [qsSelectedContactId, setQsSelectedContactId] = useState('');
  const [qsBatchRows, setQsBatchRows] = useState<Array<{
    id: string;
    name: string;
    mobile: string;
    address: string;
    status: 'pending' | 'sending' | 'ok' | 'error';
    trackingNumber?: string;
    error?: string;
  }>>([]);
  const [qsBatchRunning, setQsBatchRunning] = useState(false);
  const [qsSaveContact, setQsSaveContact] = useState(false);
  const [qsContacts, setQsContacts] = useState<Array<{
    id: string;
    name: string;
    mobile: string;
    address: string;
  }>>([]);
  const [qsWarehouses, setQsWarehouses] = useState<Array<{
    id: string;
    label: string;
    name: string;
    mobile: string;
    address: string;
  }>>([]);
  const [qsSelectedWarehouseId, setQsSelectedWarehouseId] = useState<string>('default');
  const [qsAddingWarehouse, setQsAddingWarehouse] = useState(false);
  const [qsNewWhLabel, setQsNewWhLabel] = useState('');
  const [qsNewWhName, setQsNewWhName] = useState('');
  const [qsNewWhMobile, setQsNewWhMobile] = useState('');
  const [qsNewWhAddr, setQsNewWhAddr] = useState('');
  const [qsSubmitting, setQsSubmitting] = useState(false);

  const [qsPickupWindow, setQsPickupWindow] = useState<string>('');
  const pickupTimeOptions = useMemo(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmtDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const todayStr = fmtDate(now);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const tomorrowStr = fmtDate(tomorrow);
    const nextHour = now.getHours() + (now.getMinutes() > 15 ? 1 : 0);
    const options: Array<{ value: string; label: string; start: string; end: string }> = [];
    for (let h = Math.max(9, nextHour); h <= 20; h += 2) {
      const endH = Math.min(h + 2, 22);
      const start = `${todayStr} ${pad(h)}:00`;
      const end = `${todayStr} ${pad(endH)}:00`;
      options.push({ value: `${start}|${end}`, label: `今天 ${pad(h)}:00-${pad(endH)}:00`, start, end });
    }
    for (const h of [9, 11, 14, 16, 18]) {
      const endH = h + 2;
      const start = `${tomorrowStr} ${pad(h)}:00`;
      const end = `${tomorrowStr} ${pad(endH)}:00`;
      options.push({ value: `${start}|${end}`, label: `明天 ${pad(h)}:00-${pad(endH)}:00`, start, end });
    }
    return options;
  }, []);
  const selectedPickupTime = useMemo(
    () => pickupTimeOptions.find((opt) => opt.value === qsPickupWindow) ?? null,
    [pickupTimeOptions, qsPickupWindow],
  );

  const CONTACTS_STORAGE_KEY = 'jiffoo_shipping_frequent_contacts_v1';
  const WAREHOUSES_STORAGE_KEY = 'jiffoo_shipping_warehouses_v1';

  useEffect(() => {
    const syncStorage = () => {
      try {
        const raw = window.localStorage.getItem(CONTACTS_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setQsContacts(parsed);
        }
        const whRaw = window.localStorage.getItem(WAREHOUSES_STORAGE_KEY);
        if (whRaw) {
          const parsedWh = JSON.parse(whRaw);
          if (Array.isArray(parsedWh)) setQsWarehouses(parsedWh);
        }
      } catch {
        // ignore storage errors
      }
    };
    syncStorage();
    window.addEventListener('jiffoo:shipping-senders-updated', syncStorage);
    return () => window.removeEventListener('jiffoo:shipping-senders-updated', syncStorage);
  }, []);

  const persistWarehouses = (next: Array<{ id: string; label: string; name: string; mobile: string; address: string }>) => {
    setQsWarehouses(next);
    try {
      window.localStorage.setItem(WAREHOUSES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const selectedWarehouse = useMemo(
    () => qsWarehouses.find((w) => w.id === qsSelectedWarehouseId) ?? null,
    [qsWarehouses, qsSelectedWarehouseId],
  );

  const [qsNewWhSmartText, setQsNewWhSmartText] = useState('');

  const applySmartWarehouseAddress = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      toast.error('请先粘贴寄件地址信息');
      return;
    }
    const parsed = parseChineseAddress(trimmed);
    if (!parsed.name && !parsed.mobile && !parsed.address) {
      toast.error('未能识别出寄件人、手机号或地址，请检查粘贴内容');
      return;
    }
    if (parsed.name) setQsNewWhName(parsed.name);
    if (parsed.mobile) setQsNewWhMobile(parsed.mobile);
    if (parsed.address) setQsNewWhAddr(parsed.address);
    if (!qsNewWhLabel.trim() && parsed.name) {
      setQsNewWhLabel(parsed.name);
    }
    toast.success('已智能识别并填充仓库寄件信息');
  };

  const addWarehouse = () => {
    const label = qsNewWhLabel.trim() || qsNewWhName.trim();
    const name = qsNewWhName.trim();
    const mobile = qsNewWhMobile.trim();
    const address = qsNewWhAddr.trim();
    if (!name || !mobile || !address) {
      toast.error('请填写仓库寄件人姓名、手机和完整地址');
      return;
    }
    const id = `wh_${Date.now()}`;
    persistWarehouses([...qsWarehouses, { id, label, name, mobile, address }]);
    setQsSelectedWarehouseId(id);
    setQsNewWhSmartText('');
    setQsNewWhLabel('');
    setQsNewWhName('');
    setQsNewWhMobile('');
    setQsNewWhAddr('');
    setQsAddingWarehouse(false);
    toast.success(`已新增仓库：${label}`);
  };

  const removeWarehouse = (id: string) => {
    persistWarehouses(qsWarehouses.filter((w) => w.id !== id));
    if (qsSelectedWarehouseId === id) setQsSelectedWarehouseId('default');
  };

  const persistContacts = (next: Array<{ id: string; name: string; mobile: string; address: string }>) => {
    setQsContacts(next);
    try {
      window.localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const saveFrequentContact = (name: string, mobile: string, address: string) => {
    const n = name.trim();
    const m = mobile.trim();
    const a = address.trim();
    if (!n || !m || !a) return;
    const deduped = qsContacts.filter((c) => !(c.name === n && c.mobile === m));
    const next = [{ id: `${Date.now()}`, name: n, mobile: m, address: a }, ...deduped].slice(0, 30);
    persistContacts(next);
  };

  const removeFrequentContact = (id: string) => {
    persistContacts(qsContacts.filter((c) => c.id !== id));
  };
  const [qsQuotes, setQsQuotes] = useState<Array<{
    carrierCode: string;
    carrierName: string;
    available: boolean;
    price: number | null;
    originalPrice?: number | null;
    channelId?: string | null;
    channelName?: string | null;
    error: string | null;
  }>>([]);
  const [qsQuotesLoading, setQsQuotesLoading] = useState(false);

  const fetchPickupQuotes = useCallback(async (addrOverride?: string) => {
    const targetAddr = (addrOverride ?? qsRecAddr).trim();
    if (!enabled || !targetAddr) return;
    setQsQuotesLoading(true);
    try {
      const parsedWeight = Number.parseFloat(qsWeight);
      const res = await shipFormApi.queryPickupQuotes({
        recAddr: targetAddr,
        platform: qsPlatform,
        ...(qsRecName.trim() ? { recName: qsRecName.trim() } : {}),
        ...(qsRecMobile.trim() ? { recMobile: qsRecMobile.trim() } : {}),
        ...(selectedWarehouse ? { sendAddr: selectedWarehouse.address, sendName: selectedWarehouse.name, sendMobile: selectedWarehouse.mobile } : {}),
        ...(Number.isFinite(parsedWeight) && parsedWeight > 0 ? { weight: parsedWeight } : { weight: 1 }),
      });
      const data = unwrapApiResponse<any>(res);
      if (Array.isArray(data?.quotes)) {
        setQsQuotes(data.quotes);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '查询报价失败';
      toast.error(message);
    } finally {
      setQsQuotesLoading(false);
    }
  }, [enabled, qsRecAddr, qsRecName, qsRecMobile, qsWeight, qsPlatform, selectedWarehouse]);

  const applySmartAddress = (rawText: string) => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      toast.error('请先粘贴收件人信息');
      return;
    }
    if (lines.length > 1) {
      const parsed = lines.map((line, idx) => {
        const p = parseChineseAddress(line);
        return {
          id: `b_${Date.now()}_${idx}`,
          name: p.name,
          mobile: p.mobile,
          address: p.address,
          status: 'pending' as const,
        };
      });
      setQsBatchRows(parsed);
      const firstAddr = parsed.find((r) => r.address)?.address;
      if (firstAddr) {
        void fetchPickupQuotes(firstAddr);
      }
      toast.success(`已自动识别为批量寄件（共 ${parsed.length} 条）`);
      return;
    }
    setQsBatchRows([]);
    const parsed = parseChineseAddress(lines[0]);
    if (!parsed.name && !parsed.mobile && !parsed.address) {
      toast.error('未能识别出收件人、手机号或地址，请检查粘贴内容');
      return;
    }
    if (parsed.name) setQsRecName(parsed.name);
    if (parsed.mobile) setQsRecMobile(parsed.mobile);
    if (parsed.address) {
      setQsRecAddr(parsed.address);
      void fetchPickupQuotes(parsed.address);
    }
    toast.success('已智能识别并填充收件信息');
  };
  const [shipments, setShipments] = useState<Array<{
    id: string;
    orderId: string;
    source: 'manual' | 'order';
    state: string;
    logisticsStage?: string;
    logisticsStageLabel?: string;
    latestEventText?: string | null;
    latestEventTime?: string | null;
    trackingEvents?: Array<{ time: string; context: string; location?: string }>;
    canCancel?: boolean;
    trackingNumber: string | null;
    bulkpen: string | null;
    carrierName: string;
    recipientName: string;
    recipientMobile: string;
    cargo: string;
    remark: string;
    createdAt: string;
    pickupLabel: PickupLabelData | null;
  }>>([]);
  const [shipmentsLoading, setShipmentsLoading] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [expandedTrackId, setExpandedTrackId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [labelDims, setLabelDims] = useState({ widthMm: 76, heightMm: 130 });

  const loadShipments = useCallback(async (silent = false) => {
    if (!enabled) return;
    if (!silent) setShipmentsLoading(true);
    try {
      const res = await shipFormApi.listShipments();
      const data = unwrapApiResponse<any>(res);
      if (Array.isArray(data?.items)) setShipments(data.items);
      if (data?.kuaimaiDeviceSn && !qsKuaiMaiSn) setQsKuaiMaiSn(String(data.kuaimaiDeviceSn));
      const savedPrefs = readShippingPrefs();
      if (!savedPrefs.payMode && (data?.pickupPayMode === 'online' || data?.pickupPayMode === 'offline')) {
        setQsPayMode(data.pickupPayMode);
      }
      if (data?.yunyangEnabled) {
        setQsYunyangReady(true);
        if (!savedPrefs.platform) {
          setQsPlatform('yunyang');
        }
      }
      if (data?.labelWidthMm && data?.labelHeightMm) {
        setLabelDims({ widthMm: Number(data.labelWidthMm), heightMm: Number(data.labelHeightMm) });
      }
    } catch {
      // silent when plugin not yet configured
    } finally {
      if (!silent) setShipmentsLoading(false);
    }
  }, [enabled, qsKuaiMaiSn]);

  useEffect(() => {
    void loadShipments();
    if (!enabled) return;
    const timer = setInterval(() => {
      void loadShipments(true);
    }, 60_000);
    return () => clearInterval(timer);
  }, [enabled, loadShipments]);

  const submitQuickShip = async () => {
    if (!enabled) {
      toast.error(tf('shipping.enableFirst', 'Enable the Shipping plugin before running carrier operations.'));
      return;
    }
    if (!qsRecName.trim() || !qsRecMobile.trim() || !qsRecAddr.trim()) {
      toast.error(tf('shipping.referenceRequired', 'Enter recipient name, phone, and address.'));
      return;
    }
    if (qsSaveContact) {
      saveFrequentContact(qsRecName, qsRecMobile, qsRecAddr);
    }
    setQsSubmitting(true);
    try {
      const parsedWeight = Number.parseFloat(qsWeight);
      const res = await shipFormApi.manualPickupPrint({
        platform: qsPlatform,
        ...(qsPlatform === 'yunyang' && qsChannelId ? { channelId: qsChannelId } : {}),
        carrierCode: qsCarrier,
        payMode: qsPayMode,
        printMode: qsPrintMode,
        ...(qsPrintMode === 'kuaimai' && qsKuaiMaiSn.trim() ? { kuaimaiSn: qsKuaiMaiSn.trim() } : {}),
        ...(qsCargo.trim() ? { cargo: qsCargo.trim() } : {}),
        ...(Number.isFinite(parsedWeight) && parsedWeight > 0 ? { weight: parsedWeight } : {}),
        ...(qsRemark.trim() ? { remark: qsRemark.trim() } : {}),
        ...(selectedPickupTime ? { pickupStartTime: selectedPickupTime.start, pickupEndTime: selectedPickupTime.end } : {}),
        recMan: {
          name: qsRecName.trim(),
          mobile: qsRecMobile.trim(),
          printAddr: qsRecAddr.trim(),
        },
        ...(selectedWarehouse ? {
          sendMan: {
            name: selectedWarehouse.name,
            mobile: selectedWarehouse.mobile,
            printAddr: selectedWarehouse.address,
          },
        } : {}),
      });
      const data = unwrapApiResponse<any>(res);
      const tracking = data?.trackingNumber || data?.orderId || 'OK';
      if ((qsPrintMode === 'browser' || data?.kuaimaiError) && data?.pickupLabel) {
        openPickupLabelPrintWindow(data.pickupLabel, {
          widthMm: data?.labelWidthMm || labelDims.widthMm,
          heightMm: data?.labelHeightMm || labelDims.heightMm,
        });
      }
      toast.success(tf('shipping.quickShipSuccess', 'Manual pickup created ({tracking})', { tracking }));
      setQsRecName('');
      setQsRecMobile('');
      setQsRecAddr('');
      setQsRemark('');
      await loadShipments();
    } catch (error) {
      const message = error instanceof Error ? error.message : tf('shipping.failed', 'Operation failed.');
      toast.error(message);
    } finally {
      setQsSubmitting(false);
    }
  };

  const submitBatchShip = async () => {
    if (!enabled) {
      toast.error(tf('shipping.enableFirst', 'Enable the Shipping plugin before running carrier operations.'));
      return;
    }
    const runnable = qsBatchRows.filter((r) => r.status !== 'ok' && r.name.trim() && r.mobile.trim() && r.address.trim());
    if (runnable.length === 0) {
      toast.error('没有可下单的有效收件人记录');
      return;
    }
    setQsBatchRunning(true);
    let okCount = 0;
    const parsedWeight = Number.parseFloat(qsWeight);
    for (const row of runnable) {
      setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: 'sending', error: undefined } : r)));
      if (qsSaveContact) {
        saveFrequentContact(row.name, row.mobile, row.address);
      }
      try {
        const res = await shipFormApi.manualPickupPrint({
          platform: qsPlatform,
          ...(qsPlatform === 'yunyang' && qsChannelId ? { channelId: qsChannelId } : {}),
          carrierCode: qsCarrier,
          payMode: qsPayMode,
          printMode: qsPrintMode,
          ...(qsPrintMode === 'kuaimai' && qsKuaiMaiSn.trim() ? { kuaimaiSn: qsKuaiMaiSn.trim() } : {}),
          ...(qsCargo.trim() ? { cargo: qsCargo.trim() } : {}),
          ...(Number.isFinite(parsedWeight) && parsedWeight > 0 ? { weight: parsedWeight } : {}),
          ...(qsRemark.trim() ? { remark: qsRemark.trim() } : {}),
          ...(selectedPickupTime ? { pickupStartTime: selectedPickupTime.start, pickupEndTime: selectedPickupTime.end } : {}),
          recMan: {
            name: row.name.trim(),
            mobile: row.mobile.trim(),
            printAddr: row.address.trim(),
          },
          ...(selectedWarehouse ? {
            sendMan: {
              name: selectedWarehouse.name,
              mobile: selectedWarehouse.mobile,
              printAddr: selectedWarehouse.address,
            },
          } : {}),
        });
        const data = unwrapApiResponse<any>(res);
        const tracking = data?.trackingNumber || data?.orderId || 'OK';
        okCount += 1;
        setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: 'ok', trackingNumber: tracking } : r)));
      } catch (error) {
        const msg = error instanceof Error ? error.message : '下单失败';
        setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: 'error', error: msg } : r)));
      }
    }
    setQsBatchRunning(false);
    toast.success(`批量下单完成：成功 ${okCount} / ${runnable.length} 单`);
    await loadShipments();
  };

  const handleReprintE31g = async (label: PickupLabelData) => {
    try {
      const res = await shipFormApi.reprintPickupLabel({
        ...(qsKuaiMaiSn.trim() ? { sn: qsKuaiMaiSn.trim() } : {}),
        pickupLabel: label,
      });
      unwrapApiResponse(res);
      toast.success(tf('shipping.reprintSuccess', 'Sent to E31G ({tracking})', { tracking: label.trackingNumber }));
    } catch (error) {
      const message = error instanceof Error ? error.message : tf('shipping.failed', 'Operation failed.');
      toast.error(message);
    }
  };

  const handleCancelShipment = async (item: { id: string; orderId: string; trackingNumber: string | null }) => {
    const label = item.trackingNumber || item.orderId;
    setConfirmCancelId(null);
    setCancellingId(item.id);
    try {
      const res = await shipFormApi.cancelShipment(item.id, '管理员手动撤销寄件');
      unwrapApiResponse(res);
      setShipments((prev) => prev.map((row) => (
        row.id === item.id
          ? { ...row, state: 'CANCELLED', logisticsStage: 'CANCELLED', logisticsStageLabel: '已撤销', canCancel: false }
          : row
      )));
      toast.success(`已撤销寄件订单：${label}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '撤销寄件失败';
      toast.error(message);
    } finally {
      setCancellingId(null);
    }
  };

  const handleTrackShipment = async (item: { id: string; trackingNumber: string | null }) => {
    if (!item.trackingNumber) return;
    setTrackingId(item.id);
    try {
      const res = await shipFormApi.trackShipment(item.id);
      const data = unwrapApiResponse(res);
      setShipments((prev) => prev.map((row) => (
        row.id === item.id
          ? {
              ...row,
              logisticsStage: data.logisticsStage,
              logisticsStageLabel: data.logisticsStageLabel,
              latestEventText: data.latestEventText,
              latestEventTime: data.latestEventTime,
              trackingEvents: data.events,
              canCancel: data.logisticsStage === 'AWAITING_PICKUP' || data.logisticsStage === 'FAILED',
            }
          : row
      )));
      setExpandedTrackId(item.id);
      toast.success(`物流状态已更新：${data.logisticsStageLabel}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '查询物流轨迹失败';
      toast.error(message);
    } finally {
      setTrackingId(null);
    }
  };

  const formatStageBadge = (item: { state: string; logisticsStage?: string; logisticsStageLabel?: string }) => {
    const stage = (item.logisticsStage || '').toUpperCase();
    const raw = (item.state || '').toUpperCase();
    const resolvedStage = stage || (raw === 'CANCELLED' ? 'CANCELLED' : raw === 'COMPLETED' ? 'AWAITING_PICKUP' : 'FAILED');
    const labelMap: Record<string, string> = {
      AWAITING_PICKUP: '待揽收',
      PICKED_UP: '已揽收',
      IN_TRANSIT: '运输中',
      OUT_FOR_DELIVERY: '派送中',
      DELIVERED: '已签收',
      EXCEPTION: '物流异常',
      CANCELLED: '已撤销',
      FAILED: '下单失败',
    };
    const classMap: Record<string, string> = {
      AWAITING_PICKUP: 'border-amber-200 bg-amber-50 text-amber-700',
      PICKED_UP: 'border-cyan-200 bg-cyan-50 text-cyan-700',
      IN_TRANSIT: 'border-blue-200 bg-blue-50 text-blue-700',
      OUT_FOR_DELIVERY: 'border-indigo-200 bg-indigo-50 text-indigo-700',
      DELIVERED: 'border-emerald-200 bg-emerald-50 text-emerald-700',
      EXCEPTION: 'border-red-200 bg-red-50 text-red-700',
      CANCELLED: 'border-slate-200 bg-slate-100 text-slate-500',
      FAILED: 'border-rose-200 bg-rose-50 text-rose-600',
    };
    return {
      label: item.logisticsStageLabel || labelMap[resolvedStage] || '处理中',
      className: classMap[resolvedStage] || 'border-slate-200 bg-slate-50 text-slate-600',
      stage: resolvedStage,
    };
  };

  const availableActions = shippingProviderActions[provider];
  const selectedAction = availableActions.find((item) => item.value === action) || availableActions[0];

  const selectProvider = (nextProvider: ShippingProvider) => {
    setProvider(nextProvider);
    setAction(shippingProviderActions[nextProvider][0].value);
    setResponseDraft('');
    setStatusMessage(readyMessage);
    setStatusTone('default');
  };

  const reject = (message: string) => {
    setStatusMessage(message);
    setStatusTone('error');
    toast.error(message);
  };

  const submitProviderAction = async () => {
    if (!enabled) {
      reject(tf('shipping.enableFirst', 'Enable the Shipping plugin before running carrier operations.'));
      return;
    }

    if (selectedAction.needsMerchantReference && !merchantReference.trim()) {
      reject(tf('shipping.referenceRequired', 'Enter a merchant reference for create operations.'));
      return;
    }
    if (selectedAction.needsMerchantReference && !orderId.trim()) {
      reject(tf('shipping.orderRequired', 'Enter an order ID for create operations.'));
      return;
    }

    let payload: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(requestDraft);
      if (isPlainObject(parsed)) {
        payload = parsed;
      } else {
        reject(tf('shipping.objectRequired', 'The request body must be a JSON object.'));
      }
    } catch {
      reject(tf('shipping.invalidJson', 'The request body is not valid JSON.'));
    }
    if (!payload) return;

    setIsSubmitting(true);
    setResponseDraft('');
    setStatusMessage(tf('shipping.running', 'Running...'));
    setStatusTone('default');

    try {
      const requestBody = selectedAction.needsMerchantReference
        ? { reference: merchantReference.trim(), orderId: orderId.trim(), input: payload }
        : ['tracking-subscribe', 'cancel-order', 'get-tracking'].includes(selectedAction.value)
          ? payload
          : { input: payload };
      const response = await apiClient.post(
        `/extensions/plugin/shipping/api/admin/providers/${selectedAction.endpoint}`,
        requestBody,
        { params: { installationId }, timeout: 120000 }
      );
      const data = unwrapApiResponse<unknown>(response);
      setResponseDraft(JSON.stringify(data, null, 2));
      setStatusMessage(tf('shipping.done', 'Operation completed.'));
      setStatusTone('success');
      toast.success(tf('shipping.actionCompleted', '{action} completed', { action: tf(selectedAction.labelKey, selectedAction.label) }));
    } catch (error) {
      const message = error instanceof Error ? error.message : tf('shipping.failed', 'Operation failed.');
      setStatusMessage(message);
      setStatusTone('error');
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputClass = `${workspaceInputClass} bg-white`;

  return (
    <div className="space-y-6">
      <WorkspaceCard
        icon={<Package className="h-6 w-6" />}
        title={tf('shipping.quickShipTitle', 'Quick Ship (Samples / KOL / Manual)')}
        description={tf('shipping.quickShipDesc', 'Book a Kuaidi100 aggregated pickup and print a 76×130mm E31G label without needing a storefront order.')}
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-blue-900">地址智能识别（单条直接填表，多行自动批量下单）</span>
              <div className="flex items-center gap-2">
                {qsSmartText || qsBatchRows.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-slate-500"
                    onClick={() => {
                      setQsSmartText('');
                      setQsBatchRows([]);
                    }}
                  >
                    清空
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  className="h-7 rounded-lg bg-blue-600 px-3 text-xs text-white hover:bg-blue-700"
                  disabled={!qsSmartText.trim()}
                  onClick={() => applySmartAddress(qsSmartText)}
                >
                  智能识别
                </Button>
              </div>
            </div>
            <Textarea
              value={qsSmartText}
              onChange={(e) => setQsSmartText(e.target.value)}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                if (pasted && pasted.trim().length >= 8) {
                  setTimeout(() => applySmartAddress(pasted), 0);
                }
              }}
              rows={3}
              placeholder={'粘贴收件信息：只填一行即为单个寄件，多行（每行一条）自动识别为批量寄件。\n例如：\n张三 13800138000 广东省深圳市南山区粤海街道白石路3818号\n李四 13900139000 上海市浦东新区张江路88号'}
              className="resize-y rounded-lg border-blue-200 bg-white text-xs"
            />
            {qsBatchRows.length > 0 ? (
              <div className="space-y-2 pt-1">
                <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 bg-slate-50 text-slate-500">
                        <th className="px-2.5 py-2 font-medium">姓名</th>
                        <th className="px-2.5 py-2 font-medium">手机</th>
                        <th className="px-2.5 py-2 font-medium">完整地址</th>
                        <th className="px-2.5 py-2 font-medium">状态</th>
                        <th className="px-2 py-2 text-right font-medium">删</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {qsBatchRows.map((row) => (
                        <tr key={row.id}>
                          <td className="px-2 py-1.5">
                            <Input value={row.name} onChange={(e) => setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r)))} className="h-7 w-20 text-xs" />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input value={row.mobile} onChange={(e) => setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, mobile: e.target.value } : r)))} className="h-7 w-28 text-xs" />
                          </td>
                          <td className="px-2 py-1.5">
                            <Input value={row.address} onChange={(e) => setQsBatchRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, address: e.target.value } : r)))} className="h-7 text-xs" />
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">
                            {row.status === 'ok' ? (
                              <span className="font-mono text-emerald-600">✅ {row.trackingNumber}</span>
                            ) : row.status === 'sending' ? (
                              <span className="text-blue-600">下单中...</span>
                            ) : row.status === 'error' ? (
                              <span className="text-red-500" title={row.error}>❌ {row.error?.slice(0, 14)}</span>
                            ) : (
                              <span className="text-slate-400">待下单</span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right">
                            <button type="button" className="text-slate-400 hover:text-red-500" onClick={() => setQsBatchRows((prev) => prev.filter((r) => r.id !== row.id))}>×</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">已识别 {qsBatchRows.length} 条，将使用下方选定的承运商和发货仓库批量下单</span>
                  <Button
                    type="button"
                    disabled={!enabled || qsBatchRunning}
                    onClick={() => void submitBatchShip()}
                    className={workspacePrimaryButtonClass}
                  >
                    {qsBatchRunning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
                    {qsBatchRunning ? '批量下单中...' : `一键批量下单并打印（${qsBatchRows.filter((r) => r.status !== 'ok').length} 单）`}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">发件人 / 寄件地址</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={qsSelectedWarehouseId}
                  onChange={(e) => setQsSelectedWarehouseId(e.target.value)}
                  className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
                >
                  <option value="default">默认发件人（使用物流设置中的发件人）</option>
                  {qsWarehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.label}（{w.name} · {w.mobile.slice(-4)}）
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-slate-400">可在「配置 → 常用发件人地址簿」中管理</span>
              </div>
            </div>
            {selectedWarehouse ? (
              <p className="text-xs text-slate-500">
                当前寄件：{selectedWarehouse.name} {selectedWarehouse.mobile} · {selectedWarehouse.address}
              </p>
            ) : null}
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">预约上门取件时间</span>
              <select
                value={qsPickupWindow}
                onChange={(e) => setQsPickupWindow(e.target.value)}
                className="h-8 min-w-[220px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
              >
                <option value="">尽快上门（默认）</option>
                {pickupTimeOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">常用收件人</span>
              <div className="flex flex-1 items-center justify-end gap-2 min-w-[240px]">
                <select
                  value={qsSelectedContactId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setQsSelectedContactId(id);
                    const found = qsContacts.find((c) => c.id === id);
                    if (found) {
                      setQsBatchRows([]);
                      setQsRecName(found.name);
                      setQsRecMobile(found.mobile);
                      setQsRecAddr(found.address);
                      void fetchPickupQuotes(found.address);
                      toast.success(`已填入常用联系人：${found.name}`);
                    }
                  }}
                  className="h-8 max-w-full flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
                >
                  <option value="">
                    {qsContacts.length > 0 ? `选择常用收件人（共 ${qsContacts.length} 个）` : '暂无常用收件人（点击下方「仅存为常用」即可保存）'}
                  </option>
                  {qsContacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.mobile} · {c.address}
                    </option>
                  ))}
                </select>
                {qsSelectedContactId ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 px-2 text-xs text-red-500 hover:text-red-600"
                    onClick={() => {
                      removeFrequentContact(qsSelectedContactId);
                      setQsSelectedContactId('');
                      toast.success('已删除常用联系人');
                    }}
                  >
                    删除
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-4">
            <WorkspaceField label={tf('shipping.provider', 'Carrier')} htmlFor="qs-carrier">
              <select
                id="qs-carrier"
                value={qsCarrier}
                onChange={(e) => {
                  setQsCarrier(e.target.value);
                  saveShippingPrefs({ carrierCode: e.target.value });
                }}
                className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="sf">顺丰速运 (SF)</option>
                <option value="jd">京东快递 (JD)</option>
                <option value="yunda">韵达快递</option>
                <option value="zto">中通快递 (ZTO)</option>
                <option value="yto">圆通速递 (YTO)</option>
                <option value="sto">申通快递 (STO)</option>
                <option value="jt">极兔速递 (J&amp;T)</option>
                <option value="deppon">德邦快递</option>
              </select>
            </WorkspaceField>
            <WorkspaceField label="结算方式" htmlFor="qs-pay-mode">
              <select
                id="qs-pay-mode"
                value={qsPayMode}
                onChange={(e) => {
                  const next = e.target.value as 'online' | 'offline';
                  setQsPayMode(next);
                  saveShippingPrefs({ payMode: next });
                }}
                className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="online">线上支付（快递100余额）</option>
                <option value="offline">线下支付（快递员现结）</option>
              </select>
            </WorkspaceField>
            <WorkspaceField label="打印方式" htmlFor="qs-print-mode">
              <select
                id="qs-print-mode"
                value={qsPrintMode}
                onChange={(e) => {
                  const next = e.target.value as 'kuaimai' | 'browser' | 'none';
                  setQsPrintMode(next);
                  saveShippingPrefs({ printMode: next });
                }}
                className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              >
                <option value="kuaimai">快麦 E31G 云打印</option>
                <option value="browser">浏览器打印 (76×130mm)</option>
                <option value="none">仅下单不打印</option>
              </select>
            </WorkspaceField>
            <WorkspaceField label="快麦 E31G SN" htmlFor="qs-sn">
              <Input
                id="qs-sn"
                value={qsKuaiMaiSn}
                onChange={(e) => setQsKuaiMaiSn(e.target.value)}
                placeholder="KME31G..."
                className={inputClass}
              />
            </WorkspaceField>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <WorkspaceField label="收件人姓名" htmlFor="qs-rec-name">
              <Input id="qs-rec-name" value={qsRecName} onChange={(e) => setQsRecName(e.target.value)} className={inputClass} />
            </WorkspaceField>
            <WorkspaceField label="收件人手机" htmlFor="qs-rec-mobile">
              <Input id="qs-rec-mobile" value={qsRecMobile} onChange={(e) => setQsRecMobile(e.target.value)} className={inputClass} />
            </WorkspaceField>
            <WorkspaceField label="重量 (kg)" htmlFor="qs-weight">
              <Input id="qs-weight" type="number" step="0.1" min={0.1} value={qsWeight} onChange={(e) => setQsWeight(e.target.value)} className={inputClass} />
            </WorkspaceField>
          </div>
          <WorkspaceField label="收件人完整地址" htmlFor="qs-rec-addr">
            <Input id="qs-rec-addr" value={qsRecAddr} onChange={(e) => setQsRecAddr(e.target.value)} placeholder="省 市 区 详细地址" className={inputClass} />
          </WorkspaceField>
          <div className="grid gap-4 md:grid-cols-2">
            <WorkspaceField label="物品名称" htmlFor="qs-cargo">
              <Input id="qs-cargo" value={qsCargo} onChange={(e) => setQsCargo(e.target.value)} placeholder="如：测试样品 / 配件" className={inputClass} />
            </WorkspaceField>
            <WorkspaceField label="备注（如：送大V / 测评）" htmlFor="qs-remark">
              <div className="space-y-1.5">
                <Input id="qs-remark" value={qsRemark} onChange={(e) => setQsRemark(e.target.value)} placeholder="可选" className={inputClass} />
                <div className="flex flex-wrap gap-1.5">
                  {['给博主寄的测评样机', '内部测试样品', '商品问题售后补发', '合作伙伴样品', '赠品'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={qsRemark === preset}
                      onClick={() => setQsRemark(preset)}
                      className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            </WorkspaceField>
          </div>
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700">各家快递预估运费（点击卡片直接选用）</span>
                <select
                  value={qsPlatform}
                  onChange={(e) => {
                    const next = e.target.value === 'yunyang' ? 'yunyang' : 'kuaidi100';
                    setQsPlatform(next);
                    saveShippingPrefs({ platform: next });
                    setQsChannelId('');
                    setQsQuotes([]);
                  }}
                  className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
                >
                  <option value="yunyang">云洋聚合{qsYunyangReady ? '（含顺丰 · 已启用）' : '（需在设置中启用）'}</option>
                  <option value="kuaidi100">快递100 聚合</option>
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 rounded-lg px-3 text-xs"
                disabled={!enabled || !qsRecAddr.trim() || qsQuotesLoading}
                onClick={() => void fetchPickupQuotes()}
              >
                {qsQuotesLoading ? <Loader2 className="mr-1.5 h-3 w-3 animate-spin" /> : null}
                {qsQuotesLoading ? '查价中...' : '查各家报价'}
              </Button>
            </div>
            {qsQuotes.length > 0 ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {qsQuotes.map((q, idx) => {
                  const selected = qsCarrier === q.carrierCode && (!q.channelId || qsChannelId === q.channelId);
                  return (
                    <button
                      key={`${q.carrierCode}-${q.channelId || idx}`}
                      type="button"
                      disabled={!q.available}
                      onClick={() => {
                        setQsCarrier(q.carrierCode);
                        saveShippingPrefs({ carrierCode: q.carrierCode, platform: qsPlatform });
                        setQsChannelId(q.channelId || '');
                      }}
                      className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors ${
                        !q.available
                          ? 'cursor-not-allowed border-slate-100 bg-slate-100/60 opacity-50'
                          : selected
                            ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                            : 'border-slate-200 bg-white hover:border-blue-300'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span className="text-xs font-medium text-slate-800">{q.carrierName}</span>
                        {q.available && idx === 0 ? (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">最低</span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className={`text-sm font-bold ${q.available ? 'text-blue-700' : 'text-slate-400'}`}>
                          {q.available && q.price !== null ? `¥${q.price.toFixed(2)}` : (q.error || '暂无报价')}
                        </span>
                        {q.available && q.originalPrice && q.price !== null && q.originalPrice > q.price ? (
                          <span className="text-[10px] text-slate-400 line-through">¥{q.originalPrice.toFixed(2)}</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-400">粘贴或填写收件地址后，点击「查各家报价」即可对比顺丰/京东/韵达等实时协议价。</p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={qsSaveContact}
                onChange={(e) => setQsSaveContact(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>下单同时保存为常用联系人</span>
            </label>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={workspaceOutlineButtonClass}
                disabled={!qsRecName.trim() || !qsRecMobile.trim() || !qsRecAddr.trim()}
                onClick={() => {
                  saveFrequentContact(qsRecName, qsRecMobile, qsRecAddr);
                  toast.success(`已保存常用联系人：${qsRecName.trim()}`);
                }}
              >
                仅存为常用
              </Button>
              <Button
                type="button"
                onClick={submitQuickShip}
                disabled={!enabled || qsSubmitting}
                className={workspacePrimaryButtonClass}
              >
                {qsSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
                {qsSubmitting ? tf('shipping.quickShipSubmitting', 'Booking...') : tf('shipping.quickShipSubmit', 'Book Pickup & Print')}
              </Button>
            </div>
          </div>
        </div>
      </WorkspaceCard>

      <WorkspaceCard
        icon={<Truck className="h-6 w-6" />}
        title={tf('shipping.shipmentsTitle', 'Recent Shipments')}
        description=""
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-400">系统后台每 10 分钟自动同步最新物流状态（页面每分钟自动刷新）</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void loadShipments()} disabled={shipmentsLoading} className={workspaceOutlineButtonClass}>
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${shipmentsLoading ? 'animate-spin' : ''}`} />
              {tf('shipping.shipmentsRefresh', 'Refresh')}
            </Button>
          </div>
          {shipments.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">{tf('shipping.shipmentsEmpty', 'No shipments yet.')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="py-2 pr-3 font-medium">来源 / 单号</th>
                    <th className="py-2 pr-3 font-medium">快递 / 运单号</th>
                    <th className="py-2 pr-3 font-medium">收件人</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shipments.map((item) => {
                    const badge = formatStageBadge(item);
                    const canCancelRow = item.canCancel ?? (badge.stage === 'AWAITING_PICKUP' || badge.stage === 'FAILED');
                    const isExpanded = expandedTrackId === item.id;
                    return (
                    <Fragment key={item.id}>
                    <tr>
                      <td className="py-2.5 pr-3">
                        <Badge variant="outline" className="mr-1.5 text-[10px]">
                          {item.source === 'manual' ? tf('shipping.sourceManual', 'Manual') : tf('shipping.sourceOrder', 'Order')}
                        </Badge>
                        <span className="font-mono text-slate-600">{item.orderId}</span>
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-800">{item.carrierName}</div>
                        <div className="font-mono text-slate-600">{item.trackingNumber || '—'}</div>
                        {item.bulkpen ? <div className="text-[11px] text-blue-600">{item.bulkpen}</div> : null}
                        {item.latestEventText ? (
                          <div className="mt-0.5 max-w-[260px] truncate text-[11px] text-slate-500" title={item.latestEventText}>
                            {item.latestEventTime ? `${item.latestEventTime} · ` : ''}{item.latestEventText}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="text-slate-800">{item.recipientName || '—'} {item.recipientMobile}</div>
                        {item.remark ? <div className="text-slate-400">{item.remark}</div> : null}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-2.5 text-right space-x-1.5 whitespace-nowrap">
                        {item.trackingNumber && badge.stage !== 'CANCELLED' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={trackingId === item.id}
                            onClick={() => {
                              if (isExpanded) {
                                setExpandedTrackId(null);
                              } else if (item.trackingEvents && item.trackingEvents.length > 0) {
                                setExpandedTrackId(item.id);
                              } else {
                                void handleTrackShipment(item);
                              }
                            }}
                          >
                            {trackingId === item.id ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                            {isExpanded ? '收起轨迹' : (item.trackingEvents && item.trackingEvents.length > 0 ? '查看轨迹' : '查物流')}
                          </Button>
                        ) : null}
                        {item.pickupLabel && badge.stage !== 'CANCELLED' ? (
                          <>
                            <Button type="button" variant="outline" size="sm" onClick={() => void handleReprintE31g(item.pickupLabel!)}>
                              {tf('shipping.reprintE31g', 'Reprint E31G')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => openPickupLabelPrintWindow(item.pickupLabel!, { widthMm: labelDims.widthMm, heightMm: labelDims.heightMm })}
                            >
                              {tf('shipping.reprintBrowser', 'Browser Print')}
                            </Button>
                          </>
                        ) : null}
                        {badge.stage === 'CANCELLED' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="border-blue-200 text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                            onClick={() => {
                              setQsBatchRows([]);
                              setQsRecName(item.recipientName || item.pickupLabel?.recipientName || '');
                              setQsRecMobile(item.recipientMobile || item.pickupLabel?.recipientMobile || '');
                              const addr = item.pickupLabel?.recipientAddress || '';
                              if (addr) {
                                setQsRecAddr(addr);
                                void fetchPickupQuotes(addr);
                              }
                              if (item.cargo) setQsCargo(item.cargo);
                              if (item.remark) setQsRemark(item.remark);
                              window.scrollTo({ top: 0, behavior: 'smooth' });
                              toast.success('已回填该笔已撤销订单的收件信息，确认后即可重新下单');
                            }}
                          >
                            重新下单
                          </Button>
                        ) : null}
                        {canCancelRow ? (
                          confirmCancelId === item.id ? (
                            <span className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                disabled={cancellingId === item.id}
                                onClick={() => void handleCancelShipment(item)}
                              >
                                {cancellingId === item.id ? '撤销中...' : '确认撤销'}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={cancellingId === item.id}
                                onClick={() => setConfirmCancelId(null)}
                              >
                                取消
                              </Button>
                            </span>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={cancellingId === item.id}
                              className="text-red-500 hover:bg-red-50 hover:text-red-600"
                              onClick={() => setConfirmCancelId(item.id)}
                            >
                              {cancellingId === item.id ? '撤销中...' : '撤销订单'}
                            </Button>
                          )
                        ) : null}
                      </td>
                    </tr>
                    {isExpanded ? (
                      <tr className="bg-slate-50/70">
                        <td colSpan={5} className="px-4 py-3">
                          <div className="flex items-center justify-between pb-2">
                            <span className="text-xs font-semibold text-slate-700">
                              物流轨迹（{item.carrierName} · {item.trackingNumber}）
                            </span>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                disabled={trackingId === item.id}
                                className="text-xs text-blue-600 hover:text-blue-700 disabled:opacity-50"
                                onClick={() => void handleTrackShipment(item)}
                              >
                                {trackingId === item.id ? '同步中...' : '立即同步'}
                              </button>
                              <button
                                type="button"
                                className="text-xs text-slate-400 hover:text-slate-600"
                                onClick={() => setExpandedTrackId(null)}
                              >
                                收起
                              </button>
                            </div>
                          </div>
                          {item.trackingEvents && item.trackingEvents.length > 0 ? (
                            <ol className="space-y-1.5 border-l-2 border-blue-200 pl-3">
                              {item.trackingEvents.map((ev, idx) => (
                                <li key={`${item.id}_ev_${idx}`} className="text-xs">
                                  <span className="mr-2 font-mono text-[11px] text-slate-400">{ev.time}</span>
                                  <span className={idx === 0 ? 'font-medium text-slate-900' : 'text-slate-600'}>{ev.context}</span>
                                </li>
                              ))}
                            </ol>
                          ) : (
                            <p className="text-xs text-slate-500">{item.latestEventText || '快递员尚未揽收，暂无物流节点'}</p>
                          )}
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </WorkspaceCard>

      <details className="rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5">
        <summary className="cursor-pointer select-none text-xs font-medium text-slate-500 hover:text-slate-800">
          开发者接口调试（高级）
        </summary>
        <div className="mt-4">
          <WorkspaceCard
            icon={<Truck className="h-6 w-6" />}
            title={tf('shipping.title', 'Fulfillment operations')}
            description={tf('shipping.description', 'Run carrier operations through the enabled Shipping instance.')}
          >
      <div className="space-y-6">
        <div className="grid gap-6 md:grid-cols-2">
          <WorkspaceField label={tf('shipping.provider', 'Provider')} htmlFor="shipping-provider">
            <Select value={provider} onValueChange={(value) => selectProvider(value === 'fourpx' ? 'fourpx' : value === 'kuaimai' ? 'kuaimai' : 'kuaidi100')}>
              <SelectTrigger id="shipping-provider" className={workspaceSelectTriggerClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="kuaidi100">Kuaidi100</SelectItem>
                <SelectItem value="kuaimai">{tf('shipping.providerKuaiMai', 'KuaiMai (E31G)')}</SelectItem>
                <SelectItem value="fourpx">4PX</SelectItem>
              </SelectContent>
            </Select>
          </WorkspaceField>
          <WorkspaceField label={tf('shipping.operation', 'Operation')} htmlFor="shipping-action">
            <Select value={selectedAction.value} onValueChange={setAction}>
              <SelectTrigger id="shipping-action" className={workspaceSelectTriggerClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {availableActions.map((item) => (
                  <SelectItem key={item.value} value={item.value}>{tf(item.labelKey, item.label)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </WorkspaceField>
        </div>

        {selectedAction.needsMerchantReference ? (
          <div className="grid gap-6 md:grid-cols-2">
            <WorkspaceField label={tf('shipping.orderId', 'Order ID')} htmlFor="shipping-order-id">
              <Input
                id="shipping-order-id"
                value={orderId}
                onChange={(event) => setOrderId(event.target.value)}
                placeholder="ord_..."
                className={inputClass}
              />
            </WorkspaceField>
            <WorkspaceField label={tf('shipping.merchantReference', 'Merchant reference')} htmlFor="shipping-merchant-reference">
              <Input
                id="shipping-merchant-reference"
                value={merchantReference}
                onChange={(event) => setMerchantReference(event.target.value)}
                placeholder={tf('shipping.referencePlaceholder', 'Stable carrier operation reference')}
                className={inputClass}
              />
            </WorkspaceField>
          </div>
        ) : null}

        <WorkspaceField label={tf('shipping.request', 'Provider request')} htmlFor="shipping-request-body">
          <Textarea
            id="shipping-request-body"
            value={requestDraft}
            onChange={(event) => setRequestDraft(event.target.value)}
            className="min-h-48 rounded-xl border-gray-100 bg-white font-mono text-xs"
            spellCheck={false}
          />
        </WorkspaceField>

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void submitProviderAction()} disabled={isSubmitting || !enabled} className={workspacePrimaryButtonClass}>
            {isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            {tf('shipping.run', 'Run operation')}
          </Button>
          <Badge
            variant="outline"
            className={
              statusTone === 'error'
                ? 'rounded-full border-red-200 bg-red-50 text-red-700'
                : statusTone === 'success'
                  ? 'rounded-full border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'rounded-full border-gray-200 bg-gray-50 text-gray-600'
            }
          >
            {statusMessage}
          </Badge>
        </div>

        {responseDraft ? (
          <WorkspaceField label={tf('shipping.response', 'Response')} htmlFor="shipping-response">
            <pre
              id="shipping-response"
              className="max-h-80 overflow-auto rounded-2xl border border-gray-100 bg-gray-50/60 p-4 text-xs leading-5 text-gray-800"
            >
              {responseDraft}
            </pre>
          </WorkspaceField>
        ) : null}
      </div>
    </WorkspaceCard>
        </div>
      </details>
    </div>
  );
}
