import { assertAdoptedInitializers, assertRetainedSiloInitializer, readAdoption } from './adoption.mjs';
import { verifyBackup } from './backup.mjs';
import { sha256 } from './identity.mjs';
import { closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const retiredInitializers = Object.freeze(['db-init', 'silo-volume-init']);
const digest = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{40}$/;
const own = (object, key) => Object.hasOwn(object, key);
const label = (row, name) => row.Config?.Labels?.['com.docker.compose.' + name];
const need = (condition, message) => { if (!condition) throw new Error(message); };
const reviewed = new WeakSet();
const seal = value => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) seal(child);
    Object.freeze(value);
  }
  return value;
};
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);

function anchors(receipt) {
  return {
    databaseIdentity: receipt.databaseIdentity, networkId: receipt.networkId,
    volumes: receipt.volumes,
    initializers: Object.fromEntries(retiredInitializers.map(service => [service, receipt.initializers[service]])),
  };
}

export function retirementIntent({ receiptBytes, receiptSha256, proof, planSha256, confirmedSha256,
  sourceCommit, targetCommit, backupDirectory, backupSha256, sourceInventory }) {
  need(digest.test(planSha256) && planSha256 === confirmedSha256, 'Retirement requires exact plan confirmation');
  need(revision.test(sourceCommit) && revision.test(targetCommit), 'Invalid retirement release identity');
  const receipt = readAdoption(receiptBytes, receiptSha256, proof.project);
  assertAdoptedInitializers({ ...proof, receipt });
  const backup = verifyBackup(backupDirectory, backupSha256, 'acceptance', sourceInventory);
  need(backup.project === proof.project && backup.sourceCommit === sourceCommit &&
    backup.adoptionSha256 === receiptSha256, 'Retirement backup differs from the verified source and receipt');
  return Buffer.from(canonical({
    version: 2, kind: 'initializer-retirement', project: proof.project, receiptSha256,
    planSha256, sourceCommit, targetCommit, backupSha256, ...anchors(receipt),
  }) + '\n');
}

export function readRetirementIntent(bytes, expectedSha256, receiptBytes, reviewedReceiptSha256, project) {
  need(digest.test(expectedSha256) && sha256(bytes) === expectedSha256, 'Retirement intent digest differs from recorded state');
  const record = JSON.parse(bytes);
  const receipt = readAdoption(receiptBytes, reviewedReceiptSha256, project);
  need(record.version === 2 && record.kind === 'initializer-retirement' && record.project === project &&
    record.receiptSha256 === reviewedReceiptSha256 && digest.test(record.planSha256) && digest.test(record.backupSha256) &&
    revision.test(record.sourceCommit) && revision.test(record.targetCommit), 'Incompatible retirement intent');
  const { sourceCommit, targetCommit, planSha256, backupSha256 } = record;
  need(canonical(record) === canonical({ version: 2, kind: 'initializer-retirement', project, receiptSha256: reviewedReceiptSha256,
    planSha256, sourceCommit, targetCommit, backupSha256, ...anchors(receipt) }), 'Retirement evidence conflicts with original receipt');
  reviewed.add(record);
  return seal(record);
}

export function remainingRetirementContainers(record, containers) {
  need(reviewed.has(record), 'Unverified retirement intent');
  const remaining = [];
  for (const service of retiredInitializers) {
    const item = record.initializers[service];
    const rows = containers.filter(row => row.Id === item.containerId || label(row, 'service') === service);
    need(rows.length <= 1, 'Conflicting retirement container inventory: ' + service);
    if (!rows.length) continue;
    const [row] = rows;
    const state = row.State;
    need(row.Id === item.containerId && row.Image === item.imageId && label(row, 'project') === record.project &&
      label(row, 'service') === service && label(row, 'oneoff') === 'False' && row.RestartCount === 0 &&
      state?.Status === 'exited' && state.Running === false && state.Paused === false && state.Restarting === false &&
      state.OOMKilled === false && state.Dead === false && state.ExitCode === 0 && !state.Error &&
      state.StartedAt === item.startedAt && state.FinishedAt === item.finishedAt,
    'Retirement container no longer matches verified completion: ' + service);
    remaining.push(row.Id);
  }
  return remaining;
}

