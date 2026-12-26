#!/usr/bin/env node
import archiver from 'archiver';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { getPluginManifestIssues } from '../../shared/src/extensions/core-plugin-contract';
import { createPlugin } from './create';
import { containsPrivateKeyMaterial } from './private-key-material';
import { uploadZip, formatSdkError, redact, SdkError } from './upload';
import { dev } from './dev';
import { generateServiceClient } from './services';
import {
  CERT_PATH, SIGNATURE_PATH, extensionMaxFileSize, getPluginFileViolation, isPathWithinExtensionBase, PLUGIN_MAX_ZIP_SIZE, readPluginZipEntries,
  signPackage, verifyPluginZip, verifyPublisherCertificate, validatePluginZipPaths,
  type PluginZipEntry,
  validatePluginMigrations,
  buildPluginUiAssetIndex, type PluginManifest, PLUGIN_MAX_DECOMPRESSED_SIZE, PLUGIN_MAX_ZIP_ENTRIES,
} from '../../shared/src/plugin-signing';

const HELP = `jiffoo-plugin create --slug <slug> --name <name> --output <dir> [--category integration|shipping|payment] [--pages]
create --pages also scaffolds the frontend: ui/index.html, ui/entry.ts, ui/styles.css and ui/vite.config.mts,
a manifest ui declaration and the Vite build that fills dist/package/ui. The flag takes no value.
jiffoo-plugin services generate-client --package <verified-provider-package.zip> --service <name> --version <major> [--output <file.ts>]
jiffoo-plugin keygen --out <private.pem>
jiffoo-plugin pack --input <dir> --output <zip>
jiffoo-plugin migrations --input <dir>
jiffoo-plugin sign --input <unsigned.zip> --certificate <cert.json> --key <private.pem> --output <signed.zip>
jiffoo-plugin verify --input <signed.zip> [--sha256 <expected-hex>]
jiffoo-plugin upload --zip <path> [--enable] [--confirm-migrations]
jiffoo-plugin dev [--enable] [--confirm-migrations] [--worker]
upload/dev read JIFFOO_CORE_URL and JIFFOO_ADMIN_TOKEN from the environment only.
dev requires JIFFOO_DEV_CERTIFICATE and JIFFOO_DEV_PRIVATE_KEY, plus the existing SDK test-root signing configuration.
dev stops gracefully on Ctrl+C or closed non-interactive stdin.
pack excludes exactly: .git/; node_modules/; .DS_Store; .env; .env.*; *.pem; *.key`;
const date = new Date('1980-01-01T00:00:00.000Z');
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type Entry = { path: string; content: Buffer };

