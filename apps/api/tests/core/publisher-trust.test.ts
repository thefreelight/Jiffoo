import { createHash, generateKeyPairSync } from 'node:crypto';
import { PassThrough } from 'node:stream';
import archiver from 'archiver';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CERT_PATH, SIGNATURE_PATH, OFFICIAL_ROOT_PUBLIC_KEY, assertTestRootEnvironment,
  createPluginTrustForTests, isInstalledSigningRootAllowed, issuePublisherCertificate,
  signPackage, trustedRootKeys, verifyPluginZip, verifyPublisherCertificateWithRoot,
} from 'shared/plugin-signing';

const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');
function fixture() {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ format: 'der', type: 'spki' });
  return {
    key: der.toString('base64url'), fingerprint: sha(der),
    pem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}
const old = fixture(), next = fixture(), publisher = fixture();
const legacy = { key: old.key, status: 'active' } as const;
const active = { key: next.key, status: 'active' } as const;
const dual = { version: 1, legacyKey: old.key, roots: [active, legacy] };
type Release = Parameters<typeof createPluginTrustForTests>[0];
const issue = (pem: string) => ['fixture-owner', 'Fixture', publisher.key, pem] as const;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

async function archive(cert: Buffer, tamper = false, signer = publisher.pem) {
  const entries = [
    { path: CERT_PATH, content: cert },
    { path: 'manifest.json', content: encode({ schemaVersion: 1, version: '0.0.1' }) },
  ];
  const files = entries.map(entry => ({ path: entry.path, sha256: sha(entry.content) }));
  entries.push({ path: SIGNATURE_PATH, content: encode(signPackage(files, signer)) });
  if (tamper) entries[1].content = Buffer.from('{}');
  return zipEntries(entries);
}

async function zipEntries(entries: Array<{ path: string; content: Buffer }>) {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    output.on('data', chunk => chunks.push(chunk));
    output.on('end', () => resolve(Buffer.concat(chunks)));
    output.on('error', reject);
  });
  const zip = archiver('zip');
  zip.on('error', error => output.destroy(error));
  zip.pipe(output);
  for (const entry of entries) zip.append(entry.content, { name: entry.path });
  await zip.finalize();
  return result;
}

afterEach(() => vi.unstubAllEnvs());

