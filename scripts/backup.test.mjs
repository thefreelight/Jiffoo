import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { guardState, sealBackup, verifyBackup, fileHash, space } from '../deploy/release/backup.mjs';
import { deploymentFiles, roles, sha256 } from '../deploy/release/identity.mjs';
import { guardBackupDatabase } from './verify-backup.mjs';
import { businessRowsHash, paymentRuntimeFields } from '../deploy/compose/backup-snapshot.mjs';
import { assertEnvironmentUpgrade, assertInstalledImage, confirmedPlan, isLogRetentionAdoption, isRestartPolicyAdoption, normalizeShopNetworkAdoption, planDigest } from '../deploy/release/update.mjs';
import { auditDatabase } from '../deploy/release/audit-policy.mjs';

test('restored image references must resolve to the same verified immutable running image', () => {
  const expected = 'sha256:' + 'a'.repeat(64), wrong = 'sha256:' + 'b'.repeat(64);
  const container = { Image: expected, Config: { Image: expected } };
  assertInstalledImage(container, [{ Id: expected, RepoDigests: ['nginx@' + expected] }], expected);
  for (const configured of [[], [{ Id: wrong }], [{ Id: expected }, { Id: expected }]]) assert.throws(() => assertInstalledImage(container, configured, expected), /Installed image differs/);
  assert.throws(() => assertInstalledImage({ Image: wrong, Config: { Image: expected } }, [{ Id: expected }], expected), /Installed image differs/);
});

