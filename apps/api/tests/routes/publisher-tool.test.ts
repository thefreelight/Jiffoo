import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import archiver from 'archiver';
import { readPluginZipEntries } from 'shared/plugin-signing';
import { otherPublisher, testPublisher, testRoot, untrustedRoot } from '../fixtures/plugin-signing-keys';

const cli = createRequire(path.resolve('../../packages/core-plugin-sdk/package.json')).resolve('@jiffoo-core/plugin-sdk/cli');
const issuer = path.resolve('../../tools/owner/issue-publisher-cert.mjs');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (key: string) => digest(Buffer.from(key, 'base64url'));

function checkPublic(text: string) {
  expect(text.includes('PRIVATE KEY')).toBe(false);
  for (const pair of [testRoot, testPublisher, otherPublisher, untrustedRoot]) {
    expect(text.includes(pair.privateKey.split('\n')[1])).toBe(false);
  }
}

describe('Offline publisher tooling', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(tmpdir(), 'publisher-tool-'));
    await fs.writeFile(path.join(cwd, 'root.pem'), testRoot.privateKey);
  });
  afterEach(async () => { await fs.rm(cwd, { recursive: true, force: true }); });

  function run(command: string, args: string[], env = process.env) {
    const result = spawnSync(process.execPath, [command, ...args], { cwd, encoding: 'utf8', env });
    checkPublic(result.stdout + result.stderr);
    return result;
  }
  function issue(output = 'cert.json', env = process.env) {
    return run(issuer, [
      '--publisher-id', 'tool-test', '--name', 'Tool Test', '--public-key', testPublisher.publicKey,
      '--root-private-key', 'root.pem', '--output', output,
    ], env);
  }

  it('records an exclusive, versioned receipt over the exact public certificate and DER keys', async () => {
    expect(issue().status).toBe(0);
    const certificate = await fs.readFile(path.join(cwd, 'cert.json'));
    const hash = digest(certificate);
    const receipt = path.join(cwd, `${hash}.receipt.json`);
    const text = await fs.readFile(receipt, 'utf8');
    checkPublic(text + certificate.toString());
    const record = JSON.parse(text);
    expect(record).toEqual({
      schemaVersion: 1, publisherId: 'tool-test', issuedAt: new Date(record.issuedAt).toISOString(),
      publisherCertificateFingerprint: hash,
      publisherPublicKeyFingerprint: fingerprint(testPublisher.publicKey),
      signingRoot: 'test', signingRootFingerprint: fingerprint(testRoot.publicKey),
    });
    expect(issue('copy.json').status).toBe(1);
    expect(await fs.readFile(receipt, 'utf8')).toBe(text);
    expect(await fs.readdir(cwd)).toHaveLength(3);
  });

  it('recognizes the guarded official substitute only in the isolated test process', async () => {
    const env = {
      ...process.env,
      JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE: 'true',
      JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY: untrustedRoot.publicKey,
    };
    await fs.writeFile(path.join(cwd, 'root.pem'), untrustedRoot.privateKey);
    expect(issue('cert.json', { ...env, NODE_ENV: 'production' }).status).toBe(1);
    expect(issue('cert.json', env).status).toBe(0);
    const hash = digest(await fs.readFile(path.join(cwd, 'cert.json')));
    const text = await fs.readFile(path.join(cwd, `${hash}.receipt.json`), 'utf8');
    checkPublic(text);
    expect(JSON.parse(text)).toMatchObject({
      signingRoot: 'official', signingRootFingerprint: fingerprint(untrustedRoot.publicKey),
    });
  });

  it('leaves no public output on unapproved root or test-root issuance outside tests', async () => {
    expect(issue('test.json', { ...process.env, NODE_ENV: 'production' }).status).toBe(1);
    await fs.writeFile(path.join(cwd, 'root.pem'), untrustedRoot.privateKey);
    expect(issue().status).toBe(1);
    expect(await fs.readdir(cwd)).toEqual(['root.pem']);
  });

  it('preserves occupied outputs and rolls back a new receipt when certificate publication fails', async () => {
    const target = path.join(cwd, 'cert.json');
    await fs.writeFile(target, 'keep');
    expect(issue().status).toBe(1);
    expect(await fs.readFile(target, 'utf8')).toBe('keep');
    expect(await fs.readdir(cwd)).toHaveLength(2);
    expect(issue('missing/cert.json').status).toBe(1);
    expect(issue('new.json').status).toBe(0);
  });

  it('verifies signed bytes before publication and rejects unsigned, modified or mismatched inputs', async () => {
    const input = path.join(cwd, 'plugin');
    await fs.mkdir(path.join(input, 'dist'), { recursive: true });
    await fs.writeFile(path.join(input, 'manifest.json'), JSON.stringify({
      schemaVersion: 1, slug: 'tool-test', name: 'Tool Test', version: '0.0.1',
      description: 'Signing test', author: 'Test', category: 'integration',
      runtimeType: 'internal-fastify', hostProtocol: 'internal-fastify-v1',
      entryModule: 'dist/index.js', permissions: [], contracts: [],
    }));
    await fs.writeFile(path.join(input, 'dist/index.js'), 'module.exports = { register() {} };');
    expect(issue().status).toBe(0);
    expect(run(cli, ['pack', '--input', 'plugin', '--output', 'unsigned.zip']).status).toBe(0);
    expect(run(cli, ['verify', '--input', 'unsigned.zip']).stderr).toContain('UNSIGNED_PACKAGE');
    const sign = () => run(cli, ['sign', '--input', 'unsigned.zip', '--certificate', 'cert.json',
      '--key', 'publisher.pem', '--output', 'signed.zip']);
    const key = path.join(cwd, 'publisher.pem');
    const target = path.join(cwd, 'signed.zip');
    await fs.writeFile(key, otherPublisher.privateKey);
    expect(sign().stderr).toContain('KEY_CERTIFICATE_MISMATCH');
    await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.writeFile(key, testPublisher.privateKey);
    const signed = sign();
    expect(signed.status).toBe(0);
    const bytes = await fs.readFile(target);
    const expected = {
      sha256: digest(bytes), publisherId: 'tool-test', publisherName: 'Tool Test',
      publisherCertificateFingerprint: digest(await fs.readFile(path.join(cwd, 'cert.json'))),
      signingRoot: 'test', signingRootFingerprint: fingerprint(testRoot.publicKey),
    };
    expect(JSON.parse(signed.stdout)).toEqual(expected);
    const verify = (hash: string) => run(cli, ['verify', '--input', 'signed.zip', '--sha256', hash]);
    expect(JSON.parse(verify(expected.sha256).stdout)).toEqual(expected);
    expect(verify('0'.repeat(64)).stderr).toContain('ZIP_SHA256_MISMATCH');

    const archive = archiver('zip');
    const stream = createWriteStream(path.join(cwd, 'changed.zip'));
    const complete = finished(stream);
    archive.pipe(stream);
    for (const { path: name, content } of readPluginZipEntries(bytes)) {
      archive.append(name === 'dist/index.js' ? 'changed' : content, { name });
    }
    await archive.finalize();
    await complete;
    expect(run(cli, ['verify', '--input', 'changed.zip']).stderr).toContain('PACKAGE_CONTENT_MISMATCH');
    await fs.writeFile(target, 'keep');
    expect(sign().status).toBe(1);
    expect(await fs.readFile(target, 'utf8')).toBe('keep');
    expect((await fs.readdir(cwd)).some((file) => file.startsWith('.sign-'))).toBe(false);
  }, 30_000);
});
