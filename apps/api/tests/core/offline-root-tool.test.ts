import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve('../../tools/owner/prepare-offline-root.sh');

// Run the unmodified tool with a controlling terminal. Send only disposable
// fixture material. Neither a transcript nor the secret leaves this helper.
const driver = String.raw`
import errno, os, pty, select, signal, sys, termios, time
mode = sys.argv[1]
secret = sys.stdin.buffer.readline().strip()
pid, master = pty.fork()
if pid == 0:
    # Keep the slave open until the shell exits. A closed PTY master on
    # macOS cannot reliably report the terminal attributes after hangup.
    before = termios.tcgetattr(0)
    if mode == 'echo-off':
        before[3] &= ~termios.ECHO
        termios.tcsetattr(0, termios.TCSANOW, before)
    child = os.fork()
    if child == 0:
        os.execv('/bin/bash', ['/bin/bash'] + sys.argv[2:])
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    _, child_status = os.waitpid(child, 0)
    if termios.tcgetattr(0) != before:
        os._exit(90)
    os._exit(0 if child_status == 0 else 1)
pending = b''
transcript = b''
count = 0
deadline = time.monotonic() + 15
try:
    while True:
        if time.monotonic() > deadline:
            raise RuntimeError('terminal timeout')
        if not select.select([master], [], [], 0.25)[0]:
            continue
        try:
            data = os.read(master, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not data:
            break
        transcript += data
        pending += data
        if pending.rstrip().endswith((b'Type OFFLINE:', b'Type CONNECTED:')):
            expected = b'CONNECTED' if sys.argv[3].endswith('-connected') else b'OFFLINE'
            if not pending.rstrip().endswith(b'Type ' + expected + b':'):
                raise RuntimeError('unexpected confirmation mode')
            if mode == 'interrupt':
                os.write(master, b'\x03')
            else:
                answer = b'NO' if mode == 'cancel' else expected
                if mode == 'other-mode':
                    answer = b'OFFLINE' if expected == b'CONNECTED' else b'CONNECTED'
                os.write(master, answer + b'\n')
            pending = b''
        elif pending.rstrip().endswith(b':') and b'pass' in pending.lower():
            count += 1
            if count > 5:
                raise RuntimeError('too many prompts')
            if termios.tcgetattr(master)[3] & termios.ECHO:
                raise RuntimeError('echo enabled at secret prompt')
            answer = b'wrong-fixture-passphrase' if mode == 'wrong' and count >= 3 else secret
            os.write(master, answer + b'\n')
            pending = b''
    _, status = os.waitpid(pid, 0)
except BaseException:
    os.killpg(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    raise
finally:
    os.close(master)
if not os.WIFEXITED(status) or os.WEXITSTATUS(status) not in (0, 1):
    raise RuntimeError('terminal settings not restored or driver interrupted')
if secret in transcript or b'wrong-fixture-passphrase' in transcript or b'PRIVATE KEY-----' in transcript:
    raise RuntimeError('sensitive output detected')
print('ok' if status == 0 else 'failed', count)
`;

