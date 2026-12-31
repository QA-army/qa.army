#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Reliability summary for repeated runs of the same e2e-bench suite.
//
// Reads the per-attempt JSONL ledger written by `bench/e2e-bench-local.mjs --attempts-log ...`
// (one line per attempt, retries included) and reports how consistent QA.army is when the exact
// same suite runs again and again: pass^k, flake rate, no-verdict rate, infra failures, time and cost.
//
// Definitions (a "cell" is one case on one app variant, e.g. `deal-amount` on `buggy`):
// - correct:    the attempt gave the right verdict with evidence (upstream outcome "correct").
// - pass@1:     correct attempts / scored attempts.
// - pass^k:     cells whose k attempts were all correct / cells. This is the upstream e2e-bench
//               rule ("a variant earns credit only if all attempts are correct") at k repeats.
// - pass^j:     unbiased estimate for j <= k: mean over cells of C(c, j) / C(n, j).
// - flaky cell: a cell whose attempts did not all return the same verdict (PASS / FAIL / none).
// - invalid:    the harness or model provider failed (upstream outcome "invalid"); rerun, never scored.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const Z = 1.96;
const round = (n, d = 4) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

export function wilson(correct, attempts) {
  if (!attempts) return { value: null, ci95: [0, 1] };
  const p = correct / attempts;
  const denom = 1 + (Z * Z) / attempts;
  const center = (p + (Z * Z) / (2 * attempts)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / attempts + (Z * Z) / (4 * attempts * attempts))) / denom;
  return { value: round(p), ci95: [round(Math.max(0, center - half)), round(Math.min(1, center + half))] };
}

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

export function quantile(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1));
  return s[idx];
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Keeps one record per (model, case, variant, repeat): the first valid try, else the last try. */
export function pickWinners(records) {
  const byKey = new Map();
  for (const r of records) {
    const k = `${r.model}:${r.case}:${r.variant}:r${r.repeat}`;
    const list = byKey.get(k) ?? [];
    list.push(r);
    byKey.set(k, list);
  }
  const winners = [];
  let retriedAttempts = 0;
  let invalidTries = 0;
  for (const tries of byKey.values()) {
    invalidTries += tries.filter((t) => t.outcome === "invalid").length;
    if (tries.length > 1) retriedAttempts += 1;
    winners.push(tries.find((t) => t.outcome !== "invalid") ?? tries.at(-1));
  }
  return { winners, retriedAttempts, invalidTries, totalTries: records.length };
}

/** Cost in USD from token counts and a price table in USD per million tokens. */
export function attemptCostUsd(r, prices) {
  if (!prices) return typeof r.costUsd === "number" ? r.costUsd : null;
  const input = r.inputTokens ?? 0;
  const output = r.outputTokens ?? 0;
  let cacheRead = r.cacheReadTokens;
  let cacheWrite = r.cacheWriteTokens;
  if (cacheRead === undefined && cacheWrite === undefined) {
    // Older ledgers only kept the combined count; treat it all as cache reads (a lower bound).
    cacheRead = r.cachedTokens ?? 0;
    cacheWrite = 0;
  }
  cacheRead ??= 0;
  cacheWrite ??= 0;
  const uncached = Math.max(0, input - cacheRead - cacheWrite);
  return (
    (uncached * prices.input + cacheRead * prices.cacheRead + cacheWrite * prices.cacheWrite + output * prices.output) /
    1e6
  );
}

export function parsePrices(raw) {
  if (!raw) return null;
  const [input, output, cacheRead, cacheWrite] = raw.split(",").map((s) => Number(s.trim()));
  if (![input, output].every(Number.isFinite)) {
    throw new Error(`--prices expects "input,output[,cacheRead[,cacheWrite]]" in USD per million tokens, got "${raw}"`);
  }
  return {
    input,
    output,
    cacheRead: Number.isFinite(cacheRead) ? cacheRead : input,
    cacheWrite: Number.isFinite(cacheWrite) ? cacheWrite : input,
  };
}

