import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync, realpathSync, writeFileSync, openSync, closeSync, fsyncSync, renameSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { assertManifest, assertDeployment, sourceDeploymentPolicy, sha256 } from './identity.mjs';
import { deploymentServiceNames, serviceRoles, guardState, verifyBackup } from './backup.mjs';
import { readCoreMigrations, assertCorePrefix, executeCoreMigrations, coreHistorySql } from './core-migrations.mjs';
import { proveDatabaseQuiescence } from './maintenance-proof.mjs';
import { adoptionContext } from './adoption-context.mjs';
import { assertRetainedSiloInitializer, historicalInitializerRoles, readAdoption } from './adoption.mjs';
import { persistRetirementEvidence, readRetirementIntent, remainingRetirementContainers, retiredCompose, retiredInitializers, retirementCompletion, retirementIntent } from './retirement.mjs';

const require = createRequire('/app/apps/api/package.json');
const limit = 128 * 1024 * 1024;
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const fail = message => { throw new Error(message); };
const need = (condition, message) => { if (!condition) fail(message); };
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const hash = value => sha256(Buffer.from(JSON.stringify(value)));
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(item => canonicalJson(item)).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function planDigest(plan) {
  const { digest, boots, paths, ...stable } = plan;
  const { token, confirmation, ...stablePaths } = paths;
  return sha256(Buffer.from(canonicalJson({ ...stable, paths: stablePaths })));
}
export function confirmedPlan(plan) {
  need(plan.digest===planDigest(plan),'Plan digest mismatch');
  if (plan.adoption) {
    need(plan.paths.confirmation === plan.digest, 'Adopted update confirmation must equal PLAN_SHA256; use --confirm');
    if (plan.retire || plan.adoption.retired) assertRetirementUpdate(plan);
    else assertAdoptionIsReadOnly(plan);
  }
  need(!plan.migrations.length && !plan.packages.some(item=>item.pending.length || item.provisionNamespace) || plan.paths.confirmation===plan.digest,'Migration confirmation must equal PLAN_SHA256; use --confirm');
  need(!plan.environmentAdditions.length || plan.paths.confirmation===plan.digest,'Added environment confirmation must equal PLAN_SHA256; use --confirm');
  need(!plan.initializerIsolation?.length || plan.paths.confirmation===plan.digest,'Initializer isolation confirmation must equal PLAN_SHA256; use --confirm');
  need(!plan.restartPolicyChanges?.length || plan.paths.confirmation===plan.digest,'Runtime recovery confirmation must equal PLAN_SHA256; use --confirm');
  need(!plan.loggingChanges?.length || plan.paths.confirmation===plan.digest,'Log retention confirmation must equal PLAN_SHA256; use --confirm');
  need(!plan.shopNetworkAdoption || plan.paths.confirmation===plan.digest,'Shop network confirmation must equal PLAN_SHA256; use --confirm');
}

function assertRetirementUpdate(plan) {
  need(!plan.packages.length && !plan.environmentAdditions.length &&
    !plan.restartPolicyChanges.length && !plan.loggingChanges.length && !plan.shopNetworkAdoption,
  'Retirement updates cannot change uploaded plugins or unrelated configuration');
  if (plan.retire) {
    need(!plan.adoption.retired && !plan.migrations.length, 'Initializer retirement cannot be combined with Core migration');
    need(plan.initializerIsolation.length === 2, 'Retirement requires both initializer isolation changes');
  } else {
    need(!plan.initializerIsolation.length, 'Retired configuration cannot be converted again');
    requiresRetiredCoreMigration(plan);
  }
}

export function requiresRetiredCoreMigration(plan) {
  if (!plan.adoption || !plan.migrations.length) return false;
  const proof = plan.adoption.retired;
  need(!plan.retire && proof && canonicalJson(proof.services) === canonicalJson(retiredInitializers) &&
    [proof.intentSha256, proof.completionSha256].every(value => /^[a-f0-9]{64}$/.test(value ?? '')),
  'Core migration requires completed initializer retirement');
  need(!plan.reusedBackupSha256, 'Retired Core migration requires a fresh backup');
  return true;
}

export function assertAdoptionIsReadOnly(plan) {
  need(plan.migrations.length === 0 && plan.packages.length === 0, 'An adopted update must not migrate, provision, or replace packages');
  need(!plan.environmentAdditions.length && !plan.initializerIsolation?.length && !plan.restartPolicyChanges.length && !plan.loggingChanges.length && !plan.shopNetworkAdoption,
    'An adopted update must preserve the accepted executable configuration');
}

export function assertRecoveryState({ project, journal, plan, paths, priorConfig, nextConfig }) {
  need(journal.version === 2 && journal.project === project && journal.planHash === planDigest(plan) && plan.digest === journal.planHash, 'Update journal or plan integrity mismatch');
  need(journal.priorConfigHash === hash(priorConfig) && journal.nextConfigHash === hash(nextConfig), 'Recorded deployment configuration checksum mismatch');
  for (const key of ['current','target','state','backup']) need(paths[key] === journal.paths[key], 'Resume paths differ from the recorded update');
}
const migrationInventory = () => readCoreMigrations('/app/apps/api/prisma/migrations');
const identities = sources => sources.map(({ name, checksum }) => ({ name, checksum }));
function record(event) {
  const journal = json('/state/journal.json');
  journal.events.push({ sequence: journal.events.length + 1, at: new Date().toISOString(), ...event });
  durableJson('/state/journal.json', journal);
}
function migrationEvent(event) {
  const journal = json('/state/journal.json');
  const plan=json('/state/plan.json');confirmedPlan(plan);
  need(journal.planHash===plan.digest,'Migration plan integrity mismatch');
  need(journal.auditHash && journal.backupHash, 'Migration requires durable pre-write audit and backup evidence');
  record({ ...event, planHash: journal.planHash, auditHash: journal.auditHash, backupHash: journal.backupHash });
}

export function durableJson(path, value) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  const fd = openSync(temporary, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(value) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

function inventory(root) {
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
    const path = resolve(root, entry.name, 'migration.sql');
    need(!lstatSync(path).isSymbolicLink(), 'Migration symlinks are forbidden');
    return { name: entry.name, checksum: sha256(readFileSync(path)) };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export function assertNoMigrations(history, target) {
  need(history.length <= target.length && history.every((row, index) => row.migration_name === target[index]?.name && row.checksum === target[index]?.checksum && row.finished_at && !row.rolled_back_at), 'Core migration history mismatch; update refused');
  need(history.length === target.length, 'Target needs a migration-capable update (B16c2); pending Core migrations are not supported');
}

function release(directory, mode, expectedDeploymentFiles) {
  const result = json(resolve(directory, 'release.json'));
  assertManifest(result, result.sourceCommit, mode === 'acceptance', expectedDeploymentFiles); assertDeployment(result, directory);
  return result;
}

function environment(containers) {
  const api = containers.find(c => c.Config?.Labels?.['com.docker.compose.service'] === 'api-1');
  need(api, 'Installed API identity is missing');
  return Object.fromEntries(api.Config.Env.map(item => { const index = item.indexOf('='); return [item.slice(0, index), item.slice(index + 1)]; }));
}

function configuredClient(containers, queryTimeout = 60000) {
  const env = environment(containers), url = new URL(env.DATABASE_URL);
  // The helper shares only PostgreSQL's network namespace, never the Docker socket.
  url.hostname = '127.0.0.1'; url.port = '5432';
  for (const name of ['schema', 'connection_limit', 'pool_timeout']) url.searchParams.delete(name);
  url.searchParams.set('application_name', 'jiffoo-host-update');
  const { Client } = require('pg');
  return new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000, query_timeout: queryTimeout });
}

async function database(containers, action, queryTimeout = 60000) {
  const client = configuredClient(containers,queryTimeout); client.on('error', () => undefined);
  try { await client.connect(); writeFileSync('/work/audit-reached', 'connected\n', { mode: 0o600 }); return await action(client); } finally { await client.end(); }
}

function configureRuntime(containers) {
  const env = environment(containers);
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  const url = new URL(env.DATABASE_URL); url.hostname = '127.0.0.1'; url.port = '5432';
  process.env.DATABASE_URL = url.toString();
  process.chdir('/app/apps/api');
}

function builtinManifests(root, filename) {
  return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => json(resolve(root, entry.name, filename)));
}

async function pluginPlan(client, packages) {
  const { checkPluginApiCompatibility } = require('/app/apps/api/dist/core/extensions/shared/plugin-compatibility.js');
  const installed = (await client.query('SELECT slug, version, "zipHash", "manifestJson", "publisherId", "trustLevel" FROM public.plugin_installs WHERE "deletedAt" IS NULL ORDER BY slug')).rows;
  const targets = new Map();
  const { inspectPluginUpload, uploadOperation, assertPluginPackageHistory } = packages ? require('/app/apps/api/dist/core/admin/extension-installer/plugin-upload.js') : {};
  if (packages) for (const entry of readdirSync(packages, { withFileTypes: true })) {
    need(entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith('.zip'), 'Target plugin directory must contain only regular ZIP files');
    const path = resolve(packages, entry.name), bytes = readFileSync(path);
    const inspected = await inspectPluginUpload(bytes);
    need(!targets.has(inspected.manifest.slug), 'Duplicate target plugin slug');
    const current = installed.find(row => row.slug === inspected.manifest.slug);
    need(current, 'Target plugin must already be installed');
    need(inspected.publisher || current.zipHash === inspected.hash, 'Changed unsigned plugin requires separate merchant confirmation; use the Admin plugin flow');
    uploadOperation(inspected, { ...current, deletedAt: null }); await assertPluginPackageHistory(inspected);
    const namespace = (await client.query('SELECT id, "provisionedAt" FROM public.plugin_namespaces WHERE slug=$1', [inspected.manifest.slug])).rows[0];
    const applied = namespace ? (await client.query('SELECT "migrationId" AS id, "order", path, sha256 FROM public.plugin_migration_successes WHERE "namespaceId"=$1 ORDER BY "order"', [namespace.id])).rows : [];
    const { validatePluginMigrations } = require('shared/plugin-signing');
    const declarations = validatePluginMigrations(inspected.manifest.database, inspected.files, applied);
    const provisionNamespace = Boolean(inspected.manifest.database) && !namespace?.provisionedAt;
    targets.set(inspected.manifest.slug, { filename: entry.name, hash: inspected.hash, manifest: inspected.manifest, manifestDigest: inspected.manifestDigest, changed: current.zipHash !== inspected.hash, applied, provisionNamespace, pending: declarations.slice(applied.length) });
  }
  const builtins = builtinManifests('/app/apps/api/builtin-plugins', 'manifest.json');
  for (const manifest of builtins) need(!manifest.database, 'Target needs a migration-capable update (B16c2); builtin database declarations are not supported');
  for (const row of installed) {
    const manifest = targets.get(row.slug)?.manifest ?? builtins.find(item => item.slug === row.slug) ?? row.manifestJson;
    need(manifest && checkPluginApiCompatibility(manifest).compatible, 'Installed plugin is incompatible with target API: ' + row.slug);
  }
  return { installed, packages: [...targets.values()].sort((a, b) => a.manifest.slug.localeCompare(b.manifest.slug)), pluginSlugs: [...new Set([...builtins.map(row => row.slug), ...targets.keys()])].sort(), themeSlugs: builtinManifests('/app/apps/api/builtin-themes', 'theme.json').map(row => row.slug).sort() };
}