describe('release-pinned publisher trust', () => {
  it('pins both active official roots and excludes them from all test root substitutions', () => {
    vi.stubEnv('EXTENSION_TEST_SIGNING_MODE', 'false');
    vi.stubEnv('JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY', undefined);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE', undefined);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', undefined);
    const roots = trustedRootKeys();
    const fingerprints = roots.map(({ key }) => sha(Buffer.from(key, 'base64url')));
    expect(fingerprints).toEqual([
      '0b6205db49d17532cbe0b111e9f3887ffd54399effc8f0a36087188c76772a63',
      '8d869758ee9f1f452fb9550151da08e763fed76cd4b828701661b3dc346294de',
    ]);
    expect(roots[0].key).toBe(OFFICIAL_ROOT_PUBLIC_KEY);
    expect(isInstalledSigningRootAllowed('official', null, null)).toBe(true);
    for (const [index, { key, kind }] of roots.entries()) {
      expect(kind).toBe('official');
      expect(isInstalledSigningRootAllowed('official', fingerprints[index], null)).toBe(true);
      expect(isInstalledSigningRootAllowed('test', fingerprints[index], null)).toBe(false);
      expect(() => createPluginTrustForTests({ ...dual, roots: [legacy, { ...active, key }] })).toThrow('distinct');
      expect(() => assertTestRootEnvironment(true, key)).toThrow('distinct test root');
    }
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE', 'true');
    for (const { key } of roots) {
      vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', key);
      expect(() => trustedRootKeys()).toThrow('distinct substitute');
    }
  });

  it('skips root resolution only for unsigned ZIPs when a test key is inherited with signing disabled', async () => {
    const cert = encode(createPluginTrustForTests(dual).issuePublisherCertificate(...issue(old.pem)));
    const unsigned = await zipEntries([{ path: 'manifest.json', content: encode({ schemaVersion: 1 }) }]);
    const signed = await archive(cert);
    vi.stubEnv('EXTENSION_TEST_SIGNING_MODE', 'false');
    vi.stubEnv('JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY', old.key);
    const error = 'requires EXTENSION_TEST_SIGNING_MODE=true';
    expect(() => assertTestRootEnvironment()).toThrow(error);
    await expect(verifyPluginZip(unsigned)).resolves.toBeNull();
    await expect(verifyPluginZip(signed)).rejects.toThrow(error);
  });

  it('recognizes both active roots by DER digest without changing process trust', async () => {
    const scope = createPluginTrustForTests(dual);
    expect(() => scope.issuePublisherCertificate(...issue(publisher.pem))).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    for (const root of [old, next]) {
      const cert = encode(scope.issuePublisherCertificate(...issue(root.pem)));
      const expected = { signingRoot: 'official', signingRootFingerprint: root.fingerprint };
      expect(scope.verifyPublisherCertificateWithRoot(cert)).toMatchObject(expected);
      const bytes = await archive(cert);
      await expect(scope.verifyPluginZip(bytes)).resolves.toMatchObject({
        ...expected, publisherCertificateFingerprint: sha(cert),
      });
      expect(scope.isInstalledSigningRootAllowed('official', root.fingerprint, sha(bytes))).toBe(true);
      expect(scope.isInstalledSigningRootAllowed('test', root.fingerprint, sha(bytes))).toBe(false);
      await expect(verifyPluginZip(bytes)).rejects.toMatchObject({ code: 'UNTRUSTED_PUBLISHER_CERTIFICATE' });
    }
    expect(scope.isInstalledSigningRootAllowed('official', null, null)).toBe(true);
    expect(scope.isInstalledSigningRootAllowed('official', '', null)).toBe(false);
    expect(scope.isInstalledSigningRootAllowed('official', publisher.fingerprint, null)).toBe(false);
  });

  it('restricts a retiring root to exact ZIP bytes and still verifies the publisher signature', async () => {
    const scope = createPluginTrustForTests(dual);
    const cert = encode(scope.issuePublisherCertificate(...issue(old.pem)));
    const bytes = await archive(cert);
    const tampered = await archive(cert, true);
    const wrongSignature = await archive(cert, false, next.pem);
    // Add a legal ZIP comment without touching any signed entry.
    const repacked = Buffer.concat([bytes, Buffer.from('x')]);
    repacked.writeUInt16LE(1, bytes.length - 2);
    await expect(scope.verifyPluginZip(repacked)).resolves.toMatchObject({ signingRootFingerprint: old.fingerprint });
    const zipHashes = [sha(bytes), sha(tampered), sha(wrongSignature)];
    const rotating = createPluginTrustForTests({
      ...dual, version: 2, roots: [active, { key: old.key, status: 'retiring', zipHashes }],
    });
    zipHashes.push(sha(repacked));
    expect(() => rotating.issuePublisherCertificate(...issue(old.pem))).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    expect(() => rotating.verifyPublisherCertificateWithRoot(cert)).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    await expect(rotating.verifyPluginZip(bytes)).resolves.toMatchObject({ signingRootFingerprint: old.fingerprint });
    await expect(rotating.verifyPluginZip(repacked)).rejects.toMatchObject({ code: 'UNTRUSTED_PUBLISHER_CERTIFICATE' });
    await expect(rotating.verifyPluginZip(tampered)).rejects.toMatchObject({ code: 'PACKAGE_CONTENT_MISMATCH' });
    await expect(rotating.verifyPluginZip(wrongSignature)).rejects.toMatchObject({ code: 'INVALID_PACKAGE_SIGNATURE' });
    for (const fingerprint of [old.fingerprint, null, undefined]) {
      expect(rotating.isInstalledSigningRootAllowed('official', fingerprint, sha(bytes))).toBe(true);
      expect(rotating.isInstalledSigningRootAllowed('official', fingerprint, sha(repacked))).toBe(false);
      expect(rotating.isInstalledSigningRootAllowed('official', fingerprint, null)).toBe(false);
    }
    expect(rotating.isInstalledSigningRootAllowed('official', next.fingerprint, sha(repacked))).toBe(true);
  });

  it('revokes the original root including legacy rows even with a prior matching hash', async () => {
    const cert = encode(createPluginTrustForTests(dual).issuePublisherCertificate(...issue(old.pem)));
    const bytes = await archive(cert);
    const revoked = createPluginTrustForTests({
      ...dual, version: 3, roots: [active, { key: old.key, status: 'revoked' }],
    });
    expect(() => revoked.issuePublisherCertificate(...issue(old.pem))).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    expect(() => revoked.verifyPublisherCertificateWithRoot(cert)).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    await expect(revoked.verifyPluginZip(bytes)).rejects.toMatchObject({ code: 'UNTRUSTED_PUBLISHER_CERTIFICATE' });
    for (const fingerprint of [old.fingerprint, null, undefined]) {
      expect(revoked.isInstalledSigningRootAllowed('official', fingerprint, sha(bytes))).toBe(false);
    }
    expect(revoked.isInstalledSigningRootAllowed('official', next.fingerprint, sha(bytes))).toBe(true);
  });

  it('rejects malformed policies, key aliases, ambiguous pins and release key reuse', () => {
    const retiring = { key: old.key, status: 'retiring', zipHashes: [old.fingerprint] };
    const invalid = [
      { ...dual, version: 0 }, { ...dual, legacyKey: publisher.key },
      ...[
        [], [legacy, legacy], [active, { ...legacy, key: old.key + '=' }],
        [legacy, { ...active, key: next.key + '=' }], [legacy, { ...active, key: 'bad' }],
        [legacy, { ...active, key: OFFICIAL_ROOT_PUBLIC_KEY }],
        [legacy, retiring], [retiring], [active, { ...legacy, status: 'unknown' }],
        [active, { ...legacy, zipHashes: [] }], [active, { ...retiring, zipHashes: [] }],
        [active, { ...retiring, zipHashes: ['A'.repeat(64)] }],
        [active, { ...retiring, zipHashes: [old.fingerprint, old.fingerprint] }],
        [active, retiring, { ...retiring, key: publisher.key }],
      ].map(roots => ({ ...dual, roots })),
    ];
    for (const release of invalid) expect(() => createPluginTrustForTests(release as Release)).toThrow();
  });

  it('isolates test signing and binds the original official root independently of the test root', () => {
    vi.stubEnv('EXTENSION_TEST_SIGNING_MODE', 'true');
    vi.stubEnv('JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY', old.key);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE', 'true');
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', next.key);
    expect(() => createPluginTrustForTests(dual)).toThrow();
    const cert = encode(issuePublisherCertificate(...issue(old.pem)));
    expect(verifyPublisherCertificateWithRoot(cert)).toMatchObject({
      signingRoot: 'test', signingRootFingerprint: old.fingerprint,
    });
    expect(isInstalledSigningRootAllowed('test', old.fingerprint, null)).toBe(true);
    expect(isInstalledSigningRootAllowed('official', old.fingerprint, null)).toBe(false);
    expect(isInstalledSigningRootAllowed('official', next.fingerprint, null)).toBe(true);
    expect(isInstalledSigningRootAllowed('official', null, null)).toBe(true);
    expect(isInstalledSigningRootAllowed('test', next.fingerprint, null)).toBe(false);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', old.key);
    expect(() => assertTestRootEnvironment()).toThrow('distinct substitute');
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', OFFICIAL_ROOT_PUBLIC_KEY);
    expect(() => assertTestRootEnvironment()).toThrow('distinct substitute');
  });

  it.each(['production', 'development'])('keeps synthetic policy out of %s', environment => {
    const scope = createPluginTrustForTests(dual);
    vi.stubEnv('NODE_ENV', environment);
    vi.stubEnv('EXTENSION_TEST_SIGNING_MODE', 'false');
    vi.stubEnv('JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY', undefined);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE', undefined);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', undefined);
    expect(() => createPluginTrustForTests(dual)).toThrow('NODE_ENV=test');
    expect(() => scope.issuePublisherCertificate(...issue(old.pem))).toThrow('NODE_ENV=test');
    expect(() => issuePublisherCertificate(...issue(old.pem))).toThrow('UNTRUSTED_PUBLISHER_CERTIFICATE');
    expect(trustedRootKeys()).toContainEqual({ key: OFFICIAL_ROOT_PUBLIC_KEY, kind: 'official' });
    expect(isInstalledSigningRootAllowed('test', null, null)).toBe(false);
    expect(() => assertTestRootEnvironment(true, OFFICIAL_ROOT_PUBLIC_KEY)).toThrow('distinct test root');
    vi.stubEnv('EXTENSION_TEST_SIGNING_MODE', 'true');
    vi.stubEnv('JIFFOO_TEST_PLUGIN_ROOT_PUBLIC_KEY', old.key);
    const cert = encode(issuePublisherCertificate(...issue(old.pem)));
    expect(verifyPublisherCertificateWithRoot(cert).signingRoot).toBe('test');
    expect(isInstalledSigningRootAllowed('official', old.fingerprint, null)).toBe(false);
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_OVERRIDE', 'true');
    vi.stubEnv('JIFFOO_TEST_OFFICIAL_ROOT_PUBLIC_KEY', next.key);
    expect(() => trustedRootKeys()).toThrow('NODE_ENV=test');
  });
});
