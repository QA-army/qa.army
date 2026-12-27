// SPDX-License-Identifier: AGPL-3.0-only
// Runs the e2e CLI as a child process group, logs its output to a file, and always reaps it:
// on its own exit, on the hard deadline, or when the hunt is cancelled.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';

/**
 * @param {{ command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string, hardTimeoutMs: number, signal?: AbortSignal }} input
 * @returns {Promise<{ exitCode: number | null, killed: boolean }>}
 */
export function runLogged({ command, args, cwd, env, logFile, hardTimeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const log = createWriteStream(logFile, { flags: 'a' });
    let killed = false;
    let child;
    try {
      child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      log.end();
      reject(error);
      return;
    }
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const stop = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      killed = true;
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        // already gone
      }
      setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }, 10_000).unref();
    };
    const timer = setTimeout(stop, hardTimeoutMs);
    const onAbort = () => stop();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      log.end();
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      log.end(() => resolve({ exitCode: code, killed }));
    });
  });
}

/** Runs async tasks with at most `limit` at a time, in order of the input. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