export function summarizeReliability(records, { k, prices = null, label = null } = {}) {
  const { winners, retriedAttempts, invalidTries, totalTries } = pickWinners(records);
  const repeatsSeen = winners.length ? Math.max(...winners.map((r) => r.repeat)) + 1 : 0;
  const K = k ?? repeatsSeen;
  const models = [...new Set(winners.map((r) => r.model))];
  if (models.length > 1) throw new Error(`One model per summary; ledger has ${models.join(", ")}`);

  const scored = winners.filter((r) => r.outcome !== "invalid");
  const invalid = winners.filter((r) => r.outcome === "invalid");

  const cells = new Map();
  for (const r of scored) {
    const key = `${r.case}:${r.variant}`;
    const cell = cells.get(key) ?? { case: r.case, variant: r.variant, attempts: [] };
    cell.attempts.push(r);
    cells.set(key, cell);
  }

  const cellRows = [...cells.values()]
    .map((c) => {
      const n = c.attempts.length;
      const correct = c.attempts.filter((a) => a.outcome === "correct").length;
      const verdicts = c.attempts.map((a) => a.verdict ?? "NONE");
      const outcomes = {};
      for (const a of c.attempts) outcomes[a.outcome] = (outcomes[a.outcome] ?? 0) + 1;
      return {
        case: c.case,
        variant: c.variant,
        attempts: n,
        complete: n === K,
        correct,
        allCorrect: n === K && correct === n,
        flaky: new Set(verdicts).size > 1,
        verdicts: {
          PASS: verdicts.filter((v) => v === "PASS").length,
          FAIL: verdicts.filter((v) => v === "FAIL").length,
          NONE: verdicts.filter((v) => v !== "PASS" && v !== "FAIL").length,
        },
        outcomes,
      };
    })
    .sort((a, b) => a.case.localeCompare(b.case) || a.variant.localeCompare(b.variant));

  const complete = cellRows.filter((c) => c.complete);
  const passHatCurve = [];
  for (let j = 1; j <= K; j++) {
    const vals = complete.map((c) => choose(c.correct, j) / choose(c.attempts, j));
    passHatCurve.push({ j, value: round(mean(vals)) });
  }

  const byVariant = {};
  for (const v of ["buggy", "clean", "decoy"]) {
    const rs = scored.filter((r) => r.variant === v);
    const cs = complete.filter((c) => c.variant === v);
    byVariant[v] = {
      attempts: rs.length,
      passAt1: wilson(rs.filter((r) => r.outcome === "correct").length, rs.length),
      passHatK: wilson(cs.filter((c) => c.allCorrect).length, cs.length),
      flakyCells: cs.filter((c) => c.flaky).length,
      cells: cs.length,
    };
  }

  const known = scored.filter((r) => r.variant !== "buggy");
  const durations = scored.map((r) => r.durationMs).filter((x) => typeof x === "number");
  const costs = scored.map((r) => attemptCostUsd(r, prices)).filter((x) => typeof x === "number");

  // One "suite run" = every case and variant at one repeat index.
  const suiteRuns = [];
  for (let rep = 0; rep < K; rep++) {
    const rs = scored.filter((r) => r.repeat === rep);
    if (!rs.length) continue;
    const runCosts = rs.map((r) => attemptCostUsd(r, prices)).filter((x) => typeof x === "number");
    suiteRuns.push({
      repeat: rep,
      attempts: rs.length,
      correct: rs.filter((r) => r.outcome === "correct").length,
      accuracy: round(rs.filter((r) => r.outcome === "correct").length / rs.length),
      serialTimeSec: round(rs.reduce((s, r) => s + (r.durationMs ?? 0), 0) / 1000, 1),
      costUsd: runCosts.length === rs.length ? round(runCosts.reduce((a, b) => a + b, 0), 2) : null,
    });
  }
  const accs = suiteRuns.map((s) => s.accuracy);

  return {
    schema: "qa.reliability-results.v1",
    label,
    model: models[0] ?? null,
    repeats: K,
    attempts: {
      scored: scored.length,
      invalidAfterRetries: invalid.length,
      totalTries,
      invalidTries,
      retriedAttempts,
      infraFailureRate: totalTries ? round(invalidTries / totalTries) : null,
    },
    cells: {
      total: cellRows.length,
      complete: complete.length,
      allCorrect: complete.filter((c) => c.allCorrect).length,
      flaky: complete.filter((c) => c.flaky).length,
      alwaysWrong: complete.filter((c) => c.correct === 0).length,
    },
    passAt1: wilson(scored.filter((r) => r.outcome === "correct").length, scored.length),
    passHatK: wilson(complete.filter((c) => c.allCorrect).length, complete.length),
    passHatCurve,
    flakeRate: wilson(complete.filter((c) => c.flaky).length, complete.length),
    noVerdictRate: wilson(scored.filter((r) => r.outcome === "no_verdict").length, scored.length),
    falseAlarmRate: wilson(known.filter((r) => r.outcome === "false_fail").length, known.length),
    missedBugRate: wilson(
      scored.filter((r) => r.variant === "buggy" && r.outcome === "false_pass").length,
      scored.filter((r) => r.variant === "buggy").length,
    ),
    byVariant,
    perAttempt: {
      timeSec: {
        mean: round(mean(durations) / 1000, 1),
        p50: round(quantile(durations, 0.5) / 1000, 1),
        p95: round(quantile(durations, 0.95) / 1000, 1),
        max: round(quantile(durations, 1) / 1000, 1),
      },
      tokens: round(mean(scored.map((r) => r.tokens ?? 0)), 0),
      steps: round(mean(scored.map((r) => r.steps ?? 0)), 1),
      costUsd: costs.length ? round(mean(costs), 4) : null,
      costSource: prices ? "token counts x --prices" : costs.length ? "e2e estimatedCostUsd" : "unavailable",
    },
    suiteRuns: {
      count: suiteRuns.length,
      accuracy: { mean: round(mean(accs)), min: round(Math.min(...accs)), max: round(Math.max(...accs)) },
      serialTimeSec: round(mean(suiteRuns.map((s) => s.serialTimeSec)), 1),
      costUsd: suiteRuns.every((s) => s.costUsd !== null) ? round(mean(suiteRuns.map((s) => s.costUsd)), 2) : null,
      runs: suiteRuns,
    },
    prices,
    cellRows,
  };
}

