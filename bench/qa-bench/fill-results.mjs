#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Fills results-template.md from QA.army's runs as the October grader scored them, beside the published
// rows for the same areas, so nothing in the write-up is typed by hand.
//   fill-results.mjs --reports <october qa-bench>/reports/qa-army --fixtures <october qa-bench>/fixtures/oss
//     --published <qa-bench>/results/2026-11-02.csv [--template results-template.md] [--out results.md]
//     [--model "openai/gpt-6.1-sol"] [--date 2026-12-29] [--artifact <url>] [--max-usd 10]
// The published rows are recomputed from the CSV for exactly the areas QA.army ran, so a run on part
// of the benchmark is compared with Mo and Codex on those same areas only.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
  options: {
    reports: { type: 'string' },
    fixtures: { type: 'string' },
    published: { type: 'string' },
    template: { type: 'string', default: join(here, 'results-template.md') },
    out: { type: 'string' },
    model: { type: 'string', default: 'openai/gpt-6.1-sol' },
    date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    artifact: { type: 'string', default: 'the workflow run linked here' },
    'max-usd': { type: 'string', default: '10' },
  },
});
for (const key of ['reports', 'fixtures', 'published']) {
  if (!args[key]) {
    console.error(`--${key} is required`);
    process.exit(2);
  }
}

/** A small CSV reader for the harness's own files: quoted cells, doubled quotes, no newlines in cells. */
export function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const cells = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') (cell += '"'), i++;
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') cells.push(cell), (cell = '');
      else cell += ch;
    }
    cells.push(cell);
    rows.push(cells);
  }
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const num = (v) => (v === '' || v == null ? 0 : Number(v));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (x) => (x * 100).toFixed(1);
const usd = (x) => (x >= 100 ? x.toFixed(0) : x.toFixed(2));
const precisionOf = (c, i) => (c + i > 0 ? c / (c + i) : 0);

// Area names as the published CSV writes them, by fixture folder. The CSV's names are shorter than the
// fixtures' own productArea names ("Releases" for "Releases and tags"), so they are listed here.
const appNames = { gitea: 'Gitea', metabase: 'Metabase', twenty: 'Twenty', saleor: 'Saleor' };
const csvAreaNames = {
  'gitea/issues': 'Issues',
  'gitea/labels': 'Labels',
  'gitea/milestones': 'Milestones',
  'gitea/notifications': 'Notifications',
  'gitea/profiles-account-settings': 'Profiles & account settings',
  'gitea/pull-requests': 'Pull requests',
  'gitea/releases': 'Releases',
  'gitea/repository-code': 'Repository code',
  'gitea/repository-settings': 'Repository settings',
  'gitea/site-administration': 'Site administration',
  'gitea/wiki': 'Wiki',
  'metabase/admin': 'Admin',
  'metabase/dashboards': 'Dashboards',
  'metabase/data-modeling': 'Data modeling',
  'metabase/querying': 'Querying',
  'saleor/vouchers': 'Vouchers',
  'twenty/records-views': 'Record lists & views',
  'twenty/record-pages-activities': 'Record pages & activities',
  'twenty/settings-data-model': 'Settings & data model',
  'twenty/workflows': 'Workflows',
};
function areaName(fixture) {
  const [app, , area] = fixture.split('/');
  const file = join(args.fixtures, app, 'e2e', 'areas', area, 'fixture.json');
  const own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).productArea?.name : undefined;
  return { app: appNames[app] ?? app, area: csvAreaNames[`${app}/${area}`] ?? own ?? area };
}

// QA.army: every graded run (a run directory with scores.csv), averaged per area.
const runs = new Map();
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (!statSync(path).isDirectory()) continue;
    const scores = join(path, 'scores.csv');
    if (existsSync(scores)) {
      const fixture = relative(args.reports, dir).replace(/^oss\//, '');
      for (const row of parseCsv(readFileSync(scores, 'utf8'))) {
        if (!runs.has(fixture)) runs.set(fixture, []);
        runs.get(fixture).push(row);
      }
    } else walk(path);
  }
}
walk(args.reports);
if (runs.size === 0) {
  console.error(`No graded QA.army runs under ${args.reports}`);
  process.exit(1);
}

const areas = [...runs.keys()].sort().map((fixture) => {
  const rows = runs.get(fixture);
  return {
    fixture,
    ...areaName(fixture),
    runs: rows.length,
    correct: mean(rows.map((r) => num(r.known_hits))),
    incorrect: mean(rows.map((r) => num(r.known_invalid))),
    groundTruth: num(rows[0].ground_truth),
    cost: mean(rows.map((r) => num(r.cost_usd))),
    costComplete: rows.every((r) => r.cost_complete === 'true'),
  };
});