export function assertEnvironmentUpgrade(current = {}, target = {}) {
  need(Object.entries(current).every(([key, value]) => Object.hasOwn(target, key) && target[key] === value), 'Existing application environment cannot be changed or removed during update');
  return Object.keys(target).filter(key => !Object.hasOwn(current, key)).sort();
}

const isolatedInitializers = ['db-init', 'silo-volume-init'];

export function initializerEnvironmentChange(service, current = {}, target = {}, legacyBackend = {}) {
  need(isolatedInitializers.includes(service), 'Unsupported initializer isolation service');
  if (canonicalJson(current) === canonicalJson(target)) return [];
  const url = current.DATABASE_URL;
  const expected = service === 'db-init' ? { DATABASE_URL: url } : {};
  need(typeof url === 'string' && url.length > 0
    && canonicalJson(current) === canonicalJson(legacyBackend)
    && canonicalJson(target) === canonicalJson(expected), 'Unsupported initializer environment change: ' + service);
  return Object.keys(current).filter(key => !Object.hasOwn(expected, key)).sort();
}

export function assertInitializerEnvironment(service, definition, image, actual) {
  const fromRows = rows => Object.fromEntries((rows ?? []).map(row => {
    const delimiter = row.indexOf('=');
    need(delimiter > 0, 'Invalid initializer environment inspection');
    return [row.slice(0, delimiter), row.slice(delimiter + 1)];
  }));
  const expected = { ...fromRows(image.Config.Env), ...Object.fromEntries(
    Object.entries(definition.environment ?? {}).map(([key, value]) => [key, String(value).replaceAll('$$', '$')])) };
  need(canonicalJson(expected) === canonicalJson(fromRows(actual.Config.Env)), 'Initializer environment differs from verified configuration: ' + service);
}

export function assertInstalledImage(container, configuredImage, expected) {
  need(/^sha256:[a-f0-9]{64}$/.test(expected) && container.Image === expected && Array.isArray(configuredImage) && configuredImage.length === 1 && configuredImage[0].Id === expected, 'Installed image differs from the current release');
}

const recoveryServices = new Set(['api-1', 'api-2', 'api-lb', 'edge', 'admin', 'shop', 'worker-1', 'worker-2', 'postgres', 'redis', 'silo']);

export function isRestartPolicyAdoption(service, current, target) {
  return recoveryServices.has(service) && (current === undefined || current === 'no') && target === 'unless-stopped';
}

export function isLogRetentionAdoption(current, target) {
  return current === undefined && canonicalJson(target) ===
    canonicalJson({ driver: 'json-file', options: { 'max-size': '20m', 'max-file': '5' } });
}

/** Only the canonical move off the API LB sandbox may cross this upgrade guard. */
export function normalizeShopNetworkAdoption(left, right, coreNetwork) {
  const subnet = coreNetwork?.ipam?.config?.[0]?.subnet;
  const match = typeof subnet === 'string' && /^(\d+\.\d+\.\d+)\.0\/24$/.exec(subnet);
  const oldDependency = left.depends_on?.['api-lb'];
  const newDependency = right.depends_on?.['api-lb'];
  if (!match || left.network_mode !== 'service:api-lb' || left.networks !== undefined || right.network_mode !== undefined
    || left.ports?.length || right.ports?.length || Object.keys(right.networks ?? {}).join() !== 'core'
    || Object.keys(right.networks.core ?? {}).join() !== 'ipv4_address'
    || right.networks.core.ipv4_address !== `${match[1]}.12`
    || oldDependency?.condition !== 'service_healthy' || oldDependency.restart !== true
    || newDependency?.condition !== 'service_healthy' || newDependency.restart !== undefined) return false;
  delete left.network_mode;
  delete right.networks;
  delete oldDependency.restart;
  return true;
}

function assertConfiguration(current, target, source, destination, containers, project, adoption) {
  const historical = adoption?.historical ?? [];
  const roles = deploymentServiceNames(adoption).sort().join();
  const environmentAdditions = [];
  const initializerIsolation = [];
  const restartPolicyChanges = [];
  const loggingChanges = [];
  let shopNetworkAdoption = false;
  need(current.name === project && target.name === project, 'Compose project identity mismatch');
  need(Object.keys(current.services).sort().join() === roles && Object.keys(target.services).sort().join() === roles, 'Unsupported service inventory');
  need(hash(current.volumes) === hash(target.volumes) && hash(current.networks) === hash(target.networks), 'Base volume or network changes are not supported');
  for (const role of ['postgres', 'redis', 'silo', 'nginx']) need(hash(source.images[role]) === hash(destination.images[role]), 'Base service image changes are not supported: ' + role);
  for (const [name, service] of Object.entries(current.services)) {
    const matches = containers.filter(c => c.Config.Labels['com.docker.compose.service'] === name && c.Config.Labels['com.docker.compose.oneoff'] !== 'True');
    need(matches.length === 1, 'Installed service inventory is ambiguous: ' + name);
    const role = serviceRoles[name], expected = json('/work/current-' + role + '.json')[0].Id;
    const installed = json('/work/config-' + name + '.json');
    if (historical.includes(name)) {
      // Only the shared adoption validator may attest completed historical
      // containers. Their current executable image is still checked here.
      need(installed.length === 1 && installed[0].Id === expected, 'Executable initializer image differs from the verified release: ' + name);
    } else assertInstalledImage(matches[0], installed, expected);
    if (['backend','admin','shop'].includes(role)) need(target.services[name].image === destination.images[role].reference, 'Target application image differs from the verified release');
    else need(target.services[name].image === service.image, 'Base service image reference changes are not supported: ' + name);
    const left = structuredClone(service), right = structuredClone(target.services[name]);
    delete left.build; delete right.build; delete left.image; delete right.image;
    if (name === 'shop') shopNetworkAdoption = normalizeShopNetworkAdoption(left, right, current.networks?.core);
    if (isRestartPolicyAdoption(name, left.restart, right.restart)) {
      restartPolicyChanges.push({ service: name, from: left.restart ?? 'no', to: right.restart });
      delete left.restart;
      delete right.restart;
    }
    if (isLogRetentionAdoption(left.logging, right.logging)) {
      loggingChanges.push({ service: name, logging: right.logging });
      delete right.logging;
    }
    if (isolatedInitializers.includes(name)) {
      const keys = initializerEnvironmentChange(name, left.environment, right.environment, current.services['api-1'].environment);
      if (keys.length) initializerIsolation.push({ service: name, keys });
      delete left.environment; delete right.environment;
    } else if (['backend', 'admin', 'shop'].includes(role)) {
      const keys = assertEnvironmentUpgrade(left.environment, right.environment);
      if (keys.length) environmentAdditions.push({ service: name, keys });
      for (const key of keys) delete right.environment[key];
      if (!left.environment) delete right.environment;
    }
    for (const config of [left, right]) for (const volume of config.volumes ?? []) if (volume.type === 'bind') {
      for (const root of ['/current/', '/target/']) if (volume.source.startsWith(root)) volume.source = '@release/' + volume.source.slice(root.length);
    }
    need(hash(left) === hash(right), 'Application configuration changes are not supported: ' + name);
  }
  return { environmentAdditions, initializerIsolation, restartPolicyChanges, loggingChanges, shopNetworkAdoption };
}

const releaseImages = side => Object.fromEntries([...new Set(Object.values(serviceRoles))].map(role => [role, json(`/work/${side}-${role}.json`)]));
const adoptionToolingDigest = () => readFileSync('/work/adoption-tooling.sha256', 'utf8').trim();

function existingAdoption(project, config, containers, selection) {
  if (!existsSync('/work/adoption.json')) return null;
  const result = adoptionContext(project, config, containers, releaseImages(selection), selection);
  need(result && /^[a-f0-9]{64}$/.test(result.digest) && /^[a-f0-9]{64}$/.test(adoptionToolingDigest()), 'Invalid adoption tooling or receipt identity');
  return result;
}

function revalidateAdoption(project, containers, plan, side) {
  const config = json('/state/' + (plan.retire && !existsSync('/retirement') && side === 'current' ? 'prior-v1-config.json' : side === 'current' ? 'prior-config.json' : 'next-config.json'));
  if (plan.retire && !existsSync('/retirement') && side === 'current')
    need(json('/state/journal.json').priorV1ConfigHash === hash(config), 'Historical configuration checksum mismatch');
  const adoption = existingAdoption(project, config, containers, side);
  need(Boolean(adoption) === Boolean(plan.adoption), 'Adoption receipt does not match the confirmed update');
  if (adoption) {
    need(plan.adoption.receiptSha256 === adoption.digest && plan.adoption.toolingSha256 === adoptionToolingDigest()
      && sha256(readFileSync('/state/adoption.json')) === adoption.digest, 'Adoption receipt or tooling changed after confirmation');
    if (plan.adoption.retired) need(canonicalJson(adoption.retired) === canonicalJson(plan.adoption.retired), 'Retirement state changed after update planning');
    if (plan.retire && adoption.retired) need(adoption.retired.intentSha256 === json('/state/journal.json').retirementIntentHash,
      'Retirement state does not belong to this operation');
  }
  return adoption;
}

