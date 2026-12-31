// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  attemptCostUsd,
  parsePrices,
  pickWinners,
  quantile,
  renderMarkdown,
  summarizeFromTallies,
  summarizeReliability,
} from "../reliability-summarize.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function rec(caseId, variant, repeat, outcome, verdict, extra = {}) {
  return {
    model: "m",
    case: caseId,
    variant,
    repeat,
    outcome,
    verdict,
    durationMs: 10_000,
    tokens: 1000,
    inputTokens: 900,
    outputTokens: 100,
    cacheReadTokens: 800,
    cacheWriteTokens: 0,
    ...extra,
  };
}

test("pickWinners keeps the first valid try and counts infra failures", () => {
  const records = [
    rec("a", "clean", 0, "invalid", "NONE"),
    rec("a", "clean", 0, "correct", "PASS"),
    rec("a", "clean", 1, "correct", "PASS"),
  ];
  const { winners, invalidTries, retriedAttempts, totalTries } = pickWinners(records);
  assert.equal(winners.length, 2);
  assert.ok(winners.every((w) => w.outcome === "correct"));
  assert.equal(invalidTries, 1);
  assert.equal(retriedAttempts, 1);
  assert.equal(totalTries, 3);
});

test("pass^k, flake rate and false alarms follow their definitions", () => {
  const records = [];
  // Steady right: 3/3 PASS.
  for (let r = 0; r < 3; r++) records.push(rec("a", "clean", r, "correct", "PASS"));
  // Flaky: FAIL, FAIL, PASS on buggy (one missed bug).
  records.push(rec("a", "buggy", 0, "correct", "FAIL"), rec("a", "buggy", 1, "correct", "FAIL"));
  records.push(rec("a", "buggy", 2, "false_pass", "PASS"));
  // Steady wrong: 3/3 false alarms on decoy. Not flaky: same verdict every time.
  for (let r = 0; r < 3; r++) records.push(rec("a", "decoy", r, "false_fail", "FAIL"));

  const s = summarizeReliability(records, { k: 3 });
  assert.equal(s.cells.complete, 3);
  assert.equal(s.cells.allCorrect, 1);
  assert.equal(s.cells.flaky, 1);
  assert.equal(s.cells.alwaysWrong, 1);
  assert.equal(s.passHatK.value, round(1 / 3));
  assert.equal(s.passAt1.value, round(5 / 9));
  assert.equal(s.flakeRate.value, round(1 / 3));
  assert.equal(s.falseAlarmRate.value, 0.5);
  assert.equal(s.missedBugRate.value, round(1 / 3));
  // pass^1 equals pass@1 averaged per cell; pass^3 equals the all-correct share.
  assert.equal(s.passHatCurve[0].value, round((1 + 2 / 3 + 0) / 3));
  assert.equal(s.passHatCurve[2].value, round(1 / 3));
  assert.equal(s.suiteRuns.count, 3);
  assert.equal(s.perAttempt.timeSec.p50, 10);
});

test("incomplete cells are left out of pass^k", () => {
  const records = [rec("a", "clean", 0, "correct", "PASS"), rec("a", "clean", 1, "correct", "PASS")];
  const s = summarizeReliability(records, { k: 3 });
  assert.equal(s.cells.complete, 0);
  assert.equal(s.passHatK.value, null);
});

test("cost uses the cache split, and falls back to a lower bound on old ledgers", () => {
  const prices = parsePrices("2,10,0.1,2.5");
  const r = rec("a", "clean", 0, "correct", "PASS", { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 800_000, cacheWriteTokens: 100_000 });
  // 100k uncached x $2 + 800k x $0.1 + 100k x $2.5 + 100k out x $10 = 0.2 + 0.08 + 0.25 + 1.0
  assert.equal(Number(attemptCostUsd(r, prices).toFixed(4)), 1.53);
  const old = { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 900_000 };
  assert.equal(Number(attemptCostUsd(old, prices).toFixed(4)), 0.29);
  assert.equal(attemptCostUsd({ costUsd: null }, null), null);
  assert.throws(() => parsePrices("x"));
});

test("quantile picks the nearest-rank value", () => {
  assert.equal(quantile([5, 1, 3, 2, 4], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(quantile([], 0.5), null);
});

test("retrospective from the recorded e2e-bench results is self-consistent", () => {
  const doc = JSON.parse(readFileSync(resolve(HERE, "../e2e-bench.results.json"), "utf8"));
  const retro = summarizeFromTallies(doc);
  const K = doc.setup.attemptsPerVariant;
  assert.equal(retro.repeats, K);
  assert.equal(retro.cells.total, doc.cases.length * 3);
  assert.equal(retro.cells.allCorrect + retro.cells.mixed + retro.cells.alwaysWrong, retro.cells.complete);
  // pass^K over all variants must agree with the published per-variant counts.
  const allCorrect = doc.cases.flatMap((c) => [c.buggy, c.clean, c.decoy]).filter((t) => t.correct === t.attempts).length;
  assert.equal(retro.cells.allCorrect, allCorrect);
  assert.equal(retro.passHatCurve.at(-1).value, retro.passHatK.value);
  assert.match(renderMarkdown(null, retro), /Retrospective/);
});

function round(n) {
  return Math.round(n * 10_000) / 10_000;
}
