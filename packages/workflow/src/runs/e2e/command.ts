// SPDX-License-Identifier: MIT
// Resolves the local `e2e` CLI binary so worker subprocesses launch `process.execPath <bin.js>`
// directly with a worker-private `NODE_COMPILE_CACHE`, bypassing `npx` boot overhead and cold
// bytecode parsing on every Run. Falls back cleanly to `npx e2e` when the local package is
// unavailable or when a test injects a custom spawner.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export interface ResolveE2eCommandOptions {
  /** True when a caller injected a custom `spawn` / `exec` spy that may assert `'npx'`. */
  readonly customSpawner?: boolean;
  /** Optional explicit compile-cache directory override (mainly for tests). */
  readonly compileCacheDir?: string;
}

export interface ResolvedE2eCommand {
  readonly cmd: string;
  readonly args: string[];
  readonly env: NodeJS.ProcessEnv;
}

const binPathCache = new Map<string, string | null>();
let cachedCompileCacheDir: string | null | undefined;

/** Clear cached binary resolution and compile-cache directory (for unit tests). */
export function resetE2eCommandCachesForTest(): void {
  binPathCache.clear();
  cachedCompileCacheDir = undefined;
}

function findE2ePackageJson(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    const candidate = join(dir, 'node_modules', 'e2e', 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Resolves the absolute JS entry point for the local `e2e` CLI binary visible from `projectDir`.
 * Returns `null` when `e2e` cannot be resolved from `projectDir` or its bin file is missing.
 */
export function resolveE2eBinPath(projectDir: string): string | null {
  const key = resolve(projectDir);
  const cached = binPathCache.get(key);
  if (cached !== undefined) return cached;

  let resolvedBin: string | null = null;
  try {
    const pkgPath = findE2ePackageJson(key);
    if (pkgPath) {
      const pkgDir = dirname(pkgPath);
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin?: string | Record<string, string> };
      const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.e2e;
      if (typeof relBin === 'string' && relBin.trim().length > 0) {
        const candidate = resolve(pkgDir, relBin);
        if (candidate.startsWith(`${pkgDir}${sep}`) && existsSync(candidate)) {
          resolvedBin = candidate;
        }
      }
    }
  } catch {
    resolvedBin = null;
  }

  binPathCache.set(key, resolvedBin);
  return resolvedBin;
}

function isOwnedPrivateDir(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns a worker-private (`0o700`) directory for Node's built-in `NODE_COMPILE_CACHE`,
 * keyed by user id and Node version so bytecode cache entries stay warm across Runs.
 * Returns `undefined` if a private cache directory cannot be created safely.
 */
export function getWorkerCompileCacheDir(): string | undefined {
  if (cachedCompileCacheDir !== undefined) {
    if (cachedCompileCacheDir && isOwnedPrivateDir(cachedCompileCacheDir)) {
      return cachedCompileCacheDir;
    }
    if (cachedCompileCacheDir === null) return undefined;
  }

  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const nodeVersion = process.versions.node.replace(/[^A-Za-z0-9._-]/g, '_');
  const candidate = join(tmpdir(), `qaarmy-node-compile-cache-${uid}-${nodeVersion}`);

  try {
    if (!existsSync(candidate)) {
      mkdirSync(candidate, { recursive: true, mode: 0o700 });
    }
    if (isOwnedPrivateDir(candidate)) {
      try {
        chmodSync(candidate, 0o700);
      } catch {
        // Best-effort permission tightening (e.g. non-POSIX filesystems).
      }
      cachedCompileCacheDir = candidate;
      return candidate;
    }
  } catch {
    // Fall through to unique process-scoped temp directory.
  }

  try {
    const uniqueDir = mkdtempSync(join(tmpdir(), 'qaarmy-node-compile-cache-'));
    try {
      chmodSync(uniqueDir, 0o700);
    } catch {
      // Best-effort permission tightening.
    }
    cachedCompileCacheDir = uniqueDir;
    return uniqueDir;
  } catch {
    cachedCompileCacheDir = null;
    return undefined;
  }
}

/**
 * Builds the command, arguments, and environment for running an `e2e` CLI subcommand.
 *
 * - When `options.customSpawner` is true, preserves `npx e2e ...` and `env` unchanged so injected
 *   test spawners continue receiving exact expected invocations.
 * - Otherwise resolves the local `e2e` binary (`process.execPath <bin.js> ...`), falling back to
 *   `npx e2e ...` if `e2e` is not installed under `projectDir`, and attaches a worker-private
 *   `NODE_COMPILE_CACHE` unless the caller already defined `NODE_COMPILE_CACHE` or disabled it.
 */
export function resolveE2eCommand(
  projectDir: string,
  e2eArgs: readonly string[],
  env: NodeJS.ProcessEnv,
  options: ResolveE2eCommandOptions = {},
): ResolvedE2eCommand {
  if (options.customSpawner) {
    return { cmd: 'npx', args: ['e2e', ...e2eArgs], env };
  }

  const binPath = resolveE2eBinPath(projectDir);
  let nextEnv = env;
  if (env.NODE_COMPILE_CACHE === undefined && env.NODE_DISABLE_COMPILE_CACHE !== '1') {
    const cacheDir = options.compileCacheDir ?? getWorkerCompileCacheDir();
    if (cacheDir) {
      nextEnv = { ...env, NODE_COMPILE_CACHE: cacheDir };
    }
  }

  if (binPath) {
    return { cmd: process.execPath, args: [binPath, ...e2eArgs], env: nextEnv };
  }
  return { cmd: 'npx', args: ['e2e', ...e2eArgs], env: nextEnv };
}