test('host audit binds local trial and CI databases to the installed project instead of its name', () => {
  const project = 'merchant-selected-project';
  const fixture = name => [
    { Config: { Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': 'api-1' }, Env: ['DATABASE_URL=postgresql://user:secret@postgres:5432/' + name] } },
    { Config: { Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': 'postgres' }, Env: ['POSTGRES_DB=' + name] } },
  ];
  for (const database of ['jiffoo_core', 'jiffoo_core_test']) assert.equal(auditDatabase(fixture(database), project, 'acceptance').database, database);
  const rows = fixture('jiffoo_core_test');
  for (const altered of [[], rows.slice(0, 1), [...rows, rows[0]], [...rows, rows[1]]]) assert.throws(() => auditDatabase(altered, project, 'acceptance'));
  assert.throws(() => auditDatabase(rows, 'other-project', 'acceptance'), /foreign project/);
  assert.throws(() => auditDatabase(fixture('jiffoo_core_test_orders'), project, 'acceptance'), /Unsupported acceptance database/);
  rows[1].Config.Env = ['POSTGRES_DB=jiffoo_core'];
  assert.throws(() => auditDatabase(rows, project, 'acceptance'), /differs from/);
  rows[1].Config.Env = ['POSTGRES_DB=jiffoo_core_test', 'POSTGRES_DB=jiffoo_core_test'];
  assert.throws(() => auditDatabase(rows, project, 'acceptance'), /unambiguous/);
});

test('application environment upgrades allow only explicit additions and preserve every existing value', () => {
  const current = { JWT_SECRET: 'original', ADMIN_URL: 'https://admin.example:8443' };
  assert.deepEqual(assertEnvironmentUpgrade(current, { ...current }), []);
  assert.deepEqual(assertEnvironmentUpgrade(current, { ...current, PLUGIN_FILE_URL_SECRET: 'independent' }), ['PLUGIN_FILE_URL_SECRET']);
  assert.deepEqual(assertEnvironmentUpgrade(undefined, { NEW_SETTING: 'value' }), ['NEW_SETTING']);
  for (const target of [{}, { ...current, JWT_SECRET: 'changed' }, { ...current, ADMIN_URL: 'https://other.example' }]) assert.throws(() => assertEnvironmentUpgrade(current, target), /cannot be changed or removed/);
});

test('only the declared runtime roles can adopt the maintenance-preserving restart policy', () => {
  for (const service of ['api-1', 'api-2', 'api-lb', 'edge', 'admin', 'shop', 'worker-1', 'worker-2', 'postgres', 'redis', 'silo']) {
    assert.equal(isRestartPolicyAdoption(service, undefined, 'unless-stopped'), true);
    assert.equal(isRestartPolicyAdoption(service, 'no', 'unless-stopped'), true);
    assert.equal(isRestartPolicyAdoption(service, 'always', 'unless-stopped'), false);
    assert.equal(isRestartPolicyAdoption(service, 'unless-stopped', 'no'), false);
    assert.equal(isRestartPolicyAdoption(service, 'no', 'always'), false);
  }
  for (const service of ['db-init', 'silo-init', 'silo-volume-init']) {
    assert.equal(isRestartPolicyAdoption(service, 'no', 'unless-stopped'), false);
  }
});

test('updates adopt only the canonical logging target and require its exact plan digest', () => {
  const logging = { driver: 'json-file', options: { 'max-file': '5', 'max-size': '20m' } };
  assert.equal(isLogRetentionAdoption(undefined, logging), true);
  assert.equal(isLogRetentionAdoption({ driver: 'local' }, logging), false);
  assert.equal(isLogRetentionAdoption(undefined, { ...logging, options: { 'max-size': '20m' } }), false);
  assert.equal(isLogRetentionAdoption(undefined, { ...logging, options: { ...logging.options, mode: 'non-blocking' } }), false);
  const plan = { paths: {}, migrations: [], packages: [], environmentAdditions: [],
    loggingChanges: [{ service: 'postgres', logging }] };
  plan.digest = planDigest(plan);
  assert.throws(() => confirmedPlan(plan), /Log retention confirmation/);
  plan.paths.confirmation = plan.digest;
  confirmedPlan(plan);
  plan.loggingChanges[0].logging.options['max-file'] = '1';
  assert.throws(() => confirmedPlan(plan), /Plan digest mismatch/);
});

test('runtime restart adoption requires the exact plan confirmation even without migrations', () => {
  const plan = { paths: {}, migrations: [], packages: [], environmentAdditions: [],
    restartPolicyChanges: [{ service: 'api-1', from: 'no', to: 'unless-stopped' }] };
  plan.digest = planDigest(plan);
  assert.throws(() => confirmedPlan(plan), /Runtime recovery confirmation/);
  plan.paths.confirmation = plan.digest;
  confirmedPlan(plan);
  plan.restartPolicyChanges[0].service = 'edge';
  assert.throws(() => confirmedPlan(plan), /Plan digest mismatch/);
});

test('Compose recovery does not flow through the shared bootstrap backend anchor', () => {
  const compose = readFileSync(new URL('../deploy/compose/compose.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(compose.split('x-nginx:')[0], /restart:/);
  for (const role of ['api-1', 'api-2']) {
    assert.match(compose, new RegExp(`^  ${role}: \\{ <<: \\*backend, restart: unless-stopped \\}$`, 'm'));
  }
  assert.match(compose, /x-nginx:[\s\S]*?restart: unless-stopped[\s\S]*?^services:/m);
  assert.match(compose, /^  api-lb:\r?\n    <<: \*nginx$/m);
  assert.match(compose, /^  edge:\r?\n    <<: \*nginx$/m);
});

test('proxy readiness retries use separate peers and transport failures are 503 only on readiness routes', () => {
  const lb = readFileSync(new URL('../deploy/compose/api-lb.conf', import.meta.url), 'utf8');
  const edge = readFileSync(new URL('../deploy/compose/edge.conf.template', import.meta.url), 'utf8');
  const peers = lb.match(/upstream api_readiness \{([^}]+)\}/)?.[1] ?? '';
  assert.equal((peers.match(/max_fails=0/g) ?? []).length, 2);
  assert.match(lb, /location = \/health \{[^}]+proxy_pass http:\/\/api_readiness\/health\/ready;/);
  assert.match(lb, /location \/ \{ proxy_pass http:\/\/api; \}/);
  for (const config of [lb, edge]) {
    assert.equal((config.match(/error_page 502 504 = @readiness_unavailable;/g) ?? []).length,
      (config.match(/location = \/health \{/g) ?? []).length);
    assert.match(config, /location @readiness_unavailable \{[^}]+return 503/);
  }
});

test('only the private Shop address may replace the shared namespace, with plan confirmation', () => {
  const legacy = () => ({ network_mode: 'service:api-lb', depends_on: { 'api-lb': { condition: 'service_healthy', restart: true, required: true } } });
  const next = () => ({ networks: { core: { ipv4_address: '172.30.65.12' } }, depends_on: { 'api-lb': { condition: 'service_healthy', required: true } } });
  const network = { ipam: { config: [{ subnet: '172.30.65.0/24' }] } };
  const left = legacy(), right = next();
  assert.equal(normalizeShopNetworkAdoption(left, right, network), true);
  assert.deepEqual(left, right);
  assert.equal(normalizeShopNetworkAdoption(legacy(), { ...next(), ports: ['3003:3003'] }, network), false);
  assert.equal(normalizeShopNetworkAdoption(legacy(), { ...next(), networks: { core: { ipv4_address: '172.30.65.13' } } }, network), false);
  const plan = { paths: {}, migrations: [], packages: [], environmentAdditions: [], shopNetworkAdoption: true };
  plan.digest = planDigest(plan);
  assert.throws(() => confirmedPlan(plan), /Shop network confirmation/);
  plan.paths.confirmation = plan.digest;
  confirmedPlan(plan);
});

test('new application environment requires the exact plan confirmation even without migrations', () => {
  const plan = { paths: { confirmation: '' }, migrations: [], packages: [], environmentAdditions: [{ service: 'api-1', keys: ['NEW_SETTING'] }], configurationHash: 'original' };
  plan.digest = planDigest(plan);
  assert.throws(() => confirmedPlan(plan), /Added environment confirmation/);
  plan.paths.confirmation = '0'.repeat(64);
  assert.throws(() => confirmedPlan(plan), /Added environment confirmation/);
  plan.paths.confirmation = plan.digest;
  confirmedPlan(plan);
  plan.configurationHash = 'changed';
  assert.throws(() => confirmedPlan(plan), /Plan digest mismatch/);
});

test('payment snapshots allow lease renewal but still detect financial, identity and business timestamp changes', () => {
  const original = { id: 'payment', orderId: 'order', amount: '12.50', currency: 'USD', status: 'SUCCEEDED',
    createdAt: '2026-10-11T00:00:00Z', closedAt: null, reviewResolvedAt: null,
    updatedAt: '2026-10-11T00:00:00Z', claimToken: null, claimedBy: null, leaseUntil: null, nextReconcileAt: 'before', attempts: 0 };
  const expected = businessRowsHash('payment', [original]);
  const running = { ...original, claimToken: 'new-token', claimedBy: 'new-worker', leaseUntil: 'later', nextReconcileAt: 'later', attempts: 1, updatedAt: 'later' };
  assert.equal(businessRowsHash('payment', [running]), expected);
  for (const key of ['id', 'orderId', 'amount', 'currency', 'status', 'createdAt', 'closedAt', 'reviewResolvedAt']) assert.notEqual(businessRowsHash('payment', [{ ...running, [key]: 'changed' }]), expected);
  assert.deepEqual(paymentRuntimeFields, ['claimToken', 'claimedBy', 'leaseUntil', 'nextReconcileAt', 'attempts', 'updatedAt']);
  assert.notEqual(businessRowsHash('paymentLedger', [original]), businessRowsHash('paymentLedger', [running]));
});

test('acceptance rejects every noncanonical test database before container creation', () => {
  guardBackupDatabase('postgresql://postgres:postgres@localhost:5432/jiffoo_core_test');
  for (const url of [undefined, 'postgresql://postgres:postgres@localhost:5432/jiffoo_core', 'postgresql://postgres:postgres@localhost:5498/jiffoo_core_test']) assert.throws(() => guardBackupDatabase(url));
});
test('maintenance proofs include unknown, paused, restarting and foreign project containers', () => {
  const container = (service, active = false) => ({ Config: { Labels: { 'com.docker.compose.project': 'test-project', 'com.docker.compose.service': service } }, State: { Running: active } });
  guardState([], 'test-project', 'restore');
  for (const service of ['postgres', 'redis', 'silo', 'api-1', 'worker-2', 'admin', 'shop', 'edge', 'unknown']) {
    assert.throws(() => guardState([container(service, true)], 'test-project', 'restore'), /stopped/);
    if (service !== 'postgres') assert.throws(() => guardState([container(service, true)], 'test-project', 'backup'), /maintenance/);
  }
  for (const flag of ['Paused', 'Restarting']) {
    const value = container('unknown'); value.State[flag] = true;
    assert.throws(() => guardState([value], 'test-project', 'restore'));
  }
  assert.throws(() => guardState([container('api-1')], 'other-project', 'restore'), /foreign/);
  assert.throws(() => guardState([], 'test-project', 'backup'), /complete/);
});
function fixture(action) {
  const directory = mkdtempSync(join(tmpdir(), 'backup-integrity-'));
  try {
    const digest = 'sha256:' + 'b'.repeat(64), commit = 'a'.repeat(40);
    for (const path of deploymentFiles) { const file = resolve(directory, 'release', path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'x'); }
    const release = { schemaVersion: 1, repository: 'thefreelight/Jiffoo', version: '1.0.154', sourceCommit: commit, mode: 'acceptance', platform: 'linux/amd64', verifierImage: digest, ci: null,
      images: Object.fromEntries(roles.map(role => [role, { reference: digest, digest, platformDigest: digest }])), deployment: deploymentFiles.map(path => ({ path, size: 1, sha256: sha256(Buffer.from('x')) })) };
    writeFileSync(join(directory, 'release/release.json'), JSON.stringify(release));
    for (const path of ['database.sql', 'silo.tar', 'config.json', '.env', 'tls/cert.pem', 'tls/key.pem']) {
      const file = join(directory, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, path === 'silo.tar' ? Buffer.alloc(1024) : 'fixture');
    }
    const result = sealBackup(directory, 'test-project', { 'postgres-data': 'old-postgres', 'silo-data': 'old-silo', 'redis-data': 'old-redis' }, 'acceptance');
    action(directory, result.hash);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
test('confirmation anchors required inventory, release identity and all streamed file checksums', () => fixture((directory, hash) => {
  assert.equal(fileHash(join(directory, 'backup.json')), hash);
  verifyBackup(directory, hash, 'acceptance');
  assert.throws(() => verifyBackup(directory, '0'.repeat(64), 'acceptance'), /Confirmation/);
  assert.throws(() => verifyBackup(directory, hash, 'ghcr'), /manifest/);
  writeFileSync(join(directory, '.env'), 'changed-secret-value');
  assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /checksum/);
}));

test('update verifies a different source inventory without weakening default backup checks', () => fixture(directory => {
  const path = 'deploy/release/source-only.json', bytes = Buffer.from('source version');
  writeFileSync(join(directory, 'release', path), bytes);
  const releasePath = join(directory, 'release/release.json');
  const release = JSON.parse(readFileSync(releasePath));
  release.deployment.push({ path, size: bytes.length, sha256: sha256(bytes) });
  writeFileSync(releasePath, JSON.stringify(release));
  const backupPath = join(directory, 'backup.json'), backup = JSON.parse(readFileSync(backupPath));
  for (const member of backup.files) if (member.path === 'release/release.json') { member.size = readFileSync(releasePath).length; member.sha256 = fileHash(releasePath); }
  backup.files.push({ path: 'release/' + path, size: bytes.length, sha256: sha256(bytes) });
  writeFileSync(backupPath, JSON.stringify(backup));
  const hash = fileHash(backupPath); writeFileSync(join(directory, 'backup.sha256'), hash);
  assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /inventory/);
  const policy = [...deploymentFiles, path];
  verifyBackup(directory, hash, 'acceptance', policy);
  writeFileSync(join(directory, 'release', path), 'tampered');
  assert.throws(() => verifyBackup(directory, hash, 'acceptance', policy), /checksum/);
}));
test('missing data, missing TLS, altered manifest and a rehashed incomplete inventory cannot restore', () => {
  for (const path of ['database.sql', 'silo.tar', 'tls/key.pem', 'release/release.json']) fixture((directory, hash) => {
    rmSync(join(directory, path)); assert.throws(() => verifyBackup(directory, hash, 'acceptance'));
  });
  fixture((directory, hash) => {
    writeFileSync(join(directory, 'backup.json'), '{}'); assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /checksum/);
  });
  fixture(directory => {
    const manifest = JSON.parse(readFileSync(join(directory, 'backup.json'))); manifest.files.pop();
    writeFileSync(join(directory, 'backup.json'), JSON.stringify(manifest)); const hash = fileHash(join(directory, 'backup.json'));
    writeFileSync(join(directory, 'backup.sha256'), hash); assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /inventory/);
  });
});
test('unsafe paths and insufficient disk space fail before restoration', () => fixture(directory => {
  const manifest = JSON.parse(readFileSync(join(directory, 'backup.json'))); manifest.files[0].path = '../outside';
  writeFileSync(join(directory, 'backup.json'), JSON.stringify(manifest)); const hash = fileHash(join(directory, 'backup.json'));
  writeFileSync(join(directory, 'backup.sha256'), hash); assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /inventory/);
  assert.throws(() => space(directory, Number.MAX_SAFE_INTEGER), /space/);
}));
test('unlisted files cannot introduce a restore configuration or overwrite symlink target', () => fixture((directory, hash) => {
  writeFileSync(join(directory, 'compose.restore.json'), '{}');
  assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /Unexpected backup file/);
}));
test('symlink replacement cannot redirect checksum reads outside the backup', { skip: process.platform === 'win32' }, () => fixture((directory, hash) => {
  rmSync(join(directory, 'database.sql')); symlinkSync('/etc/passwd', join(directory, 'database.sql'));
  assert.throws(() => verifyBackup(directory, hash, 'acceptance'), /symlinks/);
}));