const adoptedConfigBinds = {
  'api-lb': { '/etc/nginx/nginx.conf': 'api-lb.conf' },
  edge: {
    '/etc/nginx/templates/nginx.conf.template': 'edge.conf.template',
    '/docker-entrypoint.d/15-edge-hosts.envsh': '15-edge-hosts.envsh',
  },
};

export function adoptedEngineBindPath(path) {
  const windows = /^(?:\/(?:run\/desktop\/)?mnt\/(?:host\/)?([a-z])\/|([a-z]):[\\/])(.*)$/i.exec(path);
  return windows ? `/run/desktop/mnt/host/${(windows[1] ?? windows[2]).toLowerCase()}/${windows[3].replaceAll('\\', '/')}` : path;
}

export function checkAdoptedRuntime(config, containers, images, project, historical, bindFiles, alternateImages, adoption) {
  need(canonicalJson([...historical].sort()) === canonicalJson(adoption?.retired ? ['silo-init'] : Object.keys(historicalInitializerRoles).sort()), 'Unreviewed historical service exemptions');
  const own = containers.filter(c => c.Config?.Labels?.['io.jiffoo.host-helper'] !== 'true');
  const services = deploymentServiceNames(adoption);
  need(own.length === services.length, 'Unexpected adopted project container inventory');
  const expectedNetwork = config.networks?.core?.name;
  const envEntries = rows => Object.fromEntries((rows ?? []).map(item => { const eq = item.indexOf('='); return [item.slice(0, eq), item.slice(eq + 1)]; }));
  const unescape = value => String(value).replaceAll('$$', '$');
  const memoryBytes = value => {
    const match = /^(\d+)([bkmg])?b?$/i.exec(String(value ?? '0'));
    const scale = { b: 0, k: 1, m: 2, g: 3 };
    return match ? Number(match[1]) * (1024 ** scale[match[2]?.toLowerCase() ?? 'b']) : NaN;
  };
  const mountPath = adoptedEngineBindPath;
  const verifiedBindHash = path => bindFiles[path] ?? Object.entries(bindFiles).find(([source]) => mountPath(source) === mountPath(path))?.[1];
  function bindMatches(service, expected, actual) {
    const tracked = adoptedConfigBinds[service]?.[expected.target];
    if (!tracked) return mountPath(actual.Source) === mountPath(expected.source);
    const prior = bindFiles[`/current/deploy/compose/${tracked}`], next = bindFiles[`/target/deploy/compose/${tracked}`];
    return /^[a-f0-9]{64}$/.test(prior ?? '') && prior === next && verifiedBindHash(actual.Source) === prior
      && (verifiedBindHash(expected.source) === prior || mountPath(expected.source) === mountPath(actual.Source));
  }
  for (const service of services) {
    const role = serviceRoles[service];
    const matching = own.filter(c => c.Config?.Labels?.['com.docker.compose.service'] === service);
    need(matching.length === 1, 'Adopted service instance is ambiguous: ' + service);
    const actual = matching[0], definition = config.services[service];
    need(actual.Config.Labels['com.docker.compose.project'] === project && actual.Config.Labels['com.docker.compose.oneoff'] === 'False', 'Wrong adopted service ownership: ' + service);
    if (historical.includes(service)) continue;
    const verified = [images[role][0], alternateImages?.[role]?.[0]].find(spec => spec?.Id === actual.Image);
    need(verified, 'Unexplained active service image mismatch: ' + service);
    const expectedEnv = { ...envEntries(verified.Config?.Env), ...Object.fromEntries(Object.entries(definition.environment ?? {}).map(([key, value]) => [key, unescape(value)])) };
    const imageCommand = definition.command?.map(unescape) ?? verified.Config.Cmd ?? [];
    const imageEntryPoint = definition.entrypoint?.map(unescape) ?? verified.Config.Entrypoint ?? [];
    need(canonicalJson(envEntries(actual.Config.Env)) === canonicalJson(expectedEnv)
      && canonicalJson(actual.Config.Cmd ?? []) === canonicalJson(imageCommand)
      && canonicalJson(actual.Config.Entrypoint ?? []) === canonicalJson(imageEntryPoint)
      && (actual.Config.User ?? '') === (definition.user ?? verified.Config.User ?? '')
      && (actual.Config.WorkingDir ?? '') === (definition.working_dir ?? verified.Config.WorkingDir ?? ''),
    'Installed environment or command differs from adopted definition: ' + service);
    const host = actual.HostConfig;
    const sameSorted = (first, second) => canonicalJson([...(first ?? [])].sort()) === canonicalJson([...(second ?? [])].sort());
    need((definition.restart ?? 'no') === (host?.RestartPolicy?.Name || 'no')
      && Boolean(definition.read_only) === Boolean(host?.ReadonlyRootfs)
      && Boolean(definition.init) === Boolean(host?.Init)
      && !host?.Privileged && !host.Devices?.length && !host.DeviceRequests?.length
      && !host.PidMode && !host.UTSMode && host.IpcMode !== 'host'
      && sameSorted(definition.cap_add, host.CapAdd) && sameSorted(definition.cap_drop, host.CapDrop) && sameSorted(definition.security_opt, host.SecurityOpt)
      && sameSorted(definition.tmpfs, Object.keys(host.Tmpfs ?? {})),
    'Installed restart or write policy differs from the adopted definition: ' + service);
    need(memoryBytes(definition.mem_limit) === (host.Memory ?? 0) && Number(definition.cpus ?? 0) * 1e9 === (host.NanoCpus ?? 0)
      && (!definition.logging || definition.logging.driver === host.LogConfig?.Type
        && canonicalJson(definition.logging.options ?? {}) === canonicalJson(host.LogConfig?.Config ?? {})),
    'Installed resource or log policy differs from the adopted definition: ' + service);
    need(expectedNetwork && host.NetworkMode === expectedNetwork && Object.keys(actual.NetworkSettings?.Networks ?? {}).join() === expectedNetwork,
      'Installed network attachments differ from the adopted definition: ' + service);
    const fixedIp = definition.networks?.core?.ipv4_address;
    const endpoint = actual.NetworkSettings.Networks[expectedNetwork];
    if (fixedIp) need(endpoint.IPAMConfig?.IPv4Address === fixedIp && (!actual.State.Running || endpoint.IPAddress === fixedIp),
      'Installed fixed address differs from the adopted definition: ' + service);
    const expectedPorts = (definition.ports ?? []).map(port => `${port.target}/${port.protocol ?? 'tcp'}|${port.host_ip ?? ''}|${port.published}`);
    const actualPorts = Object.entries(host.PortBindings ?? {}).flatMap(([port, bindings]) => (bindings ?? []).map(bind => `${port}|${bind.HostIp}|${bind.HostPort}`));
    need(sameSorted(actualPorts, expectedPorts), 'Installed port bindings differ from the adopted definition: ' + service);
    const actualMounts = (actual.Mounts ?? []).filter(mount => ['bind', 'volume'].includes(mount.Type));
    const configuredMounts = (definition.volumes ?? []).filter(mount => ['bind', 'volume'].includes(mount.type));
    need(actualMounts.length === configuredMounts.length && configuredMounts.every(mount => actualMounts.some(actualMount =>
      actualMount.Type === mount.type && actualMount.Destination === mount.target && actualMount.RW === !mount.read_only
      && (mount.type === 'volume' ? actualMount.Name === config.volumes?.[mount.source]?.name : bindMatches(service, mount, actualMount)))),
    'Installed mounts differ from the adopted definition: ' + service);
  }
}

const adoptedBindHashes = () => json('/work/adoption-bind-hashes.json');

async function assertBuiltInPackageParity(client, allowUpgrade = false) {
  const { packBuiltinPlugin } = require('/app/apps/api/dist/core/admin/extension-installer/builtin-package.js');
  const queries = [
    ['/app/apps/api/builtin-plugins', 'manifest.json', 'SELECT slug, version, "zipHash" AS hash FROM public.plugin_installs WHERE source=\'builtin\' AND "deletedAt" IS NULL ORDER BY slug'],
    ['/app/apps/api/builtin-themes', 'theme.json', 'SELECT slug, version, "packageHash" AS hash FROM public.themes WHERE source=\'builtin\' ORDER BY slug'],
  ];
  for (const [root, filename, query] of queries) {
    const actual = (await client.query(query)).rows;
    const expected = await Promise.all(readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(async entry => {
      const directory = resolve(root, entry.name), { slug, version } = json(resolve(directory, filename));
      return { slug, version, hash: (await packBuiltinPlugin(directory)).hash };
    }));
    expected.sort((a, b) => a.slug.localeCompare(b.slug));
    if (!allowUpgrade) need(canonicalJson(expected) === canonicalJson(actual), 'Target built-in package hashes differ from installed packages');
    else {
      const { compareVersions } = require('/app/apps/api/dist/core/extensions/shared/version-utils.js');
      need(expected.length === actual.length && expected.every((item, i) => item.slug === actual[i].slug &&
        (item.version === actual[i].version && item.hash === actual[i].hash ||
          /^\d+\.\d+\.\d+$/.test(item.version) && /^\d+\.\d+\.\d+$/.test(actual[i].version) &&
          compareVersions(item.version, actual[i].version) > 0)), 'Retirement update requires exact or explicitly higher built-in identities');
    }
  }
}

async function adoptionDatabaseState(client, allowManaged = false) {
  const result = await client.query(`SELECT jsonb_build_object(
    'plugins',(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.slug) FROM (SELECT slug,version,source,"zipHash","deletedAt" FROM public.plugin_installs) p),
    'themes',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.slug) FROM (SELECT slug,version,source,"packageHash" FROM public.themes) t),
    'activeThemes',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.target) FROM (SELECT target,slug,"packageHash" FROM public.theme_active) t),
    'namespaces',(SELECT jsonb_agg(jsonb_build_array(n.slug,n."schemaName",p.oid,n."provisionedAt") ORDER BY n.slug)
      FROM public.plugin_namespaces n LEFT JOIN pg_namespace p ON p.nspname=n."schemaName"),
    'migrationLedger',(SELECT jsonb_agg(to_jsonb(m) ORDER BY m."namespaceId",m."order")
      FROM public.plugin_migration_successes m)) AS state`);
  const state = result.rows[0].state;
  return sha256(Buffer.from(canonicalJson(allowManaged ? { namespaces: state.namespaces, migrationLedger: state.migrationLedger } : state)));
}

