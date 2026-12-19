import type { PluginInstall } from '@prisma/client';
import { isInstalledSigningRootAllowed } from 'shared/plugin-signing';
import { env } from '@/config/env';
import { ApiError } from '@/utils/api-errors';

type SigningState = Pick<PluginInstall, 'trustLevel' | 'signingRoot' | 'signingRootFingerprint' | 'zipHash'>;
type SigningErrorCode = 'PLUGIN_REINSTALL_REQUIRED' | 'PLUGIN_TEST_SIGNING_DISABLED';

export function isInstalledPublisherVerified(plugin: SigningState): boolean {
  return plugin.trustLevel === 'signed' && plugin.signingRoot === 'official' && pluginSigningError(plugin) === null;
}

export function pluginSigningError(plugin: SigningState): (Error & {
  code: SigningErrorCode; statusCode: number;
}) | null {
  if (plugin.trustLevel !== 'signed') return null;
  const { signingRoot, signingRootFingerprint, zipHash } = plugin;
  let code: SigningErrorCode;
  if (signingRoot === 'test' && !env.EXTENSION_TEST_SIGNING_MODE) {
    code = 'PLUGIN_TEST_SIGNING_DISABLED';
  } else if ((signingRoot === 'official' || signingRoot === 'test')
    && isInstalledSigningRootAllowed(signingRoot, signingRootFingerprint, zipHash)) {
    return null;
  } else {
    code = 'PLUGIN_REINSTALL_REQUIRED';
  }
  return Object.assign(new Error(code), { code, statusCode: 503 });
}

export function assertPluginSigningAllowed(plugin: SigningState): void {
  const error = pluginSigningError(plugin);
  if (error) throw new ApiError(error.code === 'PLUGIN_REINSTALL_REQUIRED' ? 'PLUGIN_REINSTALL_CONFLICT' : 'PLUGIN_TEST_SIGNING_CONFLICT');
}
