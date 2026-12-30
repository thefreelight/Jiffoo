import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { assertManifest, assertDeployment, assertImage, assertSuccessfulCi, assertFullUpdateEvidence, sourceDeploymentPolicy, deploymentFiles, roles, requiredJobs, sha256 } from '../deploy/release/identity.mjs';
import { assertAdoptedInitializers, initializerShapeSha256, readAdoption } from '../deploy/release/adoption.mjs';
import { checkPrivateBundleInventory } from './check-private-bundle-inventory.mjs';
import { readRetirementState } from '../deploy/release/adoption-context.mjs';
import { coreHistorySql, executeCoreMigrations } from '../deploy/release/core-migrations.mjs';
import { assertCoreRollbackEvents, assertRetiredCoreMigrationCompleted, confirmedPlan, planDigest,
  requiresRetiredCoreMigration } from '../deploy/release/update.mjs';
import { persistRetirementEvidence, readRetirementIntent, remainingRetirementContainers, retiredCompose, retirementCompletion, retirementIntent, validateRetiredDeployment } from '../deploy/release/retirement.mjs';

const commit = 'a'.repeat(40), digest = 'sha256:' + 'b'.repeat(64);

const coreSource = (name, sql) => ({ name, sql, checksum: sha256(Buffer.from(sql)) });
const coreIdentity = ({ name, checksum }) => ({ name, checksum });
const coreWitness = ({ name, checksum }) => ({ migration_name: name, checksum, finished_at: 'finished', rolled_back_at: null });
const priorCore = coreSource('001_base', 'SELECT 1');
const pendingCore = [coreSource('002_first', 'SELECT 2'), coreSource('003_second', 'SELECT 3')];

function retiredCorePlan(overrides = {}) {
  const plan = {
    paths: { confirmation: '' },
    adoption: { retired: { services: ['db-init', 'silo-volume-init'], intentSha256: 'a'.repeat(64), completionSha256: 'b'.repeat(64) } },
    initializerIsolation: [], packages: [], environmentAdditions: [], restartPolicyChanges: [], loggingChanges: [],
    migrations: pendingCore.map(coreIdentity), ...overrides,
  };
  plan.digest = planDigest(plan);
  plan.paths.confirmation = plan.digest;
  return plan;
}

test('confirmed updates admit only completed retirement and a fresh backup for pending Core migrations', () => {
  const plan = retiredCorePlan();
  assert.doesNotThrow(() => confirmedPlan(plan));
  assert.equal(requiresRetiredCoreMigration(plan), true);
  assert.throws(() => confirmedPlan({ ...plan, paths: { confirmation: 'wrong' } }), /confirmation/);
  assert.throws(() => confirmedPlan(retiredCorePlan({ reusedBackupSha256: 'c'.repeat(64) })), /fresh backup/);
  assert.throws(() => confirmedPlan(retiredCorePlan({ adoption: { retired: { ...plan.adoption.retired, completionSha256: null } } })), /completed initializer retirement/);
  assert.throws(() => confirmedPlan(retiredCorePlan({ retire: true, adoption: {}, initializerIsolation: ['db-init', 'silo-volume-init'] })), /cannot be combined/);
  assert.throws(() => confirmedPlan(retiredCorePlan({ adoption: {} })), /must not migrate/);
  const unchanged = retiredCorePlan({ migrations: [] });
  assert.doesNotThrow(() => confirmedPlan(unchanged));
  assert.equal(requiresRetiredCoreMigration(unchanged), false);
  assert.doesNotThrow(() => assertRetiredCoreMigrationCompleted(unchanged, []));
});