/** Resolve logical resources to the currently installed bindings, including restored stacks. */
export function installedBindings(config, containers, volumes, project) {
  const bindings={volumes:{},tls:{}};
  for(const [service,definition] of Object.entries(config.services)) {
    const actual=containers.find(item=>item.Config?.Labels?.['com.docker.compose.service']===service && item.Config.Labels['com.docker.compose.oneoff']!=='True');
    need(actual,'Installed resource identity is missing: '+service);
    for(const volume of definition.volumes ?? []) {
      if(volume.type==='volume') {
        const mount=actual.Mounts.find(item=>item.Destination===volume.target), metadata=volumes.find(item=>item.Name===mount?.Name);
        need(mount?.Type==='volume' && metadata?.Labels?.['com.docker.compose.project']===project && metadata.Labels['com.docker.compose.volume']===volume.source,'Unowned or mismatched installed data volume');
        const declared=config.volumes[volume.source];
        need(declared && metadata.Driver===(declared.driver ?? 'local') && hash(metadata.Options ?? {})===hash(declared.driver_opts ?? {}),'Installed volume driver or options mismatch');
        need(!bindings.volumes[volume.source] || bindings.volumes[volume.source]===metadata.Name,'Conflicting installed volume bindings');
        bindings.volumes[volume.source]=metadata.Name;
      } else if(service==='edge' && volume.type==='bind' && ['/etc/nginx/tls/cert.pem','/etc/nginx/tls/key.pem'].includes(volume.target)) {
        const mount=actual.Mounts.find(item=>item.Destination===volume.target);
        need(mount?.Type==='bind' && !mount.RW && typeof mount.Source==='string','Installed TLS binding mismatch');
        bindings.tls[volume.target]=mount.Source;
      }
    }
  }
  return bindings;
}

function preserveBindings(config,bindings) {
  for(const [logical,name] of Object.entries(bindings.volumes))config.volumes[logical]={name,external:true};
  for(const volume of config.services.edge.volumes ?? [])if(bindings.tls[volume.target])volume.source=bindings.tls[volume.target];
}

async function maintenance(client, containers, project, expectedBoots, owned, adoption, partialRetirement = false) {
  const own = containers.filter(c => c.Config.Labels?.['io.jiffoo.host-helper'] !== 'true');
  if (!owned) guardState(own, project, partialRetirement ? 'backup-maintenance' : 'backup', adoption);
  else {
    need(own.every(c => c.Config.Labels?.['com.docker.compose.project'] === project && !c.State.Paused && !c.State.Restarting
      && (!c.State.Running || ['postgres','redis'].includes(c.Config.Labels['com.docker.compose.service']))), 'Unexpected running container blocks plugin migration');
    need(Object.keys(serviceRoles).every(service => own.filter(c => c.Config.Labels['com.docker.compose.service'] === service && c.Config.Labels['com.docker.compose.oneoff'] !== 'True').length === 1), 'Plugin migration requires the complete installed stack');
  }
  const rows = (await client.query('SELECT "bootNonce", hostname, state, "databaseRole" FROM public.core_processes ORDER BY "bootNonce"')).rows;
  const prior = new Map(expectedBoots.map(row => [row.bootNonce, row]));
  for (const row of rows) {
    const executor = owned && row.bootNonce === owned.bootNonce && row.state === 'LIVE';
    need(executor || ['QUIESCENT', 'DEAD_CONFIRMED'].includes(row.state), 'Unknown or undrained Core boot blocks maintenance: ' + row.bootNonce);
    need(executor || prior.has(row.bootNonce) || row.state === 'QUIESCENT', 'Unrecorded Core boot blocks maintenance');
  }
  need(expectedBoots.every(row => rows.some(item => item.bootNonce === row.bootNonce)), 'Recorded Core boot disappeared during maintenance');
  const visibility = (await client.query("SELECT rolsuper OR pg_has_role(current_user,'pg_read_all_stats','MEMBER') AS visible FROM pg_roles WHERE rolname=current_user")).rows[0];
  need(visibility?.visible, 'Insufficient database session visibility');
  const executorRole = owned && rows.find(row => row.bootNonce === owned.bootNonce && row.state === 'LIVE')?.databaseRole;
  const sessions = await proveDatabaseQuiescence(
    async () => (await client.query('SELECT pid, application_name,usename,state FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()')).rows,
    owned && executorRole ? { databaseRole: executorRole, applicationPrefix: owned.applicationPrefix } : undefined,
  );
  if (sessions.checks > 1) console.info('Maintenance waited for database sessions to exit: ' + JSON.stringify(sessions));
  need(Number((await client.query('SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()')).rows[0].count) === 0, 'Prepared database transactions block maintenance');
  const leases=(await client.query('SELECT slug,token,"ownerBootNonce" FROM public.plugin_operation_leases')).rows;
  need(leases.every(row=>owned && row.slug===owned.slug && row.token===owned.leaseToken && row.ownerBootNonce===owned.bootNonce), 'In-flight plugin markers or operation leases block maintenance');
  const operations=(await client.query("SELECT id,phase,\"ownerBootNonce\" FROM public.plugin_migration_operations WHERE phase NOT IN ('SUCCESS','FAILED','RECOVERED')")).rows;
  need(operations.every(row=>owned && row.id===owned.operationId && row.phase==='MIGRATING' && row.ownerBootNonce===owned.bootNonce), 'Incomplete plugin operations block maintenance');
  const attempts=(await client.query("SELECT id FROM public.plugin_migration_attempts WHERE status='UNKNOWN'")).rows;
  need(attempts.every(row=>owned && row.id===owned.attemptId), 'Unknown plugin attempts block maintenance');
  return { proven: true, at: new Date().toISOString(), boots: rows, sessions, containers: own.map(c => ({ id: c.Id, service: c.Config.Labels['com.docker.compose.service'], state: c.State.Status })) };
}

async function proveRollback(client,containers,project,plan,journal,stopped,adoption) {
  need(journal.planHash===planDigest(plan),'Rollback plan integrity mismatch');
  assertCoreRollbackEvents(journal.events);
  assertCorePrefix((await client.query(coreHistorySql)).rows,plan.currentInventory,true);
  const intents=journal.events.filter(item=>item.status==='intent');
  if(intents.length || stopped) {
    await maintenance(client,containers,project,plan.boots,undefined,adoption);
    await client.query("SET lock_timeout='5s'");await client.query('SELECT pg_advisory_lock(824301550)');
    assertCorePrefix((await client.query(coreHistorySql)).rows,plan.currentInventory,true);
  }
  for(const intent of intents) {
    need(!journal.events.some(item=>item.id===intent.id && ['committed','unknown'].includes(item.status)),'Committed or unknown migration forbids application rollback');
    if(intent.kind==='plugin') {
      const attempt=(await client.query('SELECT status FROM public.plugin_migration_attempts WHERE id=$1',[intent.attemptId])).rows[0];
      need(attempt?.status==='FAILED' || attempt?.status==='ABORTED','Plugin migration outcome forbids application rollback');
      const item=plan.packages.find(item=>item.manifest.slug===intent.slug);
      const namespace=(await client.query('SELECT id,"provisionedAt" FROM public.plugin_namespaces WHERE slug=$1',[intent.slug])).rows[0];
      need(item && (!item.provisionNamespace || !namespace?.provisionedAt),'Committed namespace forbids application rollback');
      const successes=namespace?(await client.query('SELECT "migrationId" AS id,"order",path,sha256 FROM public.plugin_migration_successes WHERE "namespaceId"=$1 ORDER BY "order"',[namespace.id])).rows:[];
      need(canonicalJson(successes)===canonicalJson(item.applied),'Committed plugin migration forbids application rollback');
    }
  }
}

export function assertCoreRollbackEvents(events) {
  need(!events.some(event => event.kind === 'core' && ['committed', 'unknown'].includes(event.status)),
    'Committed or unknown Core migration forbids application rollback');
}

export function assertRetiredCoreMigrationCompleted(plan, events) {
  if (!requiresRetiredCoreMigration(plan)) return;
  const outcomes = events.filter(event => event.kind === 'core' && event.status !== 'intent');
  need(outcomes.every(event => event.status === 'committed') &&
    canonicalJson(outcomes.map(({ name, checksum }) => ({ name, checksum }))) === canonicalJson(plan.migrations),
  'Retired application activation requires confirmed Core migration results');
}

const tables = {
  plugin_installs: ['slug', ['id']], plugin_installations: ['pluginSlug', ['id']], plugin_event_subscriptions: ['pluginSlug', ['pluginSlug', 'eventType', 'version']], plugin_package_blobs: ['pluginSlug', ['id']],
  themes: ['slug', ['id']], theme_configurations: ['slug', ['slug']], theme_config_revisions: ['slug', ['id']], theme_package_blobs: ['themeSlug', ['id']], theme_active: [null, ['target']],
};
async function snapshot(client, plan) {
  await assertThemeReferences(client, plan.themeSlugs);
  const result = { version: 1, pluginSlugs: plan.pluginSlugs, themeSlugs: plan.themeSlugs, tables: {}, registry: (await client.query('SELECT "pluginRegistryVersion" FROM public.system_settings WHERE id=$1', ['system'])).rows[0]?.pluginRegistryVersion ?? null };
  for (const [table, [column]] of Object.entries(tables)) {
    const slugs = table.startsWith('plugin_') ? plan.pluginSlugs : plan.themeSlugs;
    result.tables[table] = (await client.query(`SELECT row_to_json(t)::text AS row FROM public.${quote(table)} t${column ? ` WHERE ${quote(column)}=ANY($1::text[])` : ''}`, column ? [slugs] : [])).rows.map(row => row.row).sort();
  }
  result.pendingEvents = (await client.query('SELECT row_to_json(d)::text AS row FROM public.event_deliveries d JOIN public.plugin_installations i ON i.id=d."installationId" WHERE i."pluginSlug"=ANY($1::text[]) AND d.status=\'PENDING\'', [plan.pluginSlugs])).rows.map(row => row.row);
  need(Buffer.byteLength(JSON.stringify(result)) <= limit, 'Managed snapshot exceeds the update resource limit');
  return result;
}

