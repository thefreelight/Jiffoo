import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { serviceRoles } from '/app/deploy/release/backup.mjs';

const manifest = JSON.parse(readFileSync('/private-release.json'));
const config = JSON.parse(readFileSync(0, 'utf8'));
const project = process.argv[2];
assert.equal(config.name, project, 'Compose project differs from the selected project');
assert.deepEqual(Object.keys(config.services).sort(), Object.keys(serviceRoles).sort());
for (const [name, role] of Object.entries(serviceRoles)) {
  const service = config.services[name];
  assert.equal(service.image, manifest.images[role].reference, `Unexpected image: ${name}`);
  assert.equal(service.pull_policy, 'never', `Unexpected pull policy: ${name}`);
  assert.ok(!service.build, `Private deployments do not build at startup: ${name}`);
  for (const value of Object.values(service.environment ?? {})) {
    assert.ok(typeof value !== 'string' || !/<(?:operator-|unique-|https-|absolute-|host-|source-)[^>]*>/.test(value), `Unreplaced template value: ${name}`);
  }
}
for (const name of ['api-1', 'api-2', 'worker-1', 'worker-2']) {
  const env = config.services[name].environment;
  assert.equal(env.EXTENSION_TEST_SIGNING_MODE, 'false', 'Test signing must be off');
  assert.ok(!env.EXTENSION_MARKETPLACE_URL && !env.JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY, 'Marketplace and test root must be unset');
}
const edge = config.services.edge;
assert.equal(edge.ports.length, 1);
assert.equal(edge.ports[0].host_ip, '127.0.0.1');
assert.equal(edge.ports[0].target, 8443);
for (const field of ['STOREFRONT_URL', 'ADMIN_URL']) {
  const address = new URL(edge.environment[field]);
  assert.equal(address.protocol, 'https:');
  assert.equal(address.origin, edge.environment[field], `Expected a complete HTTPS origin: ${field}`);
}
assert.notEqual(new URL(edge.environment.STOREFRONT_URL).hostname, new URL(edge.environment.ADMIN_URL).hostname);
console.log('Private Compose configuration verified: 14 services, seven local images, no pulls or builds.');
