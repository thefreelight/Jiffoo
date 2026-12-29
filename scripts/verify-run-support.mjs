import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export const progressPrefix = '[verify progress] ';

/** Forward reporter lines even if a child splits UTF-8 characters or lines across writes. */
export function progressLines(write) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  function consume(text) {
    const lines = (pending + text).split('\n');
    pending = lines.pop();
    for (const line of lines) if (line.startsWith(progressPrefix)) write(line.replace(/\r$/, '') + '\n');
  }
  return {
    push: bytes => consume(decoder.write(bytes)),
    finish: () => consume(decoder.end() + '\n'),
  };
}

/** Capture the existing evidence while passing selected output through before child exit. */
export function runVerificationProcess(command, args, {
  cwd, env, onOutput = () => {}, maxBuffer = 128 * 1024 * 1024,
} = {}) {
  return new Promise(resolve => {
    let child;
    try {
      // Use argv, not a command shell: Windows paths and long Vitest selections are literal.
      child = spawn(command, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ status: null, signal: null, error, stdout: '', stderr: '' });
      return;
    }
    let error;
    let interrupted;
    const streams = { stdout: { bytes: 0, chunks: [] }, stderr: { bytes: 0, chunks: [] } };
    function stop(signal) {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        // An explicit interruption or the old capture limit can stop the owned process tree.
        // No timeout is based on a lack of output.
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 30_000 });
      } else {
        try { process.kill(-child.pid, signal); } catch (failure) {
          if (failure.code !== 'ESRCH') error ??= failure;
        }
      }
    }
    const interrupt = signal => {
      if (interrupted) return;
      interrupted = signal;
      stop(signal);
    };
    const onInterrupt = () => interrupt('SIGINT');
    const onTerminate = () => interrupt('SIGTERM');
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
    for (const [name, stream] of Object.entries(streams)) {
      child[name].on('data', chunk => {
        stream.bytes += chunk.length;
        if (stream.bytes > maxBuffer) {
          if (!error) {
            error = Object.assign(new Error(`${name} exceeded the verification capture limit`), { code: 'ENOBUFS' });
            stop('SIGTERM');
          }
          return;
        }
        stream.chunks.push(chunk);
        onOutput(name, chunk);
      });
    }
    child.once('error', failure => { error ??= failure; });
    // 'close', not 'exit', ensures the last report bytes have been consumed before cleanup.
    child.once('close', (code, signal) => {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
      resolve({ status: error || interrupted ? null : code, signal: signal ?? interrupted ?? null, error,
        stdout: Buffer.concat(streams.stdout.chunks).toString('utf8'), stderr: Buffer.concat(streams.stderr.chunks).toString('utf8') });
    });
  });
}

export function withNotRunStages(steps, results) {
  return [...results, ...steps.slice(results.length).map(([name]) => [name, 'NOT_RUN', '0.00s'])];
}

// A relative URL is a browser build setting. The API identity tests need the
// API's normal absolute default; Shop and Admin builds retain their own input.
export function apiVerificationEnvironment(environment) {
  const apiEnvironment = { ...environment };
  if (apiEnvironment.NEXT_PUBLIC_API_URL?.trim().startsWith('/')) delete apiEnvironment.NEXT_PUBLIC_API_URL;
  return apiEnvironment;
}

export function verificationCleanup({ stopStorage, releasePorts, report }) {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    for (const [name, close] of [['upload storage', stopStorage], ['port reservations', releasePorts]]) {
      try { close(); }
      catch (error) { report(name, error); }
    }
  };
}