test('retired update activation and recovery distinguish success, partial rollback and an unknown COMMIT', async t => {
  for (const outcome of ['success', 'partial failure', 'unknown commit', 'lost commit acknowledgement']) {
    await t.test(outcome, async () => {
      const plan = retiredCorePlan(), events = [], ledger = [coreWitness(priorCore)];
      confirmedPlan(plan);
      let staged;
      const client = { async query(sql, params) {
        if (sql === coreHistorySql) return { rows: [...ledger] };
        if (sql === 'BEGIN') staged = null;
        else if (sql === 'ROLLBACK') staged = null;
        else if (sql.startsWith('INSERT INTO public._prisma_migrations')) {
          staged = coreWitness({ checksum: params[1], name: params[2] });
        } else if (sql === 'COMMIT') {
          assert.ok(staged);
          if (outcome === 'unknown commit') throw Object.assign(new Error('connection lost during COMMIT'), { code: 'ECONNRESET' });
          ledger.push(staged);
          staged = null;
          if (outcome === 'lost commit acknowledgement') throw Object.assign(new Error('connection lost after COMMIT'), { code: 'ECONNRESET' });
        } else if (outcome === 'partial failure' && sql === pendingCore[1].sql) {
          throw Object.assign(new Error('invalid statement'), { code: '22012' });
        }
        return { rows: [] };
      } };
      const execute = () => executeCoreMigrations(client, [priorCore, ...pendingCore], [coreIdentity(priorCore)],
        sql => ({ sql, wrapperStripped: false }), async event => events.push(event));
      if (outcome === 'success') {
        await execute();
        assert.deepEqual(ledger, [priorCore, ...pendingCore].map(coreWitness));
        assert.doesNotThrow(() => assertRetiredCoreMigrationCompleted(plan, events));
      } else {
        await assert.rejects(execute, { code: outcome === 'partial failure' ? '22012' : 'ECONNRESET' });
        const committed = outcome === 'unknown commit' ? [priorCore] : [priorCore, pendingCore[0]];
        assert.deepEqual(ledger, committed.map(coreWitness));
        assert.equal(events.at(-1).status, outcome === 'partial failure' ? 'aborted' : 'unknown');
        assert.throws(() => assertRetiredCoreMigrationCompleted(plan, events), /confirmed Core migration results/);
      }
      assert.throws(() => assertCoreRollbackEvents(events), /forbids application rollback/);
    });
  }
});

function fixture() {
  return { schemaVersion: 1, repository: 'thefreelight/Jiffoo', version: '1.0.154', sourceCommit: commit, mode: 'acceptance', platform: 'linux/amd64', verifierImage: digest, ci: null,
    images: Object.fromEntries(roles.map(role => [role, { reference: digest, digest, platformDigest: digest }])),
    deployment: deploymentFiles.map(path => ({ path, size: 1, sha256: sha256(Buffer.from('x')) })) };
}

