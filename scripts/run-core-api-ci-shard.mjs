import { spawn } from 'node:child_process';
import { startUploadTestStorage, uploadTestImage } from './upload-test-storage.mjs';
import lane from './lane-config.cjs';

const [shard, ...extra] = process.argv.slice(2);
if (process.env.GITHUB_ACTIONS !== 'true' || !/^[1-4]\/4$/.test(shard ?? '') || extra.length) {
  throw new Error('Use a 1/4 through 4/4 shard in the GitHub API test job.');
}
const config = lane.laneConfig('');
const database = lane.validateDatabaseUrl(process.env.DATABASE_URL_TEST, config);
lane.validateRedisUrl(process.env.REDIS_URL, config);
if (process.env.DATABASE_URL !== database.href) {
  throw new Error('The test and application database URLs must target the same disposable CI database.');
}

function run(command, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (signal) reject(new Error(`${command} stopped on ${signal}`));
      else resolve(code ?? 1);
    });
  });
}

const pull = await run('docker', ['pull', '--platform', 'linux/amd64', uploadTestImage]);
if (pull !== 0) throw new Error('Failed to pull the pinned upload test image.');
const storage = await startUploadTestStorage();
try {
  process.exitCode = await run('pnpm', ['--filter', 'api', 'exec', 'vitest', 'run', 'tests/', `--shard=${shard}`], {
    ...process.env,
    ...storage.env,
  });
} finally {
  storage.stop();
}