function failure(code: string, file?: string): never {
  throw new Error(`${code}${file ? `: ${file}` : ''}`);
}
function options(args: string[], names: string[], optionalNames: string[] = []): Record<string, string> {
  const result: Record<string, string> = {};
  if (args.length % 2 || args.length < names.length * 2 || args.length > (names.length + optionalNames.length) * 2) failure('INVALID_ARGUMENTS');
  for (let i = 0; i < args.length; i += 2) {
    if (![...names, ...optionalNames].includes(args[i]) || !args[i + 1] || result[args[i]]) failure('INVALID_ARGUMENTS');
    result[args[i]] = args[i + 1];
  }
  if (names.some(name => !result[name])) failure('INVALID_ARGUMENTS');
  return result;
}
// The pages flag is a switch, not a named option, so it is taken out of the
// argument list before the strict option parser sees it. The parser keeps its
// exactness: every remaining argument still has to be a known name with a
// value.
function splitPagesFlag(args: string[]): { args: string[]; pages: boolean } {
  const rest: string[] = [];
  let pages = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== '--pages') { rest.push(argument); continue; }
    if (pages) failure('INVALID_ARGUMENTS');
    const value = args[index + 1];
    if (value === 'true' || value === '1') { pages = true; index += 1; continue; }
    if (value === 'false' || value === '0') { pages = false; index += 1; continue; }
    pages = true;
  }
  return { args: rest, pages };
}
function excluded(name: string): boolean {
  return name === '.git' || name === 'node_modules' || name === '.DS_Store' ||
    name === '.env' || name.startsWith('.env.') || name.endsWith('.pem') || name.endsWith('.key');
}
function assertNoPrivateKey(bytes: Buffer, file: string) {
  if (containsPrivateKeyMaterial(bytes)) failure('PRIVATE_KEY_MATERIAL', file);
}
function checkContent(entries: Entry[]) {
  if (entries.length > PLUGIN_MAX_ZIP_ENTRIES || entries.reduce((total, entry) => total + entry.content.length, 0) > PLUGIN_MAX_DECOMPRESSED_SIZE)
    failure('PAYLOAD_TOO_LARGE');
  validatePluginZipPaths(entries.map((entry): PluginZipEntry => ({ ...entry, flags: 0x800, mode: 0o100644 })));
  if (entries.some((entry) => entry.path === CERT_PATH || entry.path === SIGNATURE_PATH || entry.path.startsWith('META-INF/jiffoo/'))) failure('SIGNATURE_MATERIAL_PRESENT');
  const manifestEntry = entries.find((entry) => entry.path === 'manifest.json');
  if (!manifestEntry) failure('MISSING_MANIFEST', 'manifest.json');
  let manifest: unknown;
  try { manifest = JSON.parse(manifestEntry.content.toString('utf8')); } catch { failure('INVALID_JSON', 'manifest.json'); }
  const issue = getPluginManifestIssues(manifest)[0];
  if (issue) failure(issue.code, `manifest.json:${issue.path}`);
  buildPluginUiAssetIndex(manifest as PluginManifest, entries);
  for (const entry of entries) {
    const violation = getPluginFileViolation(entry.path);
    if (violation) failure(violation.code, entry.path);
    if (entry.content.length > extensionMaxFileSize('plugin')) failure('FILE_TOO_LARGE', entry.path);
    assertNoPrivateKey(entry.content, entry.path);
  }
  validatePluginMigrations((manifest as { database?: unknown }).database, entries);
}
async function collect(root: string): Promise<Entry[]> {
  const result: Entry[] = [];
  async function visit(dir: string, relative: string) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const name = relative ? `${relative}/${item.name}` : item.name;
      if (!isPathWithinExtensionBase(path.join(dir, item.name), root)) failure('PATH_TRAVERSAL', name);
      if (name === 'META-INF/jiffoo' || name.startsWith('META-INF/jiffoo/')) failure('SIGNATURE_MATERIAL_PRESENT', name);
      if (excluded(item.name)) continue;
      if (item.isDirectory()) await visit(path.join(dir, item.name), name);
      else if (item.isFile()) result.push({ path: name, content: await fs.readFile(path.join(dir, item.name)) });
      else failure('SPECIAL_FILE', name);
    }
  }
  await visit(root, '');
  return result.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}
async function writeZip(output: string, entries: Entry[]) {
  const handle = await fs.open(output, 'wx', 0o600);
  const file = handle.createWriteStream();
  const archive = archiver('zip', { zlib: { level: 9 } });
  try {
    archive.on('error', (error) => file.destroy(error));
    archive.pipe(file);
    for (const entry of entries) archive.append(entry.content, { name: entry.path, date, mode: 0o644 });
    const completed = finished(file);
    await archive.finalize();
    await completed;
    if ((await fs.stat(output)).size > PLUGIN_MAX_ZIP_SIZE) failure('ZIP_TOO_LARGE', output);
  } catch (error) {
    file.destroy();
    await fs.rm(output, { force: true }).catch(() => {});
    throw error;
  }
}
async function verifyArchive(file: string, expectedHash?: string) {
  if (expectedHash !== undefined && !/^[a-fA-F0-9]{64}$/.test(expectedHash)) failure('INVALID_ARGUMENTS');
  if ((await fs.stat(file)).size > PLUGIN_MAX_ZIP_SIZE) failure('ZIP_TOO_LARGE');
  const bytes = await fs.readFile(file);
  const digest = sha256(bytes);
  if (expectedHash !== undefined && digest !== expectedHash.toLowerCase()) failure('ZIP_SHA256_MISMATCH');
  const identity = await verifyPluginZip(bytes);
  if (!identity) failure('UNSIGNED_PACKAGE');
  assertNoPrivateKey(Buffer.from(identity.publisherName), CERT_PATH);
  return {
    sha256: digest,
    publisherId: identity.publisherId,
    publisherName: identity.publisherName,
    publisherCertificateFingerprint: identity.publisherCertificateFingerprint,
    signingRoot: identity.signingRoot,
    signingRootFingerprint: identity.signingRootFingerprint,
  };
}

