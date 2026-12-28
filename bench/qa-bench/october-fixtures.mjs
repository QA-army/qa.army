#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Rebuilds the leaderboard's fixtures (qa-bench commit e77c72b: 20 areas, 1,396 labels) in the
// layout the current harness reads with --fixtures-dir, so QA.army runs on the same apps, briefs
// and labels the published rows were graded on.
//   node october-fixtures.mjs <qa-bench checkout at e77c72b>/fixtures/oss <output dir>
// The October layout keeps each app's areas under <app>/e2e/areas and the app-wide brief flags in
// <app>/e2e/fixture.json; the current one keeps them under <app>/areas and in <app>/fixture.json.
// Labels are copied as they are, apart from two shape changes the current harness's strict label
// schema needs: per-label "id" fields are dropped (grading never reads them), and the few labels whose
// matchingGuidance is a plain sentence get it as { guidance: "<sentence>" }. Only the current judge reads
// these copies; the published-comparable grade uses the October grader with its own unchanged labels.
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const [source, target] = process.argv.slice(2).map((p) => (p ? resolve(p) : p));
if (!source || !target) {
  process.stderr.write('Usage: october-fixtures.mjs <e77c72b fixtures/oss> <output dir>\n');
  process.exit(2);
}

const reshape = ({ id: _id, ...rest }) =>
  typeof rest.matchingGuidance === 'string'
    ? { ...rest, matchingGuidance: { guidance: rest.matchingGuidance } }
    : rest;
const stripIds = (doc) => ({
  ...doc,
  ...(Array.isArray(doc.bugs) ? { bugs: doc.bugs.map(reshape) } : {}),
  ...(Array.isArray(doc.claims) ? { claims: doc.claims.map(reshape) } : {}),
});

let labels = 0;
let areas = 0;
await rm(target, { recursive: true, force: true });
for (const app of (await readdir(source)).sort()) {
  const appDir = join(source, app);
  if (!(await stat(appDir)).isDirectory()) continue;
  const out = join(target, app);
  await mkdir(out, { recursive: true });
  for (const entry of await readdir(appDir)) {
    if (entry === 'e2e' || entry === 'fixture.json') continue;
    await cp(join(appDir, entry), join(out, entry), { recursive: true });
  }
  const appFixture = JSON.parse(await readFile(join(appDir, 'fixture.json'), 'utf8'));
  const e2eFixture = JSON.parse(await readFile(join(appDir, 'e2e', 'fixture.json'), 'utf8'));
  const { extends: _extends, ...flags } = e2eFixture;
  await writeFile(join(out, 'fixture.json'), `${JSON.stringify({ ...appFixture, ...flags }, null, 2)}\n`);
  for (const area of (await readdir(join(appDir, 'e2e', 'areas'))).sort()) {
    const from = join(appDir, 'e2e', 'areas', area);
    const to = join(out, 'areas', area);
    await mkdir(to, { recursive: true });
    await cp(join(from, 'fixture.json'), join(to, 'fixture.json'));
    for (const file of ['ground-truth.json', 'known-invalid.json']) {
      const doc = stripIds(JSON.parse(await readFile(join(from, file), 'utf8')));
      if (file === 'ground-truth.json') labels += doc.bugs.length;
      await writeFile(join(to, file), `${JSON.stringify(doc, null, 2)}\n`);
    }
    areas++;
  }
}
// The harness discovers fixture files with git ls-files, so the output is its own repository.
execFileSync('git', ['init', '--quiet', target]);
process.stdout.write(`${areas} areas, ${labels} labels written to ${target}\n`);