/** k-repeat view from an existing e2e-bench results file, which keeps per-cell correct counts only. */
export function summarizeFromTallies(resultsDoc) {
  const K = resultsDoc.setup.attemptsPerVariant;
  const rows = [];
  for (const c of resultsDoc.cases) {
    for (const v of ["buggy", "clean", "decoy"]) {
      const t = c[v];
      rows.push({ case: c.id, variant: v, attempts: t.attempts, correct: t.correct });
    }
  }
  const complete = rows.filter((r) => r.attempts === K);
  const passHatCurve = [];
  for (let j = 1; j <= K; j++) {
    passHatCurve.push({ j, value: round(mean(complete.map((c) => choose(c.correct, j) / choose(c.attempts, j)))) });
  }
  const mixed = complete.filter((c) => c.correct > 0 && c.correct < c.attempts);
  return {
    schema: "qa.reliability-retrospective.v1",
    source: { recordedAt: resultsDoc.recordedAt, model: resultsDoc.model, upstream: resultsDoc.upstream },
    repeats: K,
    cells: {
      total: rows.length,
      complete: complete.length,
      allCorrect: complete.filter((c) => c.correct === c.attempts).length,
      mixed: mixed.length,
      alwaysWrong: complete.filter((c) => c.correct === 0).length,
    },
    passAt1: wilson(
      complete.reduce((s, c) => s + c.correct, 0),
      complete.reduce((s, c) => s + c.attempts, 0),
    ),
    passHatK: wilson(complete.filter((c) => c.correct === c.attempts).length, complete.length),
    passHatCurve,
    // Tallies keep correct counts, not verdicts, so this counts cells with mixed right/wrong results.
    // That is a lower bound on verdict flakiness (a cell can flip between no verdict and a wrong verdict).
    mixedResultRate: wilson(mixed.length, complete.length),
    mixedCells: mixed.map((c) => `${c.case}:${c.variant} ${c.correct}/${c.attempts}`),
    perAttempt: resultsDoc.summary.perAttempt,
  };
}

