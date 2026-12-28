import { createHash } from 'node:crypto';

export const historicalInitializerRoles = Object.freeze({
  'db-init': 'backend',
  'silo-volume-init': 'backend',
  'silo-init': 'silo',
});

const serviceNames = Object.keys(historicalInitializerRoles);
const storage = Object.freeze({
  'postgres-data': ['postgres', '/var/lib/postgresql'],
  'redis-data': ['redis', '/data'],
  'silo-data': ['silo', '/data'],
});
const hex64 = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const name = /^[a-z0-9][a-z0-9_-]{0,199}$/;
const time = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const keysAre = (value, keys) => isObject(value) && equal(Object.keys(value).sort(), [...keys].sort());
const timestamp = value => typeof value === 'string' && time.test(value) && Number.isFinite(Date.parse(value));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

function need(value, message) {
  if (!value) throw new Error(message);
}

function deepFreeze(value) {
  if (isObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

// Only records parsed from the bytes checked against a separately supplied digest
// can grant the historical identity exception.
const reviewed = new WeakSet();

export function readAdoption(bytes, expectedSha256, project) {
  need((typeof bytes === 'string' || Buffer.isBuffer(bytes)) && typeof expectedSha256 === 'string' &&
    hex64.test(expectedSha256) && hash(bytes) === expectedSha256, 'Adoption receipt SHA-256 does not match the reviewed digest');
  const row = JSON.parse(bytes.toString());
  need(keysAre(row, ['version', 'project', 'databaseIdentity', 'networkId', 'volumes', 'initializers']) && row.version === 1 &&
    typeof project === 'string' && name.test(project) && row.project === project && typeof row.databaseIdentity === 'string' &&
    /^jiffoo_core:[1-9][0-9]{0,19}$/.test(row.databaseIdentity) && typeof row.networkId === 'string' && hex64.test(row.networkId),
  'Invalid adoption receipt identity');
  need(keysAre(row.volumes, Object.keys(storage)) && keysAre(row.initializers, serviceNames), 'Incomplete adoption receipt inventory');
  for (const volume of Object.values(row.volumes)) {
    need(keysAre(volume, ['name', 'createdAt']) && typeof volume.name === 'string' && name.test(volume.name) &&
      timestamp(volume.createdAt), 'Invalid adoption receipt volume');
  }
  need(new Set(Object.values(row.volumes).map(volume => volume.name)).size === 3, 'Repeated adoption receipt volume');
  const containerIds = new Set();
  for (const [service, item] of Object.entries(row.initializers)) {
    const keys = ['containerId', 'imageId', 'imageRevision', 'sourceCommit', 'archiveSha256', 'startedAt', 'finishedAt', 'contractSha256', 'shapeSha256'];
    if (service === 'silo-init') keys.push('bindSource');
    need(keysAre(item, keys) && Object.entries(item).every(([key, value]) => typeof value === 'string' ||
      service === 'silo-init' && key === 'imageRevision' && value === null) &&
      hex64.test(item.containerId) && imageId.test(item.imageId) && (item.imageRevision === null || commit.test(item.imageRevision)) && commit.test(item.sourceCommit) &&
      hex64.test(item.archiveSha256) && hex64.test(item.contractSha256) && hex64.test(item.shapeSha256) &&
      timestamp(item.startedAt) && timestamp(item.finishedAt) && Date.parse(item.startedAt) <= Date.parse(item.finishedAt),
    `Invalid adoption initializer receipt: ${service}`);
    need(service !== 'silo-init' || (/^(?:\/|[A-Za-z]:[\\/])/.test(item.bindSource) && !/[\r\n\x00]/.test(item.bindSource)),
      'Invalid adoption initializer bind source');
    need(!containerIds.has(item.containerId), 'Repeated adoption initializer container');
    containerIds.add(item.containerId);
  }
  deepFreeze(row);
  reviewed.add(row);
  return row;
}

function initializerShape(config, service) {
  need(Object.hasOwn(historicalInitializerRoles, service) && isObject(config?.services?.[service]), 'Missing supported initializer definition');
  const spec = structuredClone(config.services[service]);
  // Image references are checked separately against verified release inspections.
  // Logging is observational; the ordinary configuration gate still checks it.
  delete spec.image;
  delete spec.build;
  delete spec.logging;
  if (service === 'silo-init') {
    const binds = spec.volumes?.filter(volume => volume.type === 'bind') ?? [];
    need(binds.length === 1 && binds[0].read_only === true && binds[0].target === '/bootstrap/silo-init.sh', 'Unsupported Silo initializer bind');
    // An immutable release directory may move. Its bind bytes and the historical
    // container's actual bind path are validated independently.
    binds[0].source = '@verified-silo-initializer-script';
  }
  const consumers = Object.fromEntries(Object.entries(config.services).filter(([, row]) => Object.hasOwn(row.depends_on ?? {}, service))
    .map(([consumer, row]) => [consumer, row.depends_on[service]]));
  return canonical({ spec, consumers });
}

export function initializerShapeSha256(config, service) {
  return hash(JSON.stringify(initializerShape(config, service)));
}

function inspection(value) {
  return Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value;
}

function installed(containers, project, service) {
  const rows = containers.filter(row => row.Config?.Labels?.['com.docker.compose.service'] === service);
  need(rows.length === 1 && rows[0].Config.Labels['com.docker.compose.project'] === project &&
    rows[0].Config.Labels['com.docker.compose.oneoff'] === 'False', `Missing, repeated, or foreign installed service: ${service}`);
  return rows[0];
}

function configuredImage(spec, expected, byReference, service) {
  need(expected && imageId.test(expected.Id) && expected.Os === 'linux' && expected.Architecture === 'amd64',
    `Unverified executable initializer image: ${service}`);
  if (byReference !== undefined) {
    need(inspection(byReference)?.Id === expected.Id, `Executable initializer reference differs from the verified release: ${service}`);
  } else {
    const reference = spec.image;
    const immutable = typeof reference === 'string' && /^([a-z0-9./_-]+(?::[a-zA-Z0-9._-]+)?)@(sha256:[a-f0-9]{64})$/.exec(reference);
    const distribution = immutable && `${immutable[1].replace(/:[^/:]+$/, '')}@${immutable[2]}`;
    need(reference === expected.Id || distribution && expected.RepoDigests?.includes(distribution),
      `Executable initializer reference differs from the verified release: ${service}`);
  }
}

function environment(rows = []) {
  return Object.fromEntries(rows.map(value => {
    const index = value.indexOf('=');
    need(index > 0, 'Invalid initializer environment inspection');
    return [value.slice(0, index), value.slice(index + 1)];
  }));
}

function command(values) {
  return values?.map(value => value.replaceAll('$$', '$')) ?? [];
}

function assertContainerSettings(container, spec, historical, executable, service) {
  const actual = container.Config;
  const host = container.HostConfig;
  const current = executable.Config;
  const defaults = historical.Config;
  const environmentOverrides = Object.fromEntries(Object.entries(spec.environment ?? {}).map(([key, value]) => {
    need(typeof value === 'string', `Unresolved initializer environment: ${service}`);
    return [key, value.replaceAll('$$', '$')];
  }));
  const workingDir = spec.working_dir ?? defaults.WorkingDir;
  const user = spec.user ?? defaults.User;
  const entrypoint = spec.entrypoint ?? defaults.Entrypoint;
  const cmd = spec.command ?? defaults.Cmd;
  need((spec.working_dir ?? current.WorkingDir) === workingDir && (spec.user ?? current.User) === user &&
    equal(command(spec.entrypoint ?? current.Entrypoint), command(entrypoint)) && equal(command(spec.command ?? current.Cmd), command(cmd)),
  `Executable initializer command, entrypoint, working directory, or user changed: ${service}`);
  need(actual.WorkingDir === workingDir && actual.User === user && equal(actual.Entrypoint ?? [], command(entrypoint)) &&
    equal(actual.Cmd ?? [], command(cmd)) && equal(environment(actual.Env), { ...environment(defaults.Env), ...environmentOverrides }),
  `Historical initializer settings differ from the approved contract: ${service}`);
  need((spec.restart ?? 'no') === 'no' && host?.RestartPolicy?.Name === 'no' && host.RestartPolicy.MaximumRetryCount === 0 &&
    host.Privileged === false && host.ReadonlyRootfs === true && spec.read_only === true && !spec.privileged &&
    !host.PidMode && !host.UTSMode && host.IpcMode !== 'host' && !host.Devices?.length && !host.DeviceRequests?.length &&
    Boolean(host.Init) === Boolean(spec.init) && equal(host.CapAdd ?? [], spec.cap_add ?? []) &&
    equal(host.CapDrop ?? [], spec.cap_drop ?? []) && equal(host.SecurityOpt ?? [], spec.security_opt ?? []) &&
    equal(Object.keys(host.Tmpfs ?? {}).sort(), [...(spec.tmpfs ?? [])].sort()),
  `Historical initializer host policy differs from the approved contract: ${service}`);
}

function assertStorage(receipt, config, containers, volumeRows) {
  for (const [logical, [service, destination]] of Object.entries(storage)) {
    const declared = config.volumes?.[logical];
    const anchor = receipt.volumes[logical];
    const metadata = volumeRows.filter(row => row.Name === anchor.name);
    const actual = installed(containers, receipt.project, service);
    const mounts = actual.Mounts?.filter(mount => mount.Type === 'volume') ?? [];
    need(declared?.name === anchor.name && metadata.length === 1 && metadata[0].CreatedAt === anchor.createdAt &&
      metadata[0].Labels?.['com.docker.compose.project'] === receipt.project && metadata[0].Labels['com.docker.compose.volume'] === logical &&
      metadata[0].Driver === (declared.driver ?? 'local') && equal(metadata[0].Options ?? {}, declared.driver_opts ?? {}) &&
      mounts.length === 1 && mounts[0].Name === anchor.name && mounts[0].Destination === destination && mounts[0].RW === true,
    `Adoption volume identity or ownership changed: ${logical}`);
  }
}

export function assertAdoptedResources({ receipt, project, config, containers, volumes, networks, databaseIdentity }) {
  need(reviewed.has(receipt) && receipt.project === project && config?.name === project && receipt.databaseIdentity === databaseIdentity,
    'Adoption receipt does not match the installed project or database');
  need(Array.isArray(containers) && Array.isArray(volumes) && Array.isArray(networks), 'Missing adoption resource inspections');
  assertStorage(receipt, config, containers, volumes);
  const networkName = config.networks?.core?.name;
  const found = networks.filter(row => row.Name === networkName);
  need(found.length === 1 && found[0].Id === receipt.networkId && found[0].Driver === (config.networks.core.driver ?? 'bridge') &&
    found[0].Labels?.['com.docker.compose.project'] === project && found[0].Labels['com.docker.compose.network'] === 'core',
  'Adoption core network identity or ownership changed');
  return networkName;
}

function assertAdoptedInitializer({ receipt, project, config, containers, archivedSources, images,
  configuredImages, historicalImages, contractHashes }, networkName, service) {
    const item = receipt.initializers[service];
    const role = historicalInitializerRoles[service];
    const spec = config.services?.[service];
    need(contractHashes?.[service] === item.contractSha256 && initializerShapeSha256(config, service) === item.shapeSha256,
      `Initialization contract changed: ${service}`);
    const executable = inspection(images?.[role]);
    const historical = inspection(historicalImages?.[item.imageId]);
    configuredImage(spec, executable, configuredImages?.[service], service);
    need(archivedSources?.[item.sourceCommit] === item.archiveSha256 && historical?.Id === item.imageId &&
      historical.Os === 'linux' && historical.Architecture === 'amd64' &&
      (historical.Config?.Labels?.['org.opencontainers.image.revision'] ?? null) === item.imageRevision &&
      (role === 'backend' ? item.imageRevision === item.sourceCommit && historical.Config.Labels['io.jiffoo.role'] === role : historical.Id === executable.Id),
    `Historical initializer image provenance is not verified: ${service}`);
    const container = installed(containers, project, service);
    const state = container.State;
    need(container.Id === item.containerId && container.Image === item.imageId && container.RestartCount === 0 &&
      state?.Status === 'exited' && state.Running === false && state.Paused === false && state.Restarting === false &&
      state.OOMKilled === false && state.Dead === false && state.ExitCode === 0 && !state.Error &&
      state.StartedAt === item.startedAt && state.FinishedAt === item.finishedAt,
    `Historical initializer does not match the successful completion receipt: ${service}`);
    assertContainerSettings(container, spec, historical, executable, service);
    const endpoints = container.NetworkSettings?.Networks;
    need(container.HostConfig.NetworkMode === networkName && keysAre(endpoints, [networkName]) && endpoints[networkName].NetworkID === receipt.networkId,
      `Historical initializer belongs to a different network: ${service}`);
    const mounts = container.Mounts;
    if (service === 'db-init') {
      need(Array.isArray(mounts) && mounts.length === 0, 'Historical database initializer has unexpected mounts');
    } else if (service === 'silo-volume-init') {
      need(mounts?.length === 1 && mounts[0].Type === 'volume' && mounts[0].Name === receipt.volumes['silo-data'].name &&
        mounts[0].Destination === '/data' && mounts[0].RW === true, 'Historical Silo initializer volume binding changed');
    } else {
      need(mounts?.length === 1 && mounts[0].Type === 'bind' && mounts[0].Source === item.bindSource &&
        mounts[0].Destination === '/bootstrap/silo-init.sh' && mounts[0].RW === false, 'Historical Silo initializer script binding changed');
    }
}

export function assertAdoptedInitializers(args) {
  const networkName = assertAdoptedResources(args);
  for (const service of serviceNames) assertAdoptedInitializer(args, networkName, service);
  return new Set(serviceNames);
}

export function assertRetainedSiloInitializer(args) {
  const networkName = assertAdoptedResources(args);
  assertAdoptedInitializer(args, networkName, 'silo-init');
}