function adoptionFixture() {
  const project = 'legacy-test', databaseIdentity = 'jiffoo_core:7420', networkId = 'a'.repeat(64);
  const networkName = `${project}_core`, startedAt = '2026-12-26T12:00:00.000000000Z', finishedAt = '2026-12-26T12:00:03.000000000Z';
  const historicalCommit = '2'.repeat(40), archiveSha256 = '3'.repeat(64);
  const old = `sha256:${'4'.repeat(64)}`, current = `sha256:${'5'.repeat(64)}`, silo = `sha256:${'6'.repeat(64)}`;
  const script = '/history/site/silo-init.sh';
  const sites = [['postgres', 'postgres-data', '/var/lib/postgresql'], ['redis', 'redis-data', '/data'], ['silo', 'silo-data', '/data']];
  const labels = service => ({ 'com.docker.compose.project': project, 'com.docker.compose.service': service, 'com.docker.compose.oneoff': 'False' });
  const image = (id, workdir, entrypoint, revision, role) => ({ Id: id, Os: 'linux', Architecture: 'amd64', Config: { WorkingDir: workdir,
    Entrypoint: entrypoint, User: '1000:1000', Env: ['PATH=/usr/bin'], Labels: {
      ...(revision ? { 'org.opencontainers.image.revision': revision } : {}), ...(role ? { 'io.jiffoo.role': role } : {}),
    } } });
  const images = { backend: [image(current, '/app', ['/init-node'], commit, 'backend')], silo: [image(silo, '/', ['/silo'], null)] };
  const historicalImages = { [old]: [image(old, '/app', ['/init-node'], historicalCommit, 'backend')], [silo]: images.silo };
  const config = { name: project, networks: { core: { name: networkName } }, volumes: {}, services: {} };
  const volumes = [], containers = [];
  const networks = [{ Name: networkName, Id: networkId, Driver: 'bridge', Labels: { 'com.docker.compose.project': project, 'com.docker.compose.network': 'core' } }];
  const record = { version: 1, project, databaseIdentity, networkId, volumes: {}, initializers: {} };
  for (const [service, logical, destination] of sites) {
    const volume = `${project}_${logical}`;
    config.volumes[logical] = { name: volume };
    config.services[service] = { volumes: [{ type: 'volume', source: logical, target: destination }] };
    record.volumes[logical] = { name: volume, createdAt: startedAt };
    volumes.push({ Name: volume, CreatedAt: startedAt, Driver: 'local', Options: null,
      Labels: { 'com.docker.compose.project': project, 'com.docker.compose.volume': logical } });
    containers.push({ Config: { Labels: labels(service) }, Mounts: [{ Type: 'volume', Name: volume, Destination: destination, RW: true }] });
  }
  const list = [
    ['db-init', old, ['node', '/app/db-init.mjs'], [], undefined],
    ['silo-volume-init', old, ['node', '-e', 'volume check'], [{ type: 'volume', source: 'silo-data', target: '/data' }], undefined],
    ['silo-init', silo, ['/bootstrap/silo-init.sh'], [{ type: 'bind', source: '/release/silo-init.sh', target: '/bootstrap/silo-init.sh', read_only: true }], ['/bin/sh']],
  ];
  const contractHashes = {};
  config.services.silo.depends_on = { 'silo-volume-init': { condition: 'service_completed_successfully' } };
  config.services['api-1'] = { depends_on: { 'db-init': { condition: 'service_completed_successfully' }, 'silo-init': { condition: 'service_completed_successfully' } } };
  for (const [index, [service, historicalId, command, binds, entrypoint]] of list.entries()) {
    const history = historicalImages[historicalId][0].Config;
    const serviceConfig = { image: historicalId === old ? current : 'example/silo:v1@' + silo, user: '1000:1000', command, read_only: true,
      volumes: binds, tmpfs: ['/tmp'], networks: { core: null }, environment: { MODE: 'test' }, ...(entrypoint ? { entrypoint } : {}) };
    config.services[service] = serviceConfig;
    const containerId = String(index + 7).repeat(64);
    const mounts = service === 'silo-volume-init' ? [{ Type: 'volume', Name: record.volumes['silo-data'].name, Destination: '/data', RW: true }]
      : service === 'silo-init' ? [{ Type: 'bind', Source: script, Destination: '/bootstrap/silo-init.sh', RW: false }] : [];
    const state = { Status: 'exited', Running: false, Paused: false, Restarting: false, OOMKilled: false, Dead: false, ExitCode: 0, Error: '', StartedAt: startedAt, FinishedAt: finishedAt };
    containers.push({ Id: containerId, Image: historicalId, RestartCount: 0, State: state,
      Config: { Labels: labels(service), WorkingDir: history.WorkingDir, Entrypoint: entrypoint ?? history.Entrypoint, Cmd: command, User: history.User, Env: [...history.Env, 'MODE=test'] },
      HostConfig: { RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, NetworkMode: networkName, Privileged: false, ReadonlyRootfs: true, Tmpfs: { '/tmp': '' } },
      Mounts: mounts, NetworkSettings: { Networks: { [networkName]: { NetworkID: networkId } } } });
    contractHashes[service] = sha256(Buffer.from(`behavior:${service}`));
    record.initializers[service] = { containerId, imageId: historicalId, imageRevision: history.Labels['org.opencontainers.image.revision'] ?? null,
      sourceCommit: historicalCommit, archiveSha256, startedAt, finishedAt, contractSha256: contractHashes[service],
      shapeSha256: initializerShapeSha256(config, service), ...(service === 'silo-init' ? { bindSource: script } : {}) };
  }
  images.silo[0].RepoDigests = ['example/silo@' + silo];
  const bytes = JSON.stringify(record), reviewed = sha256(Buffer.from(bytes));
  const receipt = readAdoption(bytes, reviewed, project);
  return { record, bytes, reviewed, args: { receipt, project, databaseIdentity, config, containers, volumes, networks, images,
    historicalImages, contractHashes, archivedSources: { [historicalCommit]: archiveSha256 } } };
}