export function retirementCompletion(record, intentSha256, { containers, databaseIdentity, networkId, volumes }) {
  need(digest.test(intentSha256) && sha256(Buffer.from(canonical(record) + '\n')) === intentSha256, 'Unverified retirement intent');
  need(databaseIdentity === record.databaseIdentity && networkId === record.networkId &&
    canonical(volumes) === canonical(record.volumes), 'Persistent resource identity changed during retirement');
  need(remainingRetirementContainers(record, containers).length === 0, 'Retirement is incomplete');
  return Buffer.from(canonical({ version: 2, kind: 'initializer-retirement-complete', project: record.project, intentSha256 }) + '\n');
}

export function validateRetiredDeployment({ proof, record, intentSha256, completionBytes, completionSha256,
  receiptBytes, receiptSha256 }) {
  need(reviewed.has(record) && digest.test(completionSha256) && sha256(completionBytes) === completionSha256,
    'Missing or unverified retirement completion');
  const receipt = readAdoption(receiptBytes, receiptSha256, proof.project);
  need(record.receiptSha256 === receiptSha256 && record.project === proof.project, 'Retirement receipt conflicts with the installed project');
  for (const service of retiredInitializers) {
    need(!own(proof.config.services, service) && !Object.values(proof.config.services).some(row => own(row.depends_on ?? {}, service)),
      'Retired initializer remains executable: ' + service);
  }
  // Resource and Silo validation use the same checks as v1; no receipt is
  // synthesized for either removed container.
  assertRetainedSiloInitializer({ ...proof, receipt });
  const confirmed = retirementCompletion(record, intentSha256, {
    containers: proof.containers, databaseIdentity: proof.databaseIdentity,
    networkId: receipt.networkId, volumes: receipt.volumes,
  });
  need(confirmed.equals(completionBytes), 'Retirement completion differs from the verified intent');
}

export function persistRetirementEvidence(directory, kind, bytes) {
  const names = { intent: 'initializer-retirement-intent.json', complete: 'initializer-retirement-complete.json' };
  need(own(names, kind), 'Invalid retirement evidence kind');
  const state = lstatSync(directory);
  need(state.isDirectory() && !state.isSymbolicLink() && (state.mode & 0o077) === 0,
    'Retirement evidence requires a private deployment state directory');
  const target = join(directory, names[kind]);
  const scratch = mkdtempSync(join(directory, '.retirement-'));
  try {
    const source = join(scratch, 'evidence');
    const fd = openSync(source, 'wx', 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    try { linkSync(source, target); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const current = lstatSync(target);
      need(current.isFile() && !current.isSymbolicLink() && (current.mode & 0o077) === 0
        && readFileSync(target).equals(bytes), 'Conflicting retirement evidence');
    }
    const stateFd = openSync(directory, 'r');
    try { fsyncSync(stateFd); } finally { closeSync(stateFd); }
    return sha256(bytes);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function retiredCompose(config) {
  const result = structuredClone(config);
  for (const service of retiredInitializers) {
    need(own(result.services, service), 'Missing initializer definition: ' + service);
    delete result.services[service];
  }
  for (const [name, definition] of Object.entries(result.services)) {
    for (const service of retiredInitializers) {
      if (!own(definition.depends_on ?? {}, service)) continue;
      need((service === 'db-init' ? /^(api|worker)-[12]$/.test(name) : name === 'silo') &&
        definition.depends_on[service].condition === 'service_completed_successfully',
      'Unexpected retired initializer dependency: ' + name);
      delete definition.depends_on[service];
      if (!Object.keys(definition.depends_on).length) delete definition.depends_on;
    }
  }
  return result;
}