// Published rows for the same areas, 60-minute budget.
const published = parseCsv(readFileSync(args.published, 'utf8')).filter((r) => r.Effort === '60 min');
const ran = new Set(areas.map((a) => `${a.app}|${a.area}`));
function publishedTotals(agent) {
  const rows = published.filter((r) => r.Agent === agent && ran.has(`${r.App}|${r.Area}`));
  const correct = rows.reduce((s, r) => s + num(r.Correct), 0);
  const incorrect = rows.reduce((s, r) => s + num(r.Incorrect), 0);
  const cost = rows.reduce((s, r) => s + num(r['Avg cost/run']), 0);
  return { rows, correct, incorrect, cost, precision: precisionOf(correct, incorrect) };
}
const mo = publishedTotals('Mo');
const codexE2e = publishedTotals('Codex (gpt-6.1-sol, medium, e2e)');
const codexMcp = publishedTotals('Codex (gpt-6.1-sol, medium, playwright MCP)');
const missing = areas.filter((a) => !mo.rows.some((r) => r.App === a.app && r.Area === a.area));
if (missing.length) {
  console.error(`No published Mo row for: ${missing.map((a) => a.fixture).join(', ')}`);
  process.exit(1);
}

const correct = areas.reduce((s, a) => s + a.correct, 0);
const incorrect = areas.reduce((s, a) => s + a.incorrect, 0);
const groundTruth = areas.reduce((s, a) => s + a.groundTruth, 0);
const cost = areas.reduce((s, a) => s + a.cost, 0);
const precision = precisionOf(correct, incorrect);
const runsPerArea = Math.min(...areas.map((a) => a.runs));
const full = areas.length === 20;

const beat = correct > mo.correct && precision >= mo.precision;
const headline = beat
  ? `more matched bugs than Mo, at equal or better precision`
  : `${correct.toFixed(1)} matched bugs at ${pct(precision)}% precision`;

const row = (t) =>
  `${t.correct.toFixed(1)} | ${pct(t.correct / groundTruth)}% | ${pct(t.precision)}% | ${t.incorrect.toFixed(1)} | $${usd(t.cost)} | $${usd(t.correct ? t.cost / t.correct : 0)}`;
const perArea = areas
  .map((a) => {
    const m = mo.rows.find((r) => r.App === a.app && r.Area === a.area);
    return `| ${a.app} | ${a.area} | ${a.correct.toFixed(1)} | ${pct(precisionOf(a.correct, a.incorrect))}% | ${num(m.Correct).toFixed(1)} | ${pct(precisionOf(num(m.Correct), num(m.Incorrect)))}% |`;
  })
  .join('\n');

const notes = [
  full ? null : `This run covers ${areas.length} of the 20 areas; every row above is for those ${areas.length} areas only.`,
  areas.every((a) => a.costComplete) ? null : 'Some runs reported incomplete cost, so the cost shown is a lower bound.',
].filter(Boolean);

const fill = {
  headline,
  scope: full ? 'the 1,396 human-labeled bugs' : `the ${groundTruth} human-labeled bugs in ${areas.length} of its 20 product areas`,
  areas: String(areas.length),
  ground_truth: String(groundTruth),
  model: args.model,
  runs: String(runsPerArea),
  run_date: args.date,
  correct: correct.toFixed(1),
  incorrect: incorrect.toFixed(1),
  precision: pct(precision),
  recall: pct(correct / groundTruth),
  cost_pass: usd(cost),
  cost_per_bug: usd(correct ? cost / correct : 0),
  qa_army_row: `${correct.toFixed(1)} | ${pct(correct / groundTruth)}% | ${pct(precision)}% | ${incorrect.toFixed(1)} | $${usd(cost)} | $${usd(correct ? cost / correct : 0)}`,
  mo_row: row(mo),
  codex_e2e_row: row(codexE2e),
  codex_mcp_row: row(codexMcp),
  mo_correct: mo.correct.toFixed(1),
  mo_precision: pct(mo.precision),
  per_area_rows: perArea,
  other_differences: notes.length ? notes.join(' ') : 'None beyond the two above.',
  artifact_link: args.artifact,
  max_usd: args['max-usd'],
};

let text = readFileSync(args.template, 'utf8').replace(/^<!--[\s\S]*?-->\n\n/, '');
text = text.replace(/\{([a-z0-9_]+)\}/g, (match, key) => (key in fill ? fill[key] : match));
const left = text.match(/\{[a-z0-9_]+\}/g);
if (left) {
  console.error(`Unfilled placeholders: ${[...new Set(left)].join(', ')}`);
  process.exit(1);
}
if (args.out) writeFileSync(args.out, text);
else process.stdout.write(text);
