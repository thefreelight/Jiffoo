import path from 'node:path';
import { assertTestRootEnvironment } from 'shared/plugin-signing';
import { env } from './config/env';
import { syncBuiltinPlugins } from './core/admin/extension-installer/builtin-sync';
import { redisCache } from './core/cache/redis';
import { flushCompletedPluginMarkers } from './core/storage/completed-plugin-markers';
import { startCoreProcess } from './infra/core-process';
import { pluginSecretsKey } from './core/extensions/shared/config-crypto';
import { fileUrlSecret } from './core/plugin-storage/service';
import { prewarmPluginPackages } from './core/storage/prewarm-plugin-packages';
import { assertThemeTestHooks } from './core/storage/theme-test-hooks';
import { uploadedObjectStore } from './core/storage/uploaded-object-store';

/** Both hosts retry their own settled lease markers after publishing a heartbeat. */
export function startHostProcess(role: 'api' | 'worker'): Promise<void> {
  return startCoreProcess(role, flushCompletedPluginMarkers);
}

export async function initializeHostStorage(): Promise<void> {
  assertThemeTestHooks();
  await uploadedObjectStore.initialize();
}

export function validateHostPluginSecrets(role: 'api' | 'worker', validateRoleSecret?: () => unknown): void {
  assertTestRootEnvironment(env.EXTENSION_TEST_SIGNING_MODE);
  if (env.EXTENSION_TEST_SIGNING_MODE) console.warn(`Test signing mode is enabled for the ${role === 'api' ? 'API' : 'worker'}`);
  pluginSecretsKey();
  validateRoleSecret?.();
  fileUrlSecret();
}

export async function prepareHostPluginPackages(): Promise<void> {
  await syncBuiltinPlugins(path.join(process.cwd(), 'builtin-plugins'));
  await prewarmPluginPackages();
}

export async function disconnectHostRedis(): Promise<void> {
  const client = redisCache.getRawClient();
  // A socket that has already closed cannot emit another end on disconnect.
  const ended = ['end', 'close', 'reconnecting'].includes(client.status) ? Promise.resolve()
    : new Promise<void>(resolve => client.once('end', resolve));
  await redisCache.disconnect();
  await ended;
}