async function publishSignedZip(output: string, content: Entry[]) {
  const staging = await fs.mkdtemp(path.join(path.dirname(output), '.sign-'));
  try {
    const file = path.join(staging, 'signed.zip');
    await writeZip(file, content);
    const report = await verifyArchive(file);
    // Expose exactly the verified inode. A pre-existing output fails atomically.
    await fs.link(file, output);
    return report;
  } finally {
    await fs.rm(staging, { force: true, recursive: true });
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') { console.log(redact(HELP)); return; }
  if (command === 'upload' || command === 'dev') {
    let enable = false;
    let confirmMigrations = false;
    let worker = false;
    let zip: string | undefined;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--enable' && !enable) enable = true;
      else if (args[i] === '--confirm-migrations' && !confirmMigrations) confirmMigrations = true;
      else if (command === 'dev' && args[i] === '--worker' && !worker) worker = true;
      else if (command === 'upload' && args[i] === '--zip' && !zip && args[i + 1] && !args[i + 1].startsWith('--')) zip = args[++i];
      else failure('INVALID_ARGUMENTS');
    }
    if (command === 'upload') { if (!zip) failure('INVALID_ARGUMENTS'); await uploadZip(zip, enable, undefined, confirmMigrations); }
    else await dev(enable, confirmMigrations, worker);
  } else if (command === 'create') {
    const split = splitPagesFlag(args);
    await createPlugin(options(split.args, ['--slug', '--name', '--output'], ['--category']), { pages: split.pages });
  } else if (command === 'services') {
    const [subcommand, ...serviceArgs] = args;
    if (subcommand !== 'generate-client') failure('UNKNOWN_COMMAND');
    const flags = options(serviceArgs, ['--package', '--service', '--version'], ['--output']);
    const version = Number(flags['--version']);
    if (!Number.isSafeInteger(version) || version < 1) failure('INVALID_ARGUMENTS');
    const client = await generateServiceClient({ packagePath: flags['--package'], service: flags['--service'], version });
    if (flags['--output']) await fs.writeFile(path.resolve(flags['--output']), client.source, 'utf8');
    else console.log(client.source);
  } else if (command === 'keygen') {
    const flags = options(args, ['--out']);
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    await fs.writeFile(flags['--out'], privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 });
    console.log(redact(publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')));
  } else if (command === 'migrations') {
    const flags = options(args, ['--input']);
    const entries = (await collect(path.join(path.resolve(flags['--input']), 'migrations'))).map(entry => ({ ...entry, path: `migrations/${entry.path}` }));
    const migrations = entries.filter(entry => entry.path.toLowerCase().endsWith('.sql'))
      .map((entry, index) => ({ id: path.basename(entry.path, '.sql'), order: index + 1, path: entry.path, sha256: sha256(entry.content) }));
    const database = { apiVersion: 1, migrations };
    validatePluginMigrations(database, entries);
    console.log(JSON.stringify(database, null, 2));
  } else if (command === 'pack') {
    const flags = options(args, ['--input', '--output']);
    const root = path.resolve(flags['--input']);
    const output = path.resolve(flags['--output']);
    if (output.startsWith(`${root}${path.sep}`)) failure('OUTPUT_INSIDE_INPUT', output);
    const entries = await collect(root);
    checkContent(entries);
    await writeZip(output, entries);
    for (const entry of entries) console.log(redact(entry.path));
  } else if (command === 'verify') {
    const flags = options(args, ['--input'], ['--sha256']);
    console.log(redact(JSON.stringify(await verifyArchive(flags['--input'], flags['--sha256']))));
  } else if (command === 'sign') {
    const flags = options(args, ['--input', '--certificate', '--key', '--output']);
    const entries = readPluginZipEntries(await fs.readFile(flags['--input'])).map(({ path: name, content }) => ({ path: name, content }));
    checkContent(entries);
    const certificateBytes = await fs.readFile(flags['--certificate']);
    const certificate = verifyPublisherCertificate(certificateBytes);
    let privateKey;
    try { privateKey = createPrivateKey(await fs.readFile(flags['--key'], 'utf8')); }
    catch { failure('INVALID_PRIVATE_KEY'); }
    if (createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64url') !== certificate.publicKey) failure('KEY_CERTIFICATE_MISMATCH');
    const content = [...entries, { path: CERT_PATH, content: certificateBytes }]
      .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    const listing = content.map((entry) => ({ path: entry.path, sha256: sha256(entry.content) }));
    content.push({ path: SIGNATURE_PATH, content: Buffer.from(JSON.stringify(signPackage(listing, privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()))) });
    content.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    console.log(redact(JSON.stringify(await publishSignedZip(path.resolve(flags['--output']), content))));
  } else failure('UNKNOWN_COMMAND');
}
main().catch((error: unknown) => {
  if (process.argv[2] === 'dev') console.log(redact(`jiffoo-dev: failed ${error instanceof SdkError ? error.code : 'SDK_OPERATION_FAILED'}`));
  const message = error instanceof Error && (error.message === 'ZIP_SHA256_MISMATCH' || /^[A-Z_]+(?::|$)/.test(error.message))
    ? error.message : 'IO_OR_PACKAGE_ERROR';
  console.error(error instanceof SdkError ? formatSdkError(error) : redact(message));
  process.exitCode = 1;
});
