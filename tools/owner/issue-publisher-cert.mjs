import { createHash } from 'node:crypto';
import { link, mkdtemp, open, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { issuePublisherCertificate, verifyPublisherCertificateWithRoot } =
  require('../../packages/shared/dist/shared/src/plugin-signing.js');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function syncDirectory(directory) {
  // Windows does not support opening a directory for fsync through Node.
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function publish(outputPath, bytes, receipt) {
  const directory = dirname(outputPath);
  const receiptPath = join(directory, `${receipt.publisherCertificateFingerprint}.receipt.json`);
  const staging = await mkdtemp(join(directory, '.issuance-'));
  try {
    const certificateFile = join(staging, 'certificate');
    const receiptFile = join(staging, 'receipt');
    const options = { flag: 'wx', mode: 0o600, flush: true };
    await writeFile(certificateFile, bytes, options);
    await writeFile(receiptFile, `${JSON.stringify(receipt)}\n`, options);

    // Hard links publish complete files without replacing an existing entry.
    // Reserve this certificate's fingerprint before making the certificate visible.
    await link(receiptFile, receiptPath);
    try {
      await syncDirectory(directory);
      await link(certificateFile, outputPath);
    } catch (error) {
      await unlink(receiptPath);
      throw error;
    }
    await syncDirectory(directory);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function main() {
  const flags = new Map();
  for (let i = 2; i < process.argv.length; i += 2) {
    if (!['--publisher-id', '--name', '--public-key', '--root-private-key', '--output'].includes(process.argv[i]) ||
      !process.argv[i + 1] || flags.has(process.argv[i])) throw new Error('Invalid arguments');
    flags.set(process.argv[i], process.argv[i + 1]);
  }
  if (flags.size !== 5) throw new Error('Missing arguments');
  const inputPath = resolve(flags.get('--root-private-key'));
  const outputPath = resolve(flags.get('--output'));
  let pem;
  try { pem = await readFile(inputPath, 'utf8'); } catch { throw new Error('Cannot read root private key'); }
  let bytes, receipt;
  try {
    const issued = issuePublisherCertificate(flags.get('--publisher-id'), flags.get('--name'), flags.get('--public-key'), pem);
    bytes = Buffer.from(`${JSON.stringify(issued)}\n`);
    const { certificate, signingRoot, signingRootFingerprint } = verifyPublisherCertificateWithRoot(bytes);
    const testFixture = process.env.NODE_ENV === 'test' && signingRoot === 'test';
    if ((!testFixture && signingRoot !== 'official') || !/^[0-9a-f]{64}$/.test(signingRootFingerprint)) {
      throw new Error('Unapproved signing root');
    }
    receipt = {
      schemaVersion: 1,
      issuedAt: new Date().toISOString(),
      publisherId: certificate.publisherId,
      publisherCertificateFingerprint: sha256(bytes),
      publisherPublicKeyFingerprint: sha256(Buffer.from(certificate.publicKey, 'base64url')),
      signingRoot,
      signingRootFingerprint,
    };
  } catch { throw new Error('Invalid publisher identity, key or signing root'); }
  try { await publish(outputPath, bytes, receipt); }
  catch { throw new Error('Cannot publish certificate and receipt. Check for existing files or storage errors.'); }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
