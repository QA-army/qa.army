#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Lists the QA Bench area fixtures a selector names, as a JSON array, so a workflow can run one job per area.
//   list-fixtures.mjs <converted fixtures dir> <selector>
// The selector is "oss-areas" or "all" for every area, or a comma-separated list of apps, app/areas or
// app/areas/<area> names, the same words the harness's --fixtures takes.
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [dir, selector = 'oss-areas'] = process.argv.slice(2);
if (!dir) {
  console.error('usage: list-fixtures.mjs <fixtures dir> <selector>');
  process.exit(2);
}

const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const all = [];
for (const app of readdirSync(dir).sort()) {
  const areas = join(dir, app, 'areas');
  if (!isDir(areas)) continue;
  for (const area of readdirSync(areas).sort()) {
    if (isDir(join(areas, area))) all.push(`${app}/areas/${area}`);
  }
}

const wanted = selector
  .split(',')
  .map((item) => item.trim().replace(/^oss\//, '').replace(/\/+$/, ''))
  .filter(Boolean);
const picked = wanted.some((item) => item === 'oss-areas' || item === 'all')
  ? all
  : all.filter((name) => wanted.some((item) => name === item || name.startsWith(`${item}/`)));

if (picked.length === 0) {
  console.error(`No QA Bench areas match "${selector}". Known areas: ${all.join(', ')}`);
  process.exit(1);
}
process.stdout.write(JSON.stringify(picked));
