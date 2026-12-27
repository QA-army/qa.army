// SPDX-License-Identifier: AGPL-3.0-only
// The hunt drives the Web lane's own e2e install (packages/workflow/e2e/web), so it adds no
// dependencies of its own: model SDKs and the e2e CLI are resolved from that project.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The e2e Web project the hunt runs in: QAARMY_E2E_WEB_ROOT, else the one in this repository. */
export function e2eWebRoot(env = process.env) {
  return resolve(env.QAARMY_E2E_WEB_ROOT?.trim() || join(HERE, '../../workflow/e2e/web'));
}

/** Fails with the install step when the Web project has no node_modules yet. */
export function assertE2eWebInstalled(root) {
  if (!existsSync(join(root, 'node_modules', 'e2e', 'package.json'))) {
    throw new Error(`The e2e Web project at ${root} is not installed. Run: npm ci --prefix ${root}`);
  }
}

/** Imports a package as the e2e Web project would see it. */
export async function importFrom(root, specifier) {
  const require = createRequire(join(root, 'package.json'));
  return import(pathToFileURL(require.resolve(specifier)).href);
}

/** The e2e CLI entry inside the Web project, run with the current Node. */
export function e2eCliPath(root) {
  // e2e's exports map hides package.json, so read it from its install directory.
  const dir = join(root, 'node_modules', 'e2e');
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.e2e;
  if (!bin) throw new Error('The e2e package declares no e2e binary');
  return join(dir, bin);
}