async function assertThemeReferences(client, slugs) {
  const { rows } = await client.query(`
    WITH refs AS (
      SELECT slug,"packageHash" FROM public.theme_activations WHERE slug=ANY($1::text[])
      UNION SELECT slug,"packageHash" FROM public.theme_active WHERE slug=ANY($1::text[])
      UNION SELECT slug,"packageHash" FROM public.themes WHERE slug=ANY($1::text[])
    )
    SELECT 1 FROM refs r LEFT JOIN public.theme_package_blobs b
      ON b."themeSlug"=r.slug AND b."packageHash"=r."packageHash"
    WHERE b.id IS NULL OR octet_length(b.bytes)<>b."sizeBytes"
      OR encode(sha256(b.bytes),'hex')<>r."packageHash" LIMIT 1
  `, [slugs]);
  need(rows.length === 0, 'Managed theme reference has a missing or corrupt package blob');
}

export async function restoreSnapshot(client, snap) {
  need(snap.version === 1, 'Unsupported managed snapshot');
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'");
    await client.query('LOCK TABLE public.themes, public.theme_active, public.theme_activations, public.theme_package_blobs IN SHARE ROW EXCLUSIVE MODE');
    await assertThemeReferences(client, snap.themeSlugs);
    const { rows: historyWithoutParent } = await client.query(`
      SELECT 1 FROM public.theme_activations a JOIN public.themes t ON t.slug=a.slug
      WHERE a.slug=ANY($1::text[]) AND NOT EXISTS (
        SELECT 1 FROM json_populate_recordset(NULL::public.themes,$2::json) old WHERE old.id=t.id AND old.slug=t.slug
      ) LIMIT 1
    `, [snap.themeSlugs, '[' + snap.tables.themes.join(',') + ']']);
    need(historyWithoutParent.length === 0, 'Rollback would remove the owner of a historical theme package');
    const themeBlobs = '[' + snap.tables.theme_package_blobs.join(',') + ']';
    const { rows: invalid } = await client.query(`
      SELECT 1 FROM json_populate_recordset(NULL::public.theme_package_blobs,$1::json) old
      WHERE old.id IS NULL OR old."themeSlug" IS NULL OR NOT (old."themeSlug"=ANY($2::text[]))
        OR old."packageHash" IS NULL OR old.bytes IS NULL OR old."sizeBytes" IS NULL
        OR octet_length(old.bytes)<>old."sizeBytes" OR encode(sha256(old.bytes),'hex')<>old."packageHash"
        OR EXISTS (SELECT 1 FROM public.theme_package_blobs b
          WHERE (b.id=old.id OR (b."themeSlug"=old."themeSlug" AND b."packageHash"=old."packageHash"))
          AND (b.id,b."themeSlug",b."packageHash",b."sizeBytes",b.bytes)
          IS DISTINCT FROM (old.id,old."themeSlug",old."packageHash",old."sizeBytes",old.bytes))
      LIMIT 1
    `, [themeBlobs, snap.themeSlugs]);
    need(invalid.length === 0, 'Managed snapshot theme package bytes or immutable identity differ');
    // Remove only managed pointers created where the prior target was empty.
    await client.query(`
      DELETE FROM public.theme_active a WHERE a.slug=ANY($1::text[]) AND NOT EXISTS (
        SELECT 1 FROM json_populate_recordset(NULL::public.theme_active,$2::json) old WHERE old.target=a.target
      )
    `, [snap.themeSlugs, '[' + snap.tables.theme_active.join(',') + ']']);
    // Delete only update-created metadata, never business rows or audit history.
    for (const table of ['theme_config_revisions', 'theme_configurations', 'theme_package_blobs', 'plugin_event_subscriptions', 'plugin_package_blobs', 'plugin_installations', 'themes', 'plugin_installs']) {
      const [column, keys] = tables[table], rows = snap.tables[table], slugs = table.startsWith('plugin_') ? snap.pluginSlugs : snap.themeSlugs;
      const history = table === 'theme_package_blobs'
        ? ' AND NOT EXISTS(SELECT 1 FROM public.theme_activations a WHERE a.slug=t."themeSlug" AND a."packageHash"=t."packageHash")' : '';
      await client.query(`DELETE FROM public.${quote(table)} t WHERE ${quote(column)}=ANY($1::text[]) AND NOT EXISTS(SELECT 1 FROM json_populate_recordset(NULL::public.${quote(table)},$2::json) old WHERE ${keys.map(key => `old.${quote(key)}=t.${quote(key)}`).join(' AND ')})${history}`, [slugs, '[' + rows.join(',') + ']']);
    }
    for (const [table, [, keys]] of Object.entries(tables)) {
      if (table === 'theme_package_blobs') {
        await client.query('INSERT INTO public.theme_package_blobs SELECT * FROM json_populate_recordset(NULL::public.theme_package_blobs,$1::json) ON CONFLICT ("themeSlug","packageHash") DO NOTHING', [themeBlobs]);
        continue;
      }
      const columns = (await client.query('SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum', ['public.' + table])).rows.map(row => row.attname);
      const values = columns.filter(column => !keys.includes(column)).map(column => `${quote(column)}=EXCLUDED.${quote(column)}`).join(',');
      await client.query(`INSERT INTO public.${quote(table)} SELECT * FROM json_populate_recordset(NULL::public.${quote(table)},$1::json) ON CONFLICT(${keys.map(quote).join(',')}) DO ${values ? 'UPDATE SET ' + values : 'NOTHING'}`, ['[' + snap.tables[table].join(',') + ']']);
    }
    if (snap.registry !== null) await client.query('UPDATE public.system_settings SET "pluginRegistryVersion"=$1 WHERE id=$2', [snap.registry, 'system']);
    await assertThemeReferences(client, snap.themeSlugs);
    // Reverse only the subscription-removal side effect, not processed business work.
    await client.query('UPDATE public.event_deliveries d SET status=old.status,"skipReason"=old."skipReason","finishedAt"=old."finishedAt" FROM json_populate_recordset(NULL::public.event_deliveries,$1::json) old WHERE d.id=old.id AND d.status=\'SKIPPED\' AND d."skipReason"=\'subscription_removed\'', ['[' + snap.pendingEvents.join(',') + ']']);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
}