test('reviewed historical initializers are verified separately from current and next executable images', () => {
  const { args, record } = adoptionFixture();
  const roles = new Set(['db-init', 'silo-volume-init', 'silo-init']);
  assert.notEqual(record.initializers['db-init'].imageId, args.images.backend[0].Id);
  assert.deepEqual(assertAdoptedInitializers(args), roles);
  const next = structuredClone(args);
  const releaseImage = `sha256:${'b'.repeat(64)}`;
  next.receipt = args.receipt;
  next.images.backend[0].Id = releaseImage;
  next.config.services['db-init'].image = releaseImage;
  next.config.services['silo-volume-init'].image = releaseImage;
  next.config.services['silo-init'].volumes[0].source = '/new-release/silo-init.sh';
  assert.deepEqual(assertAdoptedInitializers(next), roles);
  assert.deepEqual(assertAdoptedInitializers(args), roles);
  next.config.services['db-init'].image = args.images.backend[0].Id;
  assert.throws(() => assertAdoptedInitializers(next), /reference differs/);
});

test('retirement refuses unconfirmed plans or unverifiable backups before producing evidence', () => {
  const { args, bytes, reviewed } = adoptionFixture();
  const parameters = { receiptBytes: bytes, receiptSha256: reviewed, proof: args, planSha256: '1'.repeat(64),
    sourceCommit: '2'.repeat(40), targetCommit: '3'.repeat(40), backupSha256: '4'.repeat(64), backupDirectory: '/unsupported-backup-fixture' };
  assert.throws(() => retirementIntent(parameters), /exact plan confirmation/);
  assert.throws(() => retirementIntent({ ...parameters, confirmedSha256: parameters.planSha256 }));
});

test('retirement revalidates an interrupted removal and refuses conflicting evidence, resources or containers', t => {
  const { args, bytes, reviewed, record } = adoptionFixture();
  const sorted = value => Array.isArray(value) ? value.map(sorted)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
  const row = {
    version: 2, kind: 'initializer-retirement', project: args.project, receiptSha256: reviewed,
    planSha256: '1'.repeat(64), backupSha256: '4'.repeat(64), sourceCommit: '2'.repeat(40), targetCommit: '3'.repeat(40),
    databaseIdentity: record.databaseIdentity, networkId: record.networkId, volumes: record.volumes,
    initializers: { 'db-init': record.initializers['db-init'], 'silo-volume-init': record.initializers['silo-volume-init'] },
  };
  const encode = value => Buffer.from(JSON.stringify(sorted(value)) + '\n');
  const raw = encode(row), hash = sha256(raw);
  const read = (input, digest = hash) => readRetirementIntent(input, digest, bytes, reviewed, args.project);
  const intent = read(raw);
  assert.throws(() => read(encode({ ...row, version: 1 })), /digest/);
  const tampered = encode({ ...row, networkId: '0'.repeat(64) });
  assert.throws(() => read(tampered, sha256(tampered)), /conflicts/);
  assert.throws(() => remainingRetirementContainers(structuredClone(intent), args.containers), /Unverified/);
  assert.deepEqual(remainingRetirementContainers(intent, args.containers), [row.initializers['db-init'].containerId, row.initializers['silo-volume-init'].containerId]);
  const containers = args.containers.filter(c => c.Id !== row.initializers['db-init'].containerId);
  assert.deepEqual(remainingRetirementContainers(intent, containers), [row.initializers['silo-volume-init'].containerId]);
  const state = { databaseIdentity: row.databaseIdentity, networkId: row.networkId, volumes: row.volumes, containers };
  assert.throws(() => retirementCompletion(intent, hash, state), /incomplete/);
  const remaining = containers.filter(c => c.Id !== row.initializers['silo-volume-init'].containerId);
  assert.throws(() => retirementCompletion(intent, hash, { ...state, containers: remaining, databaseIdentity: 'different' }), /identity changed/);
  assert.throws(() => remainingRetirementContainers(intent, [...remaining,
    { ...containers.find(c => c.Id === row.initializers['silo-volume-init'].containerId), Id: 'foreign-id' }]), /no longer matches/);
  const completionBytes = retirementCompletion(intent, hash, { ...state, containers: remaining });
  assert.equal(JSON.parse(completionBytes).intentSha256, hash);
  const durable = mkdtempSync(join(tmpdir(), 'jiffoo-retirement-recovery-'));
  t.after(() => rmSync(durable, { recursive: true, force: true }));
  const journal = { project: args.project, retirementVersion: 2, planHash: row.planSha256, backupHash: row.backupSha256,
    retirementIntentHash: hash, retirementCompletionHash: sha256(completionBytes) };
  writeFileSync(join(durable, 'journal.json'), JSON.stringify(journal));
  writeFileSync(join(durable, 'initializer-retirement-intent.json'), raw);
  assert.throws(() => readRetirementState(durable, args.project, bytes, reviewed), /ENOENT/);
  writeFileSync(join(durable, 'initializer-retirement-complete.json'), completionBytes);
  assert.equal(readRetirementState(durable, args.project, bytes, reviewed).record.planSha256, journal.planHash);
  writeFileSync(join(durable, 'journal.json'), JSON.stringify({ ...journal, backupHash: 'f'.repeat(64) }));
  assert.throws(() => readRetirementState(durable, args.project, bytes, reviewed), /confirmed journal/);
  const projected = retiredCompose(args.config);
  assert.equal(projected.services['db-init'], undefined);
  assert.equal(projected.services['silo-volume-init'], undefined);
  assert.deepEqual(projected.services['silo-init'], args.config.services['silo-init']);
  assert.deepEqual(projected.services['api-1'].depends_on, { 'silo-init': { condition: 'service_completed_successfully' } });
  assert.ok(args.config.services['db-init']);
  const validation = { proof: { ...args, config: projected, containers: remaining }, record: intent, intentSha256: hash,
    completionBytes, completionSha256: sha256(completionBytes), receiptBytes: bytes, receiptSha256: reviewed };
  validateRetiredDeployment(validation);
  assert.throws(() => validateRetiredDeployment({ ...validation, completionBytes: Buffer.from('{}') }), /completion/);
  assert.throws(() => validateRetiredDeployment({ ...validation, proof: { ...validation.proof, containers } }), /incomplete/);
  assert.throws(() => validateRetiredDeployment({ ...validation, proof: { ...validation.proof, config: args.config } }), /remains executable/);
  const changedSilo = structuredClone(projected);
  changedSilo.services['silo-init'].command = ['different'];
  assert.throws(() => validateRetiredDeployment({ ...validation, proof: { ...validation.proof, config: changedSilo } }), /Initialization contract changed/);
  const unexpected = structuredClone(args.config);
  unexpected.services.postgres.depends_on = { 'db-init': { condition: 'service_completed_successfully' } };
  assert.throws(() => retiredCompose(unexpected), /Unexpected retired initializer dependency/);
});