const pct = (x) => (x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`);
const ci = (r) => `[${pct(r.ci95[0])}, ${pct(r.ci95[1])}]`;

export function renderMarkdown(s, retro) {
  const lines = [];
  lines.push("<!-- Generated by `node bench/reliability-summarize.mjs`. Do not edit by hand. -->", "");
  lines.push("# QA.army Reliability Benchmark (`e2e-bench` dashboard, repeated)", "");
  if (s) {
    lines.push(
      `Same suite, same app, run **${s.repeats}** times with **${s.model}**: ${s.attempts.scored} scored attempts across ${s.cells.complete} case variants.`,
      "",
      "| Metric | Value | 95% CI |",
      "| :--- | ---: | ---: |",
      `| **pass^${s.repeats}** (variant right on every repeat) | **${pct(s.passHatK.value)}** | ${ci(s.passHatK)} |`,
      `| pass@1 (single attempt right) | ${pct(s.passAt1.value)} | ${ci(s.passAt1)} |`,
      `| Flake rate (variants whose verdict changed between repeats) | ${pct(s.flakeRate.value)} | ${ci(s.flakeRate)} |`,
      `| False alarms on a working app (clean + decoy) | ${pct(s.falseAlarmRate.value)} | ${ci(s.falseAlarmRate)} |`,
      `| Missed bugs (buggy) | ${pct(s.missedBugRate.value)} | ${ci(s.missedBugRate)} |`,
      `| No verdict | ${pct(s.noVerdictRate.value)} | ${ci(s.noVerdictRate)} |`,
      `| Infra failures (harness or provider, retried) | ${pct(s.attempts.infraFailureRate)} | ${s.attempts.invalidTries} of ${s.attempts.totalTries} tries |`,
      "",
      "| Per attempt | Mean | p50 | p95 | Tokens | Cost |",
      "| :--- | ---: | ---: | ---: | ---: | ---: |",
      `| Time | ${s.perAttempt.timeSec.mean} s | ${s.perAttempt.timeSec.p50} s | ${s.perAttempt.timeSec.p95} s | ${s.perAttempt.tokens} | ${s.perAttempt.costUsd === null ? "n/a" : `$${s.perAttempt.costUsd.toFixed(3)}`} |`,
      "",
      `One full suite run (${s.suiteRuns.runs[0]?.attempts ?? 0} attempts): accuracy ${pct(s.suiteRuns.accuracy.min)} to ${pct(s.suiteRuns.accuracy.max)} across ${s.suiteRuns.count} runs (mean ${pct(s.suiteRuns.accuracy.mean)}), ${s.suiteRuns.serialTimeSec} s serial time, ${s.suiteRuns.costUsd === null ? "cost n/a" : `$${s.suiteRuns.costUsd.toFixed(2)}`} per run. Cost source: ${s.perAttempt.costSource}.`,
      "",
      "## pass^j curve",
      "",
      "| j | " + s.passHatCurve.map((p) => p.j).join(" | ") + " |",
      "| :--- |" + s.passHatCurve.map(() => " ---: |").join(""),
      "| pass^j | " + s.passHatCurve.map((p) => pct(p.value)).join(" | ") + " |",
      "",
      "## Case variants",
      "",
      "| Case | Variant | Right | PASS | FAIL | None | Flaky |",
      "| :--- | :--- | ---: | ---: | ---: | ---: | :---: |",
      ...s.cellRows.map(
        (c) =>
          `| \`${c.case}\` | ${c.variant} | ${c.correct}/${c.attempts} | ${c.verdicts.PASS} | ${c.verdicts.FAIL} | ${c.verdicts.NONE} | ${c.flaky ? "yes" : ""} |`,
      ),
      "",
    );
  }
  if (retro) {
    lines.push(
      `## Retrospective: k=${retro.repeats} from the recorded run of ${retro.source.recordedAt.slice(0, 10)}`,
      "",
      `Derived from the per-case counts in \`bench/e2e-bench.results.json\` (${retro.source.model.id}, ${retro.cells.complete} case variants x ${retro.repeats} repeats). No new runs.`,
      "",
      "| Metric | Value | 95% CI |",
      "| :--- | ---: | ---: |",
      `| pass^${retro.repeats} | ${pct(retro.passHatK.value)} | ${ci(retro.passHatK)} |`,
      `| pass@1 | ${pct(retro.passAt1.value)} | ${ci(retro.passAt1)} |`,
      `| Variants with mixed right/wrong results | ${pct(retro.mixedResultRate.value)} | ${ci(retro.mixedResultRate)} |`,
      `| Variants always wrong | ${retro.cells.alwaysWrong} of ${retro.cells.complete} | |`,
      "",
      `Mixed: ${retro.mixedCells.map((m) => `\`${m}\``).join(", ") || "none"}. Mean time per attempt ${retro.perAttempt.timeSec} s, ${retro.perAttempt.tokens} tokens; cost was not recorded.`,
      "",
    );
  }
  lines.push(
    "## Reproduce",
    "",
    "```sh",
    "# 1. Run the suite k times (resumable; every try is appended to the ledger)",
    "node bench/e2e-bench-local.mjs --provider <openai|google|amazon-bedrock> --model <id> --repeats 10 \\",
    "  --attempts-log bench/results/reliability/attempts.jsonl --out bench/results/reliability/e2e-bench.json",
    "# 2. Summarize (prices in USD per million tokens: input,output,cacheRead,cacheWrite)",
    "node bench/reliability-summarize.mjs --attempts bench/results/reliability/attempts.jsonl --k 10 \\",
    "  --prices 2,10,0.1,2.5 --tallies bench/e2e-bench.results.json",
    "```",
    "",
  );
  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      attempts: { type: "string", multiple: true },
      k: { type: "string" },
      prices: { type: "string" },
      label: { type: "string" },
      tallies: { type: "string" },
      out: { type: "string", default: "bench/results/reliability.json" },
      md: { type: "string", default: "bench/RELIABILITY_BENCH.md" },
    },
  });
  if (!values.attempts?.length && !values.tallies) {
    throw new Error("Pass --attempts <ledger.jsonl> and/or --tallies <e2e-bench.results.json>.");
  }
  let summary = null;
  if (values.attempts?.length) {
    const records = values.attempts.flatMap((p) =>
      readFileSync(resolve(p), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    );
    summary = summarizeReliability(records, {
      k: values.k ? Number(values.k) : undefined,
      prices: parsePrices(values.prices),
      label: values.label ?? null,
    });
  }
  const retro = values.tallies ? summarizeFromTallies(JSON.parse(readFileSync(resolve(values.tallies), "utf8"))) : null;
  const doc = { generatedAt: new Date().toISOString(), summary, retrospective: retro };
  for (const [p, body] of [
    [values.out, `${JSON.stringify(doc, null, 2)}\n`],
    [values.md, renderMarkdown(summary, retro)],
  ]) {
    mkdirSync(dirname(resolve(p)), { recursive: true });
    writeFileSync(resolve(p), body);
  }
  const head = summary
    ? `pass^${summary.repeats}=${pct(summary.passHatK.value)} pass@1=${pct(summary.passAt1.value)} flake=${pct(summary.flakeRate.value)}`
    : `retrospective pass^${retro.repeats}=${pct(retro.passHatK.value)} mixed=${pct(retro.mixedResultRate.value)}`;
  console.log(`Wrote ${values.out} and ${values.md}: ${head}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
