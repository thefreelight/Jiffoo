'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiClient, isAdminApiError, unwrapApiResponse } from '@/lib/api';
import { useAuthStore } from '@/lib/store';
import { useUpdatePluginInstance } from '@/lib/hooks/use-api';
import { useLocale } from 'shared/src/i18n/react';
import { pluginMessage, type PluginLabel } from 'shared/src/i18n/messages/admin-plugins';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

type Change = { action: string; installation: boolean; grant: boolean };
type Grants = { items: Array<{ installationId: string; principalId: string; action: string }> };

export function PluginActionPolicy({ slug, installationId, enabled, actions, permissions }: {
  slug: string; installationId: string; enabled: boolean; actions: string[]; permissions: string[];
}) {
  const locale = useLocale(), user = useAuthStore(state => state.user), update = useUpdatePluginInstance();
  const c = (key: PluginLabel) => pluginMessage(locale, key);
  const [grants, setGrants] = useState<string[] | null>(null), [failure, setFailure] = useState<'denied' | 'failed' | null>(null);
  const [pending, setPending] = useState<Change | null>(null), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setGrants(null); setFailure(null);
    if (!user?.id || !enabled) return;
    try {
      const response = await apiClient.get<Grants>(`/admin/plugin-action-policy/grants?installationId=${encodeURIComponent(installationId)}&principalId=${encodeURIComponent(user.id)}`);
      const result = unwrapApiResponse(response);
      setGrants(result.items.map(item => item.action));
    } catch (error) { setFailure(isAdminApiError(error) && error.status === 403 ? 'denied' : 'failed'); }
  }, [installationId, enabled, user?.id]);
  useEffect(() => { void load(); }, [load]);
  if (!actions.length) return null;
  const confirm = async () => {
    if (!pending || !user?.id) return;
    setBusy(true); setFailure(null);
    try {
      if (pending.installation) {
        const permission = `actions:${pending.action}`;
        const grantedPermissions = pending.grant ? [...new Set([...permissions, permission])] : permissions.filter(value => value !== permission);
        await update.mutateAsync({ slug, installationId, grantedPermissions });
      } else {
        const path = `/admin/plugin-action-policy/grants/${encodeURIComponent(installationId)}/${encodeURIComponent(user.id)}/${encodeURIComponent(pending.action)}`;
        unwrapApiResponse(await (pending.grant ? apiClient.put(path, {}) : apiClient.delete(path)));
      }
      setPending(null); await load();
    } catch (error) { setFailure(isAdminApiError(error) && error.status === 403 ? 'denied' : 'failed'); }
    finally { setBusy(false); }
  };
  return <section aria-label={c('actionPolicy')} className="space-y-3 rounded-lg border border-border p-4">
    <h2 className="font-semibold">{c('actionPolicy')}</h2><p className="text-sm text-muted-foreground">{c('actionPolicyNote')}</p>
    <p className="text-sm">{c('actionPrincipal')}: {user?.username ?? user?.email}</p>
    {failure && <p role="alert">{c(failure === 'denied' ? 'actionPolicyDenied' : 'actionPolicyFailed')}</p>}
    <Button variant="outline" disabled={busy || !enabled} onClick={() => void load()}>{c('actionLoad')}</Button>
    <ul className="space-y-3">{actions.map(action => {
      const installed = permissions.includes(`actions:${action}`), granted = grants?.includes(action) ?? false;
      return <li key={action} className="flex flex-wrap items-center gap-3"><code>{action}</code>
        <Button variant="outline" disabled={busy} onClick={() => setPending({ action, installation: true, grant: !installed })}>{c(installed ? 'actionInstallRevoke' : 'actionInstallGrant')}</Button>
        <Button variant="outline" disabled={busy || grants === null || !enabled || (!installed && !granted)} onClick={() => setPending({ action, installation: false, grant: !granted })}>{c(granted ? 'actionRevoke' : 'actionGrant')}</Button>
      </li>;
    })}</ul>
    <AlertDialog open={pending !== null} onOpenChange={value => { if (!value && !busy) setPending(null); }}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{c('actionConfirm')}</AlertDialogTitle><AlertDialogDescription>{pending && c(pending.installation ? pending.grant ? 'actionInstallGrant' : 'actionInstallRevoke' : pending.grant ? 'actionGrant' : 'actionRevoke')}: {pending?.action}</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><Button variant="outline" disabled={busy} onClick={() => setPending(null)}>{c('actionCancel')}</Button><Button disabled={busy} onClick={() => void confirm()}>{c('actionConfirm')}</Button></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </section>;
}