test('retirement evidence publication is no-replace and idempotent', { skip: process.platform === 'win32' }, t => {
  const state = mkdtempSync(join(tmpdir(), 'jiffoo-retirement-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const bytes = Buffer.from('synthetic retirement evidence\n');
  assert.equal(persistRetirementEvidence(state, 'intent', bytes), sha256(bytes));
  assert.equal(persistRetirementEvidence(state, 'intent', bytes), sha256(bytes));
  assert.throws(() => persistRetirementEvidence(state, 'intent', Buffer.from('conflicting')), /Conflicting/);
  assert.deepEqual(readFileSync(join(state, 'initializer-retirement-intent.json')), bytes);
});

test('private package start refuses to recreate missing initializers but still admits a fresh project', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'jiffoo-start-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'release', 'bin'), { recursive: true });
  mkdirSync(join(root, 'commands'));
  writeFileSync(join(root, 'release', 'bin', 'jiffoo-host'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(root, 'release', 'release.json'), '{"sourceCommit":"fixture","verifierImage":"fixture"}\n');
  writeFileSync(join(root, 'private-host.sh'), readFileSync(new URL('../deploy/private/private-host.sh', import.meta.url)));
  writeFileSync(join(root, 'commands', 'docker'), `#!/bin/sh
case "$1" in
  ps) if [ "$FIXTURE" = occupied ]; then
    case "$*" in *service=db-init*) :;; *) printf '%s\\n' 123456789abc;; esac
  fi ;;
  compose) case "$*" in *' up '*) printf '%s\\n' 'FIXTURE_UP';; *) printf '{}\\n';; esac ;;
  run) cat >/dev/null ;;
  *) exit 69;;
esac
`, { mode: 0o700 });
  const run = fixture => spawnSync('sh', [join(root, 'private-host.sh'), 'start', 'fixture'], {
    env: { ...process.env, FIXTURE: fixture, PATH: join(root, 'commands') + ':' + process.env.PATH }, encoding: 'utf8',
  });
  const occupied = run('occupied');
  assert.equal(occupied.status, 1, occupied.stderr);
  assert.match(occupied.stderr, /retired initializers/);
  assert.doesNotMatch(occupied.stdout, /FIXTURE_UP/);
  const fresh = run('empty');
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /FIXTURE_UP/);
});

test('adoption rejects tampering, unreviewed copies and roles outside the documented inventory', () => {
  const { args, bytes, reviewed, record } = adoptionFixture();
  assert.throws(() => readAdoption(bytes + '\n', reviewed, args.project), /reviewed digest/);
  assert.throws(() => readAdoption(bytes, reviewed, 'foreign-project'), /receipt identity/);
  assert.throws(() => assertAdoptedInitializers({ ...args, receipt: structuredClone(args.receipt) }), /does not match/);
  record.initializers['api-1'] = record.initializers['db-init'];
  const extra = JSON.stringify(record);
  assert.throws(() => readAdoption(extra, sha256(Buffer.from(extra)), args.project), /receipt inventory/);
});

test('adoption rejects unsafe completion, changed contracts, foreign resources and missing image provenance', () => {
  const unsafe = [
    [a => { a.containers[3].State.Running = true; }, /successful completion/],
    [a => { a.containers[3].State.Paused = true; }, /successful completion/],
    [a => { a.containers[3].State.Restarting = true; }, /successful completion/],
    [a => { a.containers[3].State.ExitCode = 1; }, /successful completion/],
    [a => { a.containers[3].State.OOMKilled = true; }, /successful completion/],
    [a => { a.containers[3].State.FinishedAt = '2026-12-27T12:00:03Z'; }, /successful completion/],
    [a => { a.containers[3].HostConfig.RestartPolicy.Name = 'always'; }, /host policy/],
    [a => { a.containers.push(structuredClone(a.containers[3])); }, /repeated/],
    [a => { a.volumes[0].Driver = 'foreign'; }, /volume identity/],
    [a => { a.volumes[0].Labels['com.docker.compose.project'] = 'foreign'; }, /volume identity/],
    [a => { a.volumes[0].CreatedAt = '2026-12-27T12:00:03Z'; }, /volume identity/],
    [a => { a.containers[4].Mounts[0].RW = false; }, /volume binding/],
    [a => { a.containers[5].Mounts[0].Source = '/foreign/silo-init.sh'; }, /script binding/],
    [a => { a.networks[0].Id = 'b'.repeat(64); }, /core network identity/],
    [a => { a.databaseIdentity = 'jiffoo_core:7421'; }, /does not match/],
    [a => { a.config.services['db-init'].command = ['node', 'different-init.mjs']; }, /Initialization contract changed/],
    [a => { a.config.services['api-1'].depends_on['db-init'].condition = 'service_started'; }, /Initialization contract changed/],
    [a => { a.contractHashes['db-init'] = 'b'.repeat(64); }, /Initialization contract changed/],
    [a => { a.images.backend[0].Config.Entrypoint = ['/different']; }, /Executable initializer command/],
    [a => { a.archivedSources = {}; }, /image provenance/],
    [a => { delete a.historicalImages[a.containers[3].Image]; }, /image provenance/],
    [a => { a.historicalImages[a.containers[3].Image][0].Config.Labels['org.opencontainers.image.revision'] = 'b'.repeat(40); }, /image provenance/],
  ];
  for (const [mutate, verdict] of unsafe) {
    const { args } = adoptionFixture();
    mutate(args);
    assert.throws(() => assertAdoptedInitializers(args), verdict);
  }
});

function offlineBundle(t) {
  const directory = mkdtempSync(join(tmpdir(), 'private-bundle-inventory-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const items = new Map([
    ...['INSTALL.md', 'check-compose.mjs', 'image-identities.json', 'images.tar', 'private-host.sh', 'private.env.example'].map(name => [name, 'fixture']),
    ['release/release.json', JSON.stringify(fixture())],
    ...deploymentFiles.map(name => [`release/${name}`, 'x']),
  ]);
  for (const [name, bytes] of items) {
    const filename = join(directory, name);
    mkdirSync(dirname(filename), { recursive: true });
    writeFileSync(filename, bytes);
  }
  const sums = [...items].map(([name, bytes]) => `${sha256(Buffer.from(bytes))}  ${name}\n`).join('');
  writeFileSync(join(directory, 'SHA256SUMS'), sums);
  return { directory, sums, counted: items.size };
}

test('clean private bundle has a complete inventory and checksums for the chosen commit', async t => {
  const { directory, counted } = offlineBundle(t);
  assert.deepEqual(await checkPrivateBundleInventory(directory, commit), { commit, checkedMembers: counted });
  await assert.rejects(checkPrivateBundleInventory(directory, 'c'.repeat(40)), /private release metadata/);
});

test('private bundle rejects an unlisted extra deployment environment even when all known files match', async t => {
  const { directory } = offlineBundle(t);
  writeFileSync(join(directory, 'release', 'deploy', 'compose', '.env'), 'SYNTHETIC_FIXTURE=only');
  await assert.rejects(checkPrivateBundleInventory(directory, commit), /Unexpected or non-regular/);
});

test('private bundle rejects incomplete, duplicated, or modified checksum members', async t => {
  const { directory, sums } = offlineBundle(t);
  const file = join(directory, 'SHA256SUMS');
  const [first, ...rest] = sums.trimEnd().split('\n');
  writeFileSync(file, rest.join('\n') + '\n');
  await assert.rejects(checkPrivateBundleInventory(directory, commit), /Incomplete checksum/);
  writeFileSync(file, sums + first + '\n');
  await assert.rejects(checkPrivateBundleInventory(directory, commit), /Invalid checksum/);
  writeFileSync(file, sums);
  writeFileSync(join(directory, 'images.tar'), 'modified fixture');
  await assert.rejects(checkPrivateBundleInventory(directory, commit), /Bundle member checksum mismatch/);
});
test('release schema rejects unknown fields, mismatched source and production use of local fixtures', () => {
  assertManifest(fixture(), commit, true);
  for (const mutate of [value => { value.extra = true; }, value => { value.sourceCommit = 'c'.repeat(40); }, value => { value.images.backend.reference = 'mutable:latest'; }, value => { value.deployment.pop(); }]) {
    const value = fixture(); mutate(value); assert.throws(() => assertManifest(value, commit, true));
  }
  assert.throws(() => assertManifest(fixture(), commit, false), /Local acceptance/);
});
test('source inventory is bound to its verified image and stays exact across versions', () => {
  const manifest = fixture();
  const paths = [...deploymentFiles, 'deploy/release/source-only.json'];
  manifest.deployment.push({ path: paths.at(-1), size: 1, sha256: sha256(Buffer.from('x')) });
  const policy = { sourceCommit: commit, verifierImage: digest, deploymentFiles: paths };
  assertManifest(manifest, commit, true, sourceDeploymentPolicy(policy, manifest));
  assert.throws(() => assertManifest(manifest, commit, true), /inventory/);
  for (const changed of [{ ...policy, sourceCommit: 'c'.repeat(40) }, { ...policy, verifierImage: 'sha256:' + 'd'.repeat(64) }, ...[[], [...paths, paths[0]], ['../escape'], ['/absolute'], ['a\\b']].map(deploymentFiles => ({ ...policy, deploymentFiles }))]) assert.throws(() => sourceDeploymentPolicy(changed, manifest));
  manifest.deployment.pop();
  assert.throws(() => assertManifest(manifest, commit, true, paths), /inventory/);
  manifest.deployment.push(manifest.deployment[0]);
  assert.throws(() => assertManifest(manifest, commit, true, paths), /inventory/);
});

test('deployment checks catch modified bytes without trusting supplied checksums or unsafe paths', () => {
  const directory = mkdtempSync(join(tmpdir(), 'release-integrity-'));
  try {
    const manifest = fixture();
    for (const file of manifest.deployment) { const path = join(directory, file.path); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'x'); }
    assertDeployment(manifest, directory);
    writeFileSync(join(directory, deploymentFiles[0]), 'edited');
    assert.throws(() => assertDeployment(manifest, directory), /checksum mismatch/);
    manifest.deployment[0].path = '../escape'; assert.throws(() => assertDeployment(manifest, directory), /Unsafe deployment/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('actual image platform, digest, source version and role must all match', () => {
  const manifest = fixture();
  const image = { Id: digest, Os: 'linux', Architecture: 'amd64', Config: { Labels: { 'org.opencontainers.image.revision': commit, 'org.opencontainers.image.version': manifest.version, 'io.jiffoo.role': 'backend' } } };
  assertImage(manifest, 'backend', [image]);
  for (const mutate of [value => { value.Architecture = 'arm64'; }, value => { value.Id = 'sha256:' + 'd'.repeat(64); }, value => { value.Config.Labels['org.opencontainers.image.revision'] = 'e'.repeat(40); }]) {
    const value = structuredClone(image); mutate(value); assert.throws(() => assertImage(manifest, 'backend', [value]));
  }
});
test('registry index and platform identities cannot be replaced by a tag or unrelated RepoDigest', () => {
  const manifest = fixture(); manifest.mode = 'ghcr'; manifest.ci = { runId: 1, sourceCommit: commit, conclusion: 'success' };
  for (const role of roles) manifest.images[role].reference = `ghcr.io/thefreelight/jiffoo-core-${role}@${digest}`;
  manifest.verifierImage = manifest.images.backend.reference;
  const platformDigest = 'sha256:' + 'c'.repeat(64); manifest.images.backend.platformDigest = platformDigest;
  const image = { Os: 'linux', Architecture: 'amd64', RepoDigests: [manifest.verifierImage], Descriptor: { digest: platformDigest }, Config: { Labels: { 'org.opencontainers.image.revision': commit, 'org.opencontainers.image.version': manifest.version, 'io.jiffoo.role': 'backend' } } };
  const index = { manifests: [{ platform: { os: 'linux', architecture: 'amd64' }, digest: platformDigest }] };
  assertImage(manifest, 'backend', [image], index);
  const wrong = structuredClone(image); wrong.Descriptor.digest = digest;
  assert.throws(() => assertImage(manifest, 'backend', [wrong], index), /descriptor mismatch/);
  wrong.RepoDigests = ['other/repository@' + digest]; assert.throws(() => assertImage(manifest, 'backend', [wrong], index), /distribution digest mismatch/);
});
test('publishing refuses wrong commits, failed jobs, cancelled jobs and incomplete full gates', () => {
  const run = { head_sha: commit, path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success' };
  const jobs = requiredJobs.map(name => ({ name, status: 'completed', conclusion: 'success' }));
  assertSuccessfulCi(run, jobs, commit);
  assert.throws(() => assertSuccessfulCi({ ...run, head_sha: 'd'.repeat(40) }, jobs, commit));
  for (const conclusion of ['failure', 'skipped', 'cancelled']) assert.throws(() => assertSuccessfulCi(run, [{ ...jobs[0], conclusion }, ...jobs.slice(1)], commit));
  assert.throws(() => assertSuccessfulCi(run, jobs.slice(1), commit));
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /workflow_dispatch:/); assert.match(workflow, /packages: write/); assert.match(workflow, /persist-credentials: false/);
  assert.ok(!/uses: (?:docker\/|sigstore\/)/.test(workflow));
});

test('full update evidence binds the dev dispatch and completed job to one valid result', () => {
  const run = { head_sha: commit, head_branch: 'dev', event: 'workflow_dispatch', head_repository: { full_name: 'thefreelight/Jiffoo' },
    path: '.github/workflows/update-full.yml', status: 'completed', conclusion: 'success' };
  const jobs = [{ name: 'update-full', status: 'completed', conclusion: 'success' }];
  const result = { group: 'update', profile: 'full', commit, valid: true, results: [['Run no-migration update acceptance', 'PASS', '9.00s']] };
  assertFullUpdateEvidence(run, jobs, result, commit);
  for (const bad of [{ head_sha: 'd'.repeat(40) }, { head_branch: 'main' }, { event: 'push' },
    { path: '.github/workflows/imager-full-update-check.yml' }, { head_repository: { full_name: 'some-fork/Jiffoo' } }]) {
    assert.throws(() => assertFullUpdateEvidence({ ...run, ...bad }, jobs, result, commit), /dev full update run/);
  }
  for (const bad of [[], [{ ...jobs[0], conclusion: 'skipped' }], [...jobs, jobs[0]]]) {
    assert.throws(() => assertFullUpdateEvidence(run, bad, result, commit), /job did not succeed/);
  }
  for (const bad of [{ commit: 'e'.repeat(40) }, { profile: 'core' }, { partition: 'no-migration' }, { group: 'backup' },
    { valid: 'true' }, { results: [] }, { results: [['Run no-migration update acceptance', 'PASS']] },
    { results: [['Run no-migration update acceptance', 'SKIPPED', '0.00s']] }]) {
    assert.throws(() => assertFullUpdateEvidence(run, jobs, { ...result, ...bad }, commit), /exact-commit full update evidence/);
  }
});
