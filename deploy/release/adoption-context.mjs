import { existsSync, readFileSync } from 'node:fs';
import { assertAdoptedInitializers, readAdoption } from './adoption.mjs';

const json = name => JSON.parse(readFileSync('/work/' + name, 'utf8'));
const validated = new WeakSet();

export const isValidatedAdoptionContext = context => validated.has(context);

export function adoptionContext(project, config, containers, images, selection = 'current') {
  if (!existsSync('/work/adoption.json') && !existsSync('/work/adoption.sha256')) return null;
  if (!['current', 'target'].includes(selection)) throw new Error('Invalid adoption executable selection');
  const digest = readFileSync('/work/adoption.sha256', 'utf8').trim();
  const receipt = readAdoption(readFileSync('/work/adoption.json'), digest, project);
  const inventory = json('adoption-context.json');
  const refreshed = json('adoption-resources.json');
  const bindHashes = json('adoption-bind-hashes.json');
  const siloDigest = inventory.contractHashes[selection]['silo-init'];
  if (bindHashes[receipt.initializers['silo-init'].bindSource] !== siloDigest ||
    bindHashes[`/${selection}/deploy/compose/silo-init.sh`] !== siloDigest) {
    throw new Error('Silo initializer bind bytes changed after historical compatibility verification');
  }
  const historical = assertAdoptedInitializers({ receipt, project, config, containers, images,
    volumes: json('adoption-volumes.json'), networks: json('adoption-networks.json'), databaseIdentity: refreshed.databaseIdentity,
    archivedSources: inventory.archivedSources, historicalImages: inventory.historicalImages,
    contractHashes: inventory.contractHashes[selection],
  });
  const context = Object.freeze({ digest, historical: Object.freeze([...historical]), bindHashes: Object.freeze(bindHashes) });
  validated.add(context);
  return context;
}
