import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { assertAdoptedInitializers, readAdoption } from './adoption.mjs';
import { readRetirementIntent, retiredInitializers, validateRetiredDeployment } from './retirement.mjs';
import { sha256 } from './identity.mjs';

const json = name => JSON.parse(readFileSync('/work/' + name, 'utf8'));
const validated = new WeakSet();

export const isValidatedAdoptionContext = context => validated.has(context);

// Read the update journal's independently anchored intent and completion; a
// partially mounted state must never fall through to historical v1 adoption.
export function readRetirementState(path, project, receiptBytes, receiptSha256) {
  const leaf = name => {
    const file = `${path}/${name}`, info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid retirement state member');
    return readFileSync(file);
  };
  const journal = JSON.parse(leaf('journal.json'));
  if (journal.project !== project || journal.retirementVersion !== 2) throw new Error('Unsupported retirement journal');
  const intentSha256 = journal.retirementIntentHash;
  const record = readRetirementIntent(leaf('initializer-retirement-intent.json'), intentSha256, receiptBytes, receiptSha256, project);
  if (record.planSha256 !== journal.planHash || record.backupSha256 !== journal.backupHash) throw new Error('Retirement proof differs from the confirmed journal');
  const completionBytes = leaf('initializer-retirement-complete.json'), completionSha256 = journal.retirementCompletionHash;
  if (sha256(completionBytes) !== completionSha256) throw new Error('Retirement completion checksum mismatch');
  const value = JSON.parse(completionBytes);
  if (value.version !== 2 || value.kind !== 'initializer-retirement-complete' || value.project !== project ||
      value.intentSha256 !== intentSha256 || Object.keys(value).sort().join() !== 'intentSha256,kind,project,version')
    throw new Error('Invalid retirement completion record');
  return { record, intentSha256, completionBytes, completionSha256 };
}

export function adoptionContext(project, config, containers, images, selection = 'current') {
  const retirement = existsSync('/retirement');
  if (!retirement && !existsSync('/work/adoption.json') && !existsSync('/work/adoption.sha256')) return null;
  if (!['current', 'target'].includes(selection)) throw new Error('Invalid adoption executable selection');
  const digest = readFileSync('/work/adoption.sha256', 'utf8').trim();
  const receiptBytes = readFileSync('/work/adoption.json');
  const receipt = readAdoption(receiptBytes, digest, project);
  const inventory = json('adoption-context.json');
  const refreshed = json('adoption-resources.json');
  const bindHashes = json('adoption-bind-hashes.json');
  const siloDigest = inventory.contractHashes[selection]['silo-init'];
  if (bindHashes[receipt.initializers['silo-init'].bindSource] !== siloDigest ||
    bindHashes[`/${selection}/deploy/compose/silo-init.sh`] !== siloDigest) {
    throw new Error('Silo initializer bind bytes changed after historical compatibility verification');
  }
  const proof = { receipt, project, config, containers, images,
    volumes: json('adoption-volumes.json'), networks: json('adoption-networks.json'), databaseIdentity: refreshed.databaseIdentity,
    archivedSources: inventory.archivedSources, historicalImages: inventory.historicalImages,
    contractHashes: inventory.contractHashes[selection],
  };
  let historical, retired;
  if (retirement) {
    const state = readRetirementState('/retirement', project, receiptBytes, digest);
    validateRetiredDeployment({ proof, ...state, receiptBytes, receiptSha256: digest });
    historical = ['silo-init'];
    retired = Object.freeze({ services: retiredInitializers, intentSha256: state.intentSha256, completionSha256: state.completionSha256 });
  } else historical = [...assertAdoptedInitializers(proof)];
  const context = Object.freeze({ digest, historical: Object.freeze(historical), bindHashes: Object.freeze(bindHashes), ...(retired && { retired }) });
  validated.add(context);
  return context;
}