async function main() {
  require('module-alias')('/app/apps/api');
  const [command, project, mode, phase = ''] = process.argv.slice(2);
  const sourceFiles = sourceDeploymentPolicy(json('/work/current-release-policy.json'), json('/current/release.json'));
  const source = release('/current', mode, sourceFiles), target = release('/target', mode);
  const containers = json('/work/state.json');
  if (command === 'plan') {
    configureRuntime(containers);
    const alreadyRetired = existsSync('/retirement'), retire = existsSync('/work/retire');
    need(!alreadyRetired || !retire, 'A completed retirement cannot be repeated');
    const rawCurrent = json('/work/current-config.json'), rawNext = json('/work/target-config.json');
    const current = alreadyRetired ? retiredCompose(rawCurrent) : rawCurrent;
    const next = alreadyRetired ? retiredCompose(rawNext) : rawNext;
    // Host paths are normalized explicitly, not inferred from untrusted release paths.
    const paths = json('/work/paths.json');
    for (const config of [current, next]) for (const service of Object.values(config.services)) for (const volume of service.volumes ?? []) if (volume.type === 'bind') {
      for (const [native, alias] of [[paths.current, '/current'], [paths.target, '/target']]) if (volume.source.startsWith(native + '/')) volume.source = alias + volume.source.slice(native.length);
    }
    const adoption = existingAdoption(project, current, containers, 'current');
    if (adoption) {
      need(mode === 'acceptance', 'Historical initialization is only supported in local acceptance');
      const historicalTarget = structuredClone(next);
      for (const name of alreadyRetired ? [] : isolatedInitializers) {
        need(retire || !initializerEnvironmentChange(name, current.services[name].environment, next.services[name].environment, current.services['api-1'].environment).length,
          'Initializer isolation requires native recreation; historical adoption cannot change a retained container environment');
        if (retire) historicalTarget.services[name].environment = current.services[name].environment;
      }
      const targetAdoption = existingAdoption(project, historicalTarget, containers, 'target');
      need(targetAdoption.digest === adoption.digest, 'Current and target initializer proof differs');
      checkAdoptedRuntime(current, containers, releaseImages('current'), project, adoption.historical, adoptedBindHashes(), undefined, adoption);
      for (const role of ['postgres', 'redis', 'silo']) {
        const storage = containers.find(c => c.Config?.Labels?.['com.docker.compose.service'] === role);
        need(storage?.State?.Running === true && storage.State.Status === 'running' && storage.State.Health?.Status === 'healthy',
          'Adopted storage must be healthy before maintenance: ' + role);
      }
    }
    need(!retire || adoption, 'Retirement requires verified historical adoption');
    const { environmentAdditions, initializerIsolation, restartPolicyChanges, loggingChanges, shopNetworkAdoption } = assertConfiguration(current, next, source, target, containers.filter(c => c.Config.Labels?.['io.jiffoo.host-helper'] !== 'true'), project, adoption);
    const bindings=installedBindings(current,containers,json('/work/volumes.json'),project);
    const targetSources = migrationInventory(), targetInventory = identities(targetSources);
    const { validateCoreMigrationSql } = require('/app/packages/shared/dist/shared/src/core-migration-sql.js');
    const plan = await database(containers, async client => {
      const history = (await client.query(coreHistorySql)).rows;
      const currentInventory = json('/work/current-inventory.json');
      assertCorePrefix(history, currentInventory, true);
      assertCorePrefix(history, targetInventory, Boolean(adoption && !alreadyRetired));
      for (const item of targetSources) validateCoreMigrationSql(item.sql);
      const plugins = await pluginPlan(client, existsSync('/plugins') ? '/plugins' : undefined);
      let adopted = {};
      if (adoption) {
        need(plugins.packages.length === 0, 'An adopted update does not accept plugin packages');
        await assertBuiltInPackageParity(client, retire || alreadyRetired);
        adopted = { adoption: { receiptSha256: adoption.digest, toolingSha256: adoptionToolingDigest(), protectedAssetsSha256: await adoptionDatabaseState(client, retire || alreadyRetired), ...(alreadyRetired && { retired: adoption.retired }) }, ...(retire && { retire: true }) };
      }
      const boots = (await client.query('SELECT "bootNonce",hostname,state,"databaseRole" FROM public.core_processes ORDER BY "bootNonce"')).rows;
      const live = boots.filter(row => !['QUIESCENT','DEAD_CONFIRMED'].includes(row.state));
      const core = containers.filter(c => /^(api|worker)-[12]$/.test(c.Config.Labels?.['com.docker.compose.service'] ?? ''));
      need(live.every(row => core.some(c => c.State.Running && c.Config.Hostname === row.hostname)), 'Unknown Core process blocks update planning');
      return { version: 2, project, currentCommit: source.sourceCommit, targetCommit: target.sourceCommit, currentImages: source.images, images: target.images, currentReleaseHash: hash(source), targetReleaseHash: hash(target), configurationHash: hash({ current, next }), currentInventory, targetInventory, migrations: targetInventory.slice(history.length), history: history.map(({ migration_name, checksum }) => ({ migration_name, checksum })), rollbackPolicy: 'No application rollback after any committed or unknown migration', ...adopted, ...plugins, boots, paths };
    });
    plan.strippedWrappers = targetSources.filter(item => validateCoreMigrationSql(item.sql).wrapperStripped).map(item => item.name);
    plan.currentVersion = source.version; plan.targetVersion = target.version;
    if (existsSync('/work/reuse-backup.sha256')) {
      const expected = readFileSync('/work/reuse-backup.sha256', 'utf8').trim();
      const reuse = verifyBackup('/backup', expected, mode, sourceFiles);
      need(reuse.project === project && reuse.sourceCommit === source.sourceCommit && reuse.verifierImage === source.verifierImage &&
        reuse.adoptionSha256 === adoption?.digest && (alreadyRetired ? reuse.schemaVersion === 3 : reuse.schemaVersion === 2), 'Pinned backup does not belong to this deployment');
      plan.reusedBackupSha256 = expected;
    }
    plan.environmentAdditions = environmentAdditions;
    plan.initializerIsolation = initializerIsolation;
    plan.restartPolicyChanges = restartPolicyChanges;
    plan.loggingChanges = loggingChanges;
    plan.shopNetworkAdoption = shopNetworkAdoption;
    if (adoption) {
      if (retire || alreadyRetired) assertRetirementUpdate(plan);
      else assertAdoptionIsReadOnly(plan);
    }
    plan.bindings=bindings;
    plan.digest = planDigest(plan);
    durableJson('/work/plan.json', plan);
    preserveBindings(current,bindings);preserveBindings(next,bindings);
    if (adoption) {
      for (const config of [current, next]) {
        // Docker's immutable network identity was proved separately. Never let
        // the application switch create a replacement network.
        const core = config.networks.core;
        need(core?.name && Object.keys(config.networks).length === 1, 'Unsupported adopted network configuration');
        config.networks.core = { name: core.name, external: true };
        // Preserve the existing B binds. The active check validated the
        // original bytes against both releases rather than trusting paths.
        for (const [service, files] of Object.entries(adoptedConfigBinds)) {
          const container = containers.find(c => c.Config.Labels['com.docker.compose.service'] === service);
          for (const mount of config.services[service].volumes ?? []) if (Object.hasOwn(files, mount.target)) {
            mount.source = adoptedEngineBindPath(container.Mounts.find(item => item.Destination === mount.target).Source);
          }
        }
        for (const mount of config.services.edge.volumes ?? []) {
          if (Object.hasOwn(bindings.tls, mount.target)) mount.source = adoptedEngineBindPath(bindings.tls[mount.target]);
        }
      }
    }
    const clean = config => { for (const service of Object.values(config.services)) { delete service.build; for (const mount of service.volumes ?? []) if (mount.type === 'bind') {
      if (mount.source.startsWith('/current/')) mount.source = paths.current + mount.source.slice('/current'.length);
      if (mount.source.startsWith('/target/')) mount.source = paths.state + '/deployment/release' + mount.source.slice('/target'.length);
    } } return config; };
    if (retire) durableJson('/work/prior-v1-config.json', clean(structuredClone(current)));
    durableJson('/work/prior-config.json', clean(retire ? retiredCompose(current) : current));
    durableJson('/work/next-config.json', clean(retire ? retiredCompose(next) : next));
    const displayed={currentCommit:plan.currentCommit,currentVersion:plan.currentVersion,currentImages:plan.currentImages,targetCommit:plan.targetCommit,targetVersion:plan.targetVersion,images:plan.images,migrations:plan.migrations,strippedWrappers:plan.strippedWrappers,
      plugins:plan.packages.map(item=>({slug:item.manifest.slug,currentVersion:plan.installed.find(row=>row.slug===item.manifest.slug).version,targetVersion:item.manifest.version,hash:item.hash,manifestDigest:item.manifestDigest,applied:item.applied,pending:item.pending,provisionNamespace:item.provisionNamespace})),environmentAdditions:plan.environmentAdditions,restartPolicyChanges:plan.restartPolicyChanges,loggingChanges:plan.loggingChanges,shopNetworkAdoption:plan.shopNetworkAdoption,adoption:plan.adoption,backup:paths.backup,rollbackPolicy:plan.rollbackPolicy};
    console.info(`Update plan: ${plan.digest}\nCurrent commit: ${source.sourceCommit}\nTarget commit: ${target.sourceCommit}\nPending Core migrations: ${plan.migrations.length}\nPending plugin migrations: ${plan.packages.reduce((n, item) => n + item.pending.length + Number(item.provisionNamespace), 0)}\nBackup: ${paths.backup}\n${plan.rollbackPolicy}\nPlan details: ${canonicalJson({ ...displayed, initializerIsolation, retire: plan.retire, reusedBackupSha256: plan.reusedBackupSha256 })}`);
  } else if (command === 'config-image-plan') {
    const config = json('/work/current-config.json');
    need(Object.keys(config.services).sort().join() === Object.keys(serviceRoles).sort().join(), 'Unsupported service inventory');
    for (const [name, service] of Object.entries(config.services)) {
      need(typeof service.image === 'string' && /^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9./:-]+@sha256:[a-f0-9]{64})$/.test(service.image), 'Configured images must have immutable references');
      console.info(`${name}\t${service.image}`);
    }
  } else if (command === 'image-plan') {
    for (const [kind, manifest] of [['current', source], ['target', target]]) for (const [role, image] of Object.entries(manifest.images)) console.info(`${kind}\t${role}\t${image.reference}`);
  } else if (command === 'paths') {
    const [current, target, state, backup, actor, token, confirmation] = process.argv.slice(6);
    durableJson('/work/paths.json', { current, target, state, backup, actor, token, confirmation });
  } else if (command === 'confirm') {
    const plan = json('/work/plan.json');
    confirmedPlan(plan);
  } else if (command === 'retired-core-migration-required') {
    console.log(requiresRetiredCoreMigration(json('/work/plan.json')) ? 'yes' : 'no');
  } else if (command === 'initialize') {
    need(!existsSync('/state/journal.json'), 'Update journal already exists; use --resume or --restore-prior');
    const plan = json('/work/plan.json');
    confirmedPlan(plan);
    for (const file of ['plan.json','prior-config.json','next-config.json']) durableJson('/state/' + file, json('/work/' + file));
    if (plan.retire) durableJson('/state/prior-v1-config.json', json('/work/prior-v1-config.json'));
    if (plan.adoption) {
      need(sha256(readFileSync('/work/adoption.json')) === plan.adoption.receiptSha256, 'Staged adoption receipt checksum mismatch');
      cpSync('/work/adoption.json', '/state/adoption.json');
      const receiptFd = openSync('/state/adoption.json', 'r');
      try { fsyncSync(receiptFd); } finally { closeSync(receiptFd); }
    }
    mkdirSync('/state/deployment/release', { recursive: true, mode: 0o700 }); cpSync('/target', '/state/deployment/release', { recursive: true });
    cpSync('/target/deploy/compose/.env', '/state/deployment/release/deploy/compose/.env');
    durableJson('/state/journal.json', { version: 2, operationId: randomUUID(), project, phase: 'prepared', result: null, events: [], strippedWrappers: plan.strippedWrappers, planHash: plan.digest, priorConfigHash: hash(json('/state/prior-config.json')), nextConfigHash: hash(json('/state/next-config.json')), ...(plan.retire && { priorV1ConfigHash: hash(json('/state/prior-v1-config.json')) }), token: plan.paths.token, paths: plan.paths });
  } else if (['retirement-prepare', 'retirement-remaining', 'retirement-complete'].includes(command)) {
    const plan = json('/state/plan.json'), journal = json('/state/journal.json');
    const priorConfig = json('/state/prior-config.json'), nextConfig = json('/state/next-config.json');
    assertRecoveryState({ project, journal, plan, paths: json('/work/paths.json'), priorConfig, nextConfig });
    confirmedPlan(plan);
    need(plan.retire && journal.auditHash && journal.managedHash && journal.backupHash &&
      sha256(readFileSync('/state/adoption.json')) === plan.adoption.receiptSha256 &&
      plan.adoption.toolingSha256 === adoptionToolingDigest(), 'Retirement requires confirmed maintenance, snapshot, backup and tooling');
    const receiptBytes = readFileSync('/state/adoption.json');
    const receipt = readAdoption(receiptBytes, plan.adoption.receiptSha256, project);
    const inventory = json('/work/adoption-context.json');
    const proof = {
      project, receipt, config: priorConfig, containers, images: releaseImages('current'),
      volumes: json('/work/adoption-volumes.json'), networks: json('/work/adoption-networks.json'),
      databaseIdentity: json('/work/adoption-resources.json').databaseIdentity,
      archivedSources: inventory.archivedSources, historicalImages: inventory.historicalImages,
      contractHashes: inventory.contractHashes.current,
    };
    const backup = verifyBackup('/backup', journal.backupHash, mode, sourceFiles);
    need(backup.sourceCommit === plan.currentCommit && backup.project === project && backup.adoptionSha256 === plan.adoption.receiptSha256, 'Retirement backup identity mismatch');
    if (command === 'retirement-prepare') {
      need(!journal.retirementIntentHash, 'Retirement intent already exists; use supported recovery');
      proof.config = json('/state/prior-v1-config.json');
      need(hash(proof.config) === journal.priorV1ConfigHash, 'Historical configuration changed after confirmation');
      await database(containers, client => maintenance(client, containers, project, plan.boots));
      const bytes = retirementIntent({ receiptBytes, receiptSha256: plan.adoption.receiptSha256, proof,
        planSha256: plan.digest, confirmedSha256: plan.paths.confirmation, sourceCommit: plan.currentCommit, targetCommit: plan.targetCommit,
        backupDirectory: '/backup', backupSha256: journal.backupHash, sourceInventory: sourceFiles });
      journal.retirementVersion = 2;
      journal.retirementIntentHash = persistRetirementEvidence('/state', 'intent', bytes);
      durableJson('/state/journal.json', journal);
    } else {
      need(journal.retirementVersion === 2, 'No confirmed retirement intent');
      assertRetainedSiloInitializer(proof);
      const intentHash = journal.retirementIntentHash;
      const intent = readRetirementIntent(readFileSync('/state/initializer-retirement-intent.json'), intentHash, receiptBytes, plan.adoption.receiptSha256, project);
      const remaining = remainingRetirementContainers(intent, containers);
      const names = containers.filter(c => c.Config.Labels?.['io.jiffoo.host-helper'] !== 'true' && !remaining.includes(c.Id))
        .map(c => c.Config.Labels?.['com.docker.compose.service']).sort();
      need(canonicalJson(names) === canonicalJson(Object.keys(priorConfig.services).sort()), 'Unexpected runtime service inventory during retirement');
      await database(containers, async client => {
        await maintenance(client, containers, project, plan.boots, undefined, undefined, true);
        assertCorePrefix((await client.query(coreHistorySql)).rows, plan.currentInventory, true);
        need(await adoptionDatabaseState(client, true) === plan.adoption.protectedAssetsSha256, 'Protected namespace state changed before retirement');
      });
      if (command === 'retirement-remaining') for (const id of remaining) console.log(id);
      else {
        const bytes = retirementCompletion(intent, intentHash, { containers, databaseIdentity: proof.databaseIdentity, networkId: receipt.networkId, volumes: receipt.volumes });
        journal.retirementCompletionHash = persistRetirementEvidence('/state', 'complete', bytes);
        durableJson('/state/journal.json', journal);
      }
    }
  } else if (command === 'journal') {
    const journal = json('/state/journal.json'); journal.phase = phase; journal.updatedAt = new Date().toISOString();
    if (['success','rolled-back','rollback-failed'].includes(phase)) journal.result = phase;
    durableJson('/state/journal.json', journal); console.info('Update phase: ' + phase);
    record({ kind: 'phase', phase });
  } else if (command === 'retired-restart-selection') {
    const journal = json('/state/journal.json'), plan = json('/state/plan.json');
    assertRecoveryState({ project, journal, plan, paths: json('/work/paths.json'), priorConfig: json('/state/prior-config.json'), nextConfig: json('/state/next-config.json') });
    need(['success','rolled-back'].includes(journal.phase), 'Incomplete updates require recovery before restart');
    const side = journal.phase === 'success' ? 'target' : 'current';
    const adoption = revalidateAdoption(project, containers, plan, side);
    need(adoption?.retired, 'Managed restart requires completed initialization retirement');
    const config = json('/state/' + (side === 'current' ? 'prior-config.json' : 'next-config.json'));
    checkAdoptedRuntime(config, containers, releaseImages(side), project, adoption.historical, adoptedBindHashes(), undefined, adoption);
    console.log(side === 'current' ? 'prior' : 'next');
  } else if (command === 'resume-proof') {
    const journal = json('/state/journal.json'), plan = json('/state/plan.json'), paths = json('/work/paths.json');
    assertRecoveryState({ project, journal, plan, paths, priorConfig: json('/state/prior-config.json'), nextConfig: json('/state/next-config.json') });
    revalidateAdoption(project, containers, plan, 'current');
    console.info(journal.phase);
  } else if (command === 'rollback-proof') {
    const plan = json('/state/plan.json'), journal = json('/state/journal.json');
    const adoption = revalidateAdoption(project, containers, plan, 'current');
    if (adoption) checkAdoptedRuntime(json(plan.retire && !adoption.retired ? '/state/prior-v1-config.json' : '/state/prior-config.json'), containers, releaseImages('current'), project, adoption.historical, adoptedBindHashes(), releaseImages('target'), adoption);
    await database(containers,async client=>{
      await proveRollback(client,containers,project,plan,journal,phase==='stopped',adoption);
      if (adoption) need(await adoptionDatabaseState(client, plan.retire || plan.adoption.retired) === plan.adoption.protectedAssetsSha256, 'Protected package or namespace state changed; application rollback refused');
    });
  } else if (command === 'restore-command') {
    const journal = json('/state/journal.json');
    const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    need(/^[a-f0-9]{64}$/.test(journal.backupHash ?? ''), 'Verified pre-update backup confirmation is unavailable');
    const applicationsRunning = containers.some(item => /^(api|worker)-[12]$/.test(item.Config?.Labels?.['com.docker.compose.service'] ?? '') && item.State.Running);
    console.error('No application rollback. ' + (applicationsRunning ? 'Stop every project container before backup restore.' : 'Stack remains in maintenance.'));
    console.error('Backup: ' + journal.paths.backup);
    console.error('Restore command: sh ' + [journal.paths.target + '/bin/jiffoo-host', 'restore', journal.paths.backup, project, journal.paths.state + '-restore', journal.backupHash, '--actor', journal.paths.actor, ...(mode === 'acceptance' ? ['--acceptance'] : [])].map(shellQuote).join(' '));
  } else if (command === 'adoption-start-proof') {
    const plan = json('/state/plan.json'), journal = json('/state/journal.json');
    const side = phase === 'prior' ? 'current' : 'target';
    const config = json('/state/' + (side === 'current' && plan.retire && !existsSync('/retirement') ? 'prior-v1-config.json' : side === 'current' ? 'prior-config.json' : 'next-config.json'));
    const adoption = revalidateAdoption(project, containers, plan, side);
    need(adoption && journal.planHash === planDigest(plan), 'Missing confirmed adoption before start');
    need(journal.priorConfigHash === hash(json('/state/prior-config.json')) && journal.nextConfigHash === hash(json('/state/next-config.json')), 'Recorded deployment configuration checksum mismatch');
    need(Object.keys(config.networks).join() === 'core' && config.networks.core?.external === true
      && Object.values(config.volumes).length === 3 && Object.values(config.volumes).every(volume => volume.external === true),
    'Adopted application start requires verified external network and volumes');
    if (side === 'target') {
      assertRetiredCoreMigrationCompleted(plan, journal.events);
      need(journal.auditHash && journal.backupHash && existsSync('/backup/backup.sha256'), 'Verified fresh native backup is required for adoption');
      const backup = verifyBackup('/backup', journal.backupHash, mode, sourceFiles);
      need(backup.adoptionSha256 === adoption.digest && backup.project === project && backup.sourceCommit === source.sourceCommit
        && backup.verifierImage === source.verifierImage, 'Fresh native backup differs from the adoption plan');
    }
    checkAdoptedRuntime(config, containers, releaseImages(side), project, adoption.historical, adoptedBindHashes(), releaseImages(side === 'current' ? 'target' : 'current'), adoption);
    await database(containers, async client => {
      await maintenance(client, containers, project, plan.boots, undefined, adoption);
      assertCorePrefix((await client.query(coreHistorySql)).rows,
        side === 'target' ? plan.targetInventory : plan.currentInventory, true);
      need(await adoptionDatabaseState(client, plan.retire || plan.adoption.retired) === plan.adoption.protectedAssetsSha256, 'Protected package or namespace state changed before start');
    });
  } else if (command === 'core-migrations') {
    const plan = json('/state/plan.json'), journal = json('/state/journal.json');
    confirmedPlan(plan);
    const adoption = revalidateAdoption(project, containers, plan, 'current');
    if (plan.adoption) {
      need(adoption?.retired && requiresRetiredCoreMigration(plan), 'Core migration requires revalidated initializer retirement');
      assertRecoveryState({ project, journal, plan, paths: json('/work/paths.json'),
        priorConfig: json('/state/prior-config.json'), nextConfig: json('/state/next-config.json') });
      need(journal.phase === 'core-migrations-intent' && journal.auditHash && journal.backupHash &&
        !journal.events.some(event => event.kind === 'core'), 'Core migration requires a fresh audited update');
      need(journal.auditHash === hash(json('/state/audit.json')) && hash(source) === plan.currentReleaseHash &&
        hash(target) === plan.targetReleaseHash, 'Retired update audit or release evidence changed');
      checkAdoptedRuntime(json('/state/prior-config.json'), containers, releaseImages('current'), project,
        adoption.historical, adoptedBindHashes(), undefined, adoption);
      const backup = verifyBackup('/backup', journal.backupHash, mode, sourceFiles);
      need(backup.schemaVersion === 3 && backup.adoptionSha256 === adoption.digest && backup.project === project &&
        backup.sourceCommit === source.sourceCommit && backup.verifierImage === source.verifierImage,
      'Core migration backup differs from the retired deployment');
    }
    const sources = migrationInventory();
    need(canonicalJson(identities(sources)) === canonicalJson(plan.targetInventory), 'Target Core inventory changed after audit');
    const { validateCoreMigrationSql } = require('/app/packages/shared/dist/shared/src/core-migration-sql.js');
    await database(containers, async client => {
      await client.query("SET lock_timeout='5s'");
      await client.query('SELECT pg_advisory_lock(1246316110,1)');
      await maintenance(client, containers, project, plan.boots, undefined, adoption);
      if (adoption) need(await adoptionDatabaseState(client, true) === plan.adoption.protectedAssetsSha256,
        'Protected namespace state changed before Core migration');
      await executeCoreMigrations(client, sources, plan.currentInventory, validateCoreMigrationSql, async event => {
        if(event.status==='intent')await maintenance(client,containers,project,plan.boots,undefined,adoption);
        migrationEvent(event);
        if (mode === 'acceptance' && event.status === 'committed' && existsSync('/app/deploy/compose/update-crash-checkpoint')) {
          // Only disposable acceptance images contain this deterministic crash checkpoint.
          while (!existsSync('/state/acceptance-release')) await new Promise(done => setTimeout(done,100));
        }
      });
    },610000);
  } else if (command === 'health') {
    const side = phase === 'prior' ? 'current' : 'target';
    const plan = json('/state/plan.json');
    const config = json('/state/' + (side === 'current' && plan.retire && !existsSync('/retirement') ? 'prior-v1-config.json' : side === 'current' ? 'prior-config.json' : 'next-config.json'));
    const adoption = revalidateAdoption(project, containers, plan, side);
    if (adoption) checkAdoptedRuntime(config, containers, releaseImages(side), project, adoption.historical, adoptedBindHashes(), undefined, adoption);
    for (const service of deploymentServiceNames(adoption)) {
      const role = serviceRoles[service];
      if (adoption?.historical.includes(service)) continue;
      const items = containers.filter(c => c.Config.Labels?.['com.docker.compose.service'] === service && c.Config.Labels?.['com.docker.compose.oneoff'] !== 'True');
      const inspected = json('/work/' + side + '-' + role + '.json');
      const immutableConfiguration = adoption && ['postgres', 'redis', 'silo'].includes(service) && inspected[0].Id === items[0]?.Image;
      need(items.length === 1 && items[0].Image === inspected[0].Id && (items[0].Config.Image === config.services[service].image || immutableConfiguration), 'Release service image or replica identity mismatch: ' + service);
      if (['db-init','silo-init','silo-volume-init'].includes(service)) {
        need(!items[0].State.Running && items[0].State.ExitCode === 0, 'Bootstrap service did not complete: ' + service);
        assertInitializerEnvironment(service, config.services[service], inspected[0], items[0]);
      }
      else need(items[0].State.Running && items[0].State.Health?.Status === 'healthy', 'Service health proof failed: ' + service);
    }
    await database(containers, async client => {
      const live = (await client.query("SELECT hostname,kind FROM public.core_processes WHERE state NOT IN ('QUIESCENT','DEAD_CONFIRMED')")).rows;
      need(live.length === 4 && live.filter(row => row.kind === 'api').length === 2 && live.filter(row => row.kind === 'worker').length === 2, 'Two API and two worker live registrations are required');
      need(live.every(row => containers.some(c => c.Config.Hostname === row.hostname && c.State.Running)), 'Live registry contains an unknown process');
      assertCorePrefix((await client.query(coreHistorySql)).rows, phase === 'prior' ? json('/state/plan.json').currentInventory : identities(migrationInventory()), true);
      if (adoption) {
        need(await adoptionDatabaseState(client, plan.retire || plan.adoption.retired) === plan.adoption.protectedAssetsSha256, 'Protected package or namespace state changed after adoption');
        if (side === 'target') await assertBuiltInPackageParity(client);
      }
    });
    console.info('Every release service and all two API two worker process identities are healthy');
  } else if (command === 'maintenance' || command === 'audit' || command === 'snapshot' || command === 'restore') {
    if(command==='audit')configureRuntime(containers);
    const plan = json('/state/plan.json');
    const adoption = revalidateAdoption(project, containers, plan, 'current');
    await database(containers, async client => {
      const proof = await maintenance(client, containers, project, plan.boots, undefined, adoption); durableJson('/state/maintenance.json', proof);
      if (adoption) need(await adoptionDatabaseState(client, plan.retire || plan.adoption.retired) === plan.adoption.protectedAssetsSha256, 'Protected package or namespace state changed before application switch');
      if (command === 'maintenance') { console.info('Docker registry database sessions and in-flight maintenance proof passed'); return; }
      assertCorePrefix((await client.query(coreHistorySql)).rows, plan.currentInventory, true);
      if (command === 'audit') {
        need(hash(source) === plan.currentReleaseHash && hash(target) === plan.targetReleaseHash, 'Release identity changed after confirmation');
        const input = json('/work/current-config.json');
        need(canonicalJson(installedBindings(adoption?.retired ? retiredCompose(input) : input,containers,json('/work/volumes.json'),project))===canonicalJson(plan.bindings),'Installed volume or TLS bindings changed after confirmation');
        need(canonicalJson(identities(migrationInventory())) === canonicalJson(plan.targetInventory), 'Core target inventory changed after confirmation');
        const plugins = await pluginPlan(client, existsSync('/plugins') ? '/plugins' : undefined);
        need(canonicalJson(plugins) === canonicalJson({ installed: plan.installed, packages: plan.packages, pluginSlugs: plan.pluginSlugs, themeSlugs: plan.themeSlugs }), 'Plugin plan changed after confirmation');
        if (adoption) await assertBuiltInPackageParity(client, plan.retire || plan.adoption.retired);
        const { auditPluginDatabaseForUpdate, pluginDatabaseAuditExitCode } = require('/app/apps/api/dist/core/admin/extension-installer/plugin-database-audit.js');
        const report = await auditPluginDatabaseForUpdate(client, plan.currentInventory); durableJson('/state/audit.json', report);
        need(pluginDatabaseAuditExitCode(report) === 0, 'Plugin database pre-write audit blocked update; inspect audit.json');
        const journal = json('/state/journal.json'); journal.auditHash = hash(report);
        if (existsSync('/backup/backup.sha256')) {
          journal.backupHash = readFileSync('/backup/backup.sha256', 'utf8').trim();
          need(!plan.reusedBackupSha256 || journal.backupHash === plan.reusedBackupSha256, 'Backup checksum changed after plan confirmation');
          const backup = verifyBackup('/backup',journal.backupHash,mode,sourceFiles);
          need(backup.sourceCommit === source.sourceCommit && backup.verifierImage === source.verifierImage, 'Backup differs from the verified source release');
          need(backup.sourceCommit === plan.currentCommit && backup.project === project, 'Backup identity differs from the confirmed update');
          if (adoption) need(backup.adoptionSha256 === plan.adoption.receiptSha256, 'Backup does not contain the confirmed adoption receipt');
        }
        durableJson('/state/journal.json', journal); record({ kind: 'audit', auditHash: journal.auditHash, backupHash: journal.backupHash ?? null });
        console.info('Core and plugin pre-write audit passed; ' + (plan.migrations.length || plan.packages.some(item => item.pending.length || item.provisionNamespace) ? 'confirmed migration plan' : 'zero pending migrations'));
      } else if (command === 'snapshot') {
        need(!adoption || plan.retire || plan.adoption.retired, 'Read-only adoption does not take a managed database snapshot');
        const snap = await snapshot(client, plan); durableJson('/state/managed.json', snap);
        const journal = json('/state/journal.json'); journal.managedHash = hash(snap); durableJson('/state/journal.json', journal);
      } else {
        need(!adoption || plan.retire || plan.adoption.retired, 'Read-only adoption does not restore managed database records');
        const snap = json('/state/managed.json'); need(json('/state/journal.json').managedHash === hash(snap), 'Managed snapshot checksum mismatch');
        await proveRollback(client,containers,project,plan,json('/state/journal.json'),true,adoption);
        await restoreSnapshot(client, snap); console.info('Managed package bytes installations subscriptions registry and theme state restored');
      }
    });
  } else if (command === 'plugins') {
    const plan = json('/state/plan.json');
    need(!plan.adoption, 'Historical adoption may not change plugins or namespaces');
    if (!plan.packages.some(item => item.changed)) return;
    configureRuntime(containers);
    const { previewPluginUpload } = require('/app/apps/api/dist/core/admin/extension-installer/plugin-upload.js');
    const { startPluginInstallOperation, getPluginInstallOperation, drainPluginInstallOperations } = require('/app/apps/api/dist/core/admin/extension-installer/plugin-migration-operation.js');
    const { finishCoreProcess,ensureCoreProcess } = require('/app/apps/api/dist/infra/core-process.js');
    const { prisma } = require('/app/apps/api/dist/config/database.js');
    const { coreProcessIdentity,processApplicationPrefix } = require('/app/apps/api/dist/infra/core-process-identity.js');
    let guard;
    try {
      for (const item of plan.packages.filter(item => item.changed)) {
        const bytes = readFileSync('/plugins/' + item.filename); need(sha256(bytes) === item.hash, 'Target plugin bytes changed after audit');
        confirmedPlan(plan);
        await ensureCoreProcess();
        if(!guard){guard=configuredClient(containers);guard.on('error',()=>undefined);await guard.connect();await guard.query("SET lock_timeout='5s'");await guard.query('SELECT pg_advisory_lock(1246316110,1)');}
        await maintenance(guard,containers,project,plan.boots,{bootNonce:coreProcessIdentity.bootNonce,applicationPrefix:processApplicationPrefix()});
        const preview = await previewPluginUpload(bytes, plan.paths.actor);
        need(canonicalJson(preview.migrationPlan.pending) === canonicalJson(item.pending) && preview.migrationPlan.provisionNamespace === item.provisionNamespace, 'Plugin migration plan changed after audit');
        const result = await startPluginInstallOperation(bytes, { actorUserId: plan.paths.actor, previewToken: preview.previewToken, confirmMigrations: preview.migrationPlan.changesDatabase }, undefined, async event => {
          need(event.order === 0 ? item.provisionNamespace : item.pending.some(row => row.order === event.order && row.id === event.migrationId && row.path === event.path && row.sha256 === event.sha256), 'Unplanned plugin migration intent');
          const operation=await prisma.pluginMigrationOperation.findUniqueOrThrow({where:{id:event.operationId}});
          need(operation.ownerBootNonce===coreProcessIdentity.bootNonce && operation.packageHash===item.hash && operation.manifestDigest===item.manifestDigest, 'Plugin executor identity changed after audit');
          await maintenance(guard,containers,project,plan.boots,{slug:item.manifest.slug,operationId:event.operationId,attemptId:event.attemptId,leaseToken:operation.leaseToken,bootNonce:coreProcessIdentity.bootNonce,applicationPrefix:processApplicationPrefix()});
          migrationEvent({ kind: 'plugin', status: 'intent', slug: item.manifest.slug, ...event });
        });
        await drainPluginInstallOperations(); const operation = await prisma.pluginMigrationOperation.findUniqueOrThrow({where:{id:result.operationId}});
        need(operation.phase === 'SUCCESS', 'Target plugin publication failed: ' + item.manifest.slug);
      }
    } finally { try { await finishCoreProcess(); } finally { await guard?.end(); await prisma.$disconnect(); } }
  } else fail('Unknown update helper command');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) {
    const reason = error.code === 'MODULE_NOT_FOUND' ? error.message.split('\n')[0] : error instanceof SyntaxError || error instanceof TypeError ? 'Invalid update metadata' : error.code ?? error.message;
    console.error('Update helper refused: ' + reason); process.exitCode = 1;
  } finally {
    const loaded = path => require.cache[path]?.exports;
    await loaded('/app/apps/api/dist/config/database.js')?.prisma?.$disconnect();
    loaded('/app/apps/api/dist/infra/shared-protection.js')?.sharedProtection?.close();
    loaded('/app/apps/api/dist/core/cache/redis.js')?.redisCache?.getRawClient()?.disconnect();
  }
}