describe.skipIf(process.platform === 'win32')('offline root preparation', () => {
  let temp: string;
  let directory: string;
  let handoff: string;
  let passphrase: string;
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(tmpdir(), 'offline-root-test-'));
    directory = path.join(temp, 'private vault');
    handoff = path.join(temp, 'public.json');
    passphrase = randomBytes(36).toString('hex');
  });
  afterEach(async () => { await fs.rm(temp, { force: true, recursive: true }); });

  function terminal(mode: string, ...args: string[]) {
    const result = spawnSync('python3', ['-c', driver, mode, script, ...args], {
      input: passphrase + '\n', encoding: 'utf8', timeout: 20_000, cwd: temp,
      env: { PATH: mode === 'unsafe-mode' ? `${temp}:${process.env.PATH}` : process.env.PATH, HOME: temp },
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }

  it('requires a terminal and explicit confirmation before writing', async () => {
    const args = ['generate', directory, handoff];
    expect(spawnSync('/bin/bash', [script, ...args], { input: 'OFFLINE\n' }).status).toBe(1);
    expect(terminal('cancel', ...args)).toBe('failed 0');
    expect(terminal('interrupt', ...args)).toBe('failed 0');
    expect(await fs.readdir(temp)).toEqual([]);
  });

  it('stops before generation when a filesystem fails to preserve private directory permissions', async () => {
    await fs.writeFile(path.join(temp, 'mkdir'), '#!/bin/bash\n/bin/mkdir "$@" && /bin/chmod 755 "$3"\n', { mode: 0o700 });
    expect(terminal('unsafe-mode', 'generate', directory, handoff)).toBe('failed 0');
    expect(await fs.readdir(directory)).toEqual([]);
    await expect(fs.stat(handoff)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('produces an encrypted Ed25519 key and a separate reproducible public handoff', async () => {
    expect(terminal('normal', 'generate', directory, handoff)).toBe('ok 3');
    const key = path.join(directory, 'root.pk8.pem');
    expect(await fs.readdir(directory)).toEqual(['root.pk8.pem']);
    expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(key)).mode & 0o777).toBe(0o600);
    const pem = await fs.readFile(key, 'utf8');
    expect(pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')).toBe(true);
    const profile = spawnSync('openssl', ['asn1parse', '-inform', 'PEM', '-in', key], { encoding: 'utf8' });
    expect(profile.status).toBe(0);
    for (const marker of ['PBKDF2', 'hmacWithSHA256', 'aes-256-cbc', '0F4240']) {
      expect(profile.stdout.includes(marker)).toBe(true);
    }
    const privateKey = createPrivateKey({ key: pem, passphrase });
    expect(privateKey.asymmetricKeyType).toBe('ed25519');
    const der = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    const report = await fs.readFile(handoff, 'utf8');
    expect(JSON.parse(report)).toEqual({
      algorithm: 'Ed25519', publicKey: der.toString('base64url'),
      sha256: createHash('sha256').update(der).digest('hex'),
    });
    const second = path.join(temp, 'second.json');
    expect(terminal('echo-off', 'verify', key, second)).toBe('ok 1');
    expect(await fs.readFile(second, 'utf8')).toBe(report);
    const mismatch = path.join(temp, 'original.json');
    expect(terminal('normal', 'verify', key, mismatch, '--original')).toBe('failed 1');
    await expect(fs.stat(mismatch)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(terminal('normal', 'generate', directory, mismatch)).toBe('failed 0');
    expect(terminal('normal', 'verify', key, handoff)).toBe('failed 0');
    expect(await fs.readFile(handoff, 'utf8')).toBe(report);
    expect((await fs.readFile(key, 'utf8')) === pem).toBe(true);
  }, 45_000);

  it('requires explicit connected consent for generation and encrypted restore', async () => {
    expect(terminal('other-mode', 'generate-connected', directory, handoff)).toBe('failed 0');
    expect(terminal('other-mode', 'generate', directory, handoff)).toBe('failed 0');
    expect(await fs.readdir(temp)).toEqual([]);
    expect(terminal('normal', 'generate-connected', directory, handoff)).toBe('ok 3');
    const key = path.join(directory, 'root.pk8.pem');
    const pem = await fs.readFile(key, 'utf8');
    expect(pem.startsWith('-----BEGIN ENCRYPTED PRIVATE KEY-----')).toBe(true);
    const restored = path.join(temp, 'restore');
    await fs.mkdir(restored, { mode: 0o700 });
    const copy = path.join(restored, 'copy.pem');
    await fs.writeFile(copy, pem, { mode: 0o600 });
    const report = path.join(temp, 'checked.json');
    expect(terminal('normal', 'verify-connected', copy, report, '--original')).toBe('failed 0');
    expect(terminal('other-mode', 'verify-connected', copy, report)).toBe('failed 0');
    await fs.chmod(copy, 0o644);
    expect(terminal('normal', 'verify-connected', copy, report)).toBe('failed 0');
    await fs.chmod(copy, 0o600);
    expect(terminal('normal', 'verify-connected', copy, report)).toBe('ok 1');
    expect(await fs.readFile(report, 'utf8')).toBe(await fs.readFile(handoff, 'utf8'));

    const blocked = path.join(temp, 'blocked.json');
    const plain = createPrivateKey({ key: pem, passphrase }).export({ format: 'pem', type: 'pkcs8' });
    for (const invalid of [plain, pem + plain, pem + pem]) {
      await fs.writeFile(copy, invalid);
      expect(terminal('normal', 'verify-connected', copy, blocked)).toBe('failed 0');
      await expect(fs.stat(blocked)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await fs.readFile(key, 'utf8')) === pem).toBe(true);
  }, 45_000);

  it('keeps the encrypted candidate but withholds the handoff on failed re-entry', async () => {
    expect(terminal('wrong', 'generate', directory, handoff)).toMatch(/^failed [3-5]$/);
    expect(await fs.readdir(temp)).toEqual(['private vault']);
    const key = path.join(directory, 'root.pk8.pem');
    expect(terminal('normal', 'verify', key, handoff)).toBe('ok 1');
  }, 45_000);

  it('rejects links, overlapping directories, relative paths and extra flags', async () => {
    await fs.mkdir(directory);
    const key = path.join(directory, 'fixture.pem');
    await fs.writeFile(key, 'fixture');
    const alias = path.join(temp, 'alias');
    await fs.symlink(directory, alias);
    await fs.symlink(path.join(temp, 'missing'), handoff);
    expect(terminal('normal', 'verify', key, path.join(alias, 'leak.json'))).toBe('failed 0');
    expect(terminal('normal', 'verify', key, 'relative.json')).toBe('failed 0');
    expect(terminal('normal', 'verify', key, handoff)).toBe('failed 0');
    expect(terminal('normal', 'generate', path.join(temp, 'new'), path.join(temp, 'out'), '--original')).toBe('failed 0');
    expect(await fs.readdir(directory)).toEqual(['fixture.pem']);
    expect(await fs.readlink(handoff)).toBe(path.join(temp, 'missing'));
  });
});
