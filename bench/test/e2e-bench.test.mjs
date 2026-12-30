// SPDX-License-Identifier: AGPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertSafeBedrockRun, parseBedrockEndpoints } from "../e2e-bench-local.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(BENCH_DIR, "..");

const Z = 1.96;
const round4 = (v) => Math.round(v * 10_000) / 10_000;

function wilson(correct, attempts) {
  const p = correct / attempts;
  const denom = 1 + (Z * Z) / attempts;
  const center = (p + (Z * Z) / (2 * attempts)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / attempts + (Z * Z) / (4 * attempts * attempts))) / denom;
  return {
    value: round4(p),
    ci95: [round4(Math.max(0, center - half)), round4(Math.min(1, center + half))],
  };
}

function balancedAccuracy(buggy, noBug, weights) {
  const tpr = buggy.correct / buggy.attempts;
  const tnr = noBug.correct / noBug.attempts;
  const value = (tpr + tnr) / 2;
  const half = Math.sqrt((Math.log(2 / 0.05) * weights.reduce((sum, w) => sum + w * w, 0)) / 2);
  return {
    value: round4(value),
    ci95: [round4(Math.max(0, value - half)), round4(Math.min(1, value + half))],
  };
}

test("e2e-bench.results.json contains complete 90-attempt dashboard results with exact Hoeffding/Wilson stats", () => {
  const resultsPath = join(BENCH_DIR, "e2e-bench.results.json");
  assert.equal(existsSync(resultsPath), true, "bench/e2e-bench.results.json must exist");
  const doc = JSON.parse(readFileSync(resultsPath, "utf8"));

  assert.equal(doc.schema, "qa.e2e-bench-results.v1");
  assert.equal(doc.upstream.repo, "https://github.com/e2e-inc/e2e-bench");
  assert.equal(doc.upstream.commit, "e12f20bca512506fd98b00b8850e8e799e36f174");
  assert.equal(doc.upstream.track, "dashboard");
  assert.equal(doc.setup.attemptsPerVariant, 3);
  assert.equal(doc.setup.scoreIntervalMethod, "hoeffding-case");
  assert.equal(doc.cases.length, 10);

  for (const c of doc.cases) {
    assert.equal(c.buggy.attempts, 3, `${c.id} buggy attempts`);
    assert.equal(c.clean.attempts, 3, `${c.id} clean attempts`);
    assert.equal(c.decoy.attempts, 3, `${c.id} decoy attempts`);
  }

  assert.equal(doc.summary.attempts.total, 90);
  assert.equal(doc.summary.attempts.buggy, 30);
  assert.equal(doc.summary.attempts.clean, 30);
  assert.equal(doc.summary.attempts.decoy, 30);

  const tallyVariant = (key) => {
    const passing = doc.cases.filter((c) => c[key].correct === 3).length;
    return { correct: passing, attempts: doc.cases.length };
  };
  const buggy = tallyVariant("buggy");
  const clean = tallyVariant("clean");
  const decoy = tallyVariant("decoy");
  const noBug = { correct: clean.correct + decoy.correct, attempts: clean.attempts + decoy.attempts };
  const weights = doc.cases.map(() => 0.5 / buggy.attempts + (0.5 * 2) / noBug.attempts);

  assert.deepEqual(doc.summary.score, balancedAccuracy(buggy, noBug, weights));
  assert.deepEqual(doc.summary.bugsCaught, wilson(buggy.correct, buggy.attempts));
  assert.deepEqual(doc.summary.cleanPassed, wilson(clean.correct, clean.attempts));
  assert.deepEqual(doc.summary.decoysPassed, wilson(decoy.correct, decoy.attempts));

  const badge = JSON.parse(readFileSync(join(BENCH_DIR, "e2e-bench.badge.json"), "utf8"));
  assert.equal(badge.schemaVersion, 1);
  assert.equal(badge.label, "e2e bench");
  assert.equal(badge.message, `${(doc.summary.score.value * 100).toFixed(1)}% (dashboard)`);
  assert.equal(badge.color, "ca8a04");
});

test("e2e-bench generated badge, report, README, and bench/README are in sync", () => {
  execFileSync(process.execPath, [join(BENCH_DIR, "e2e-bench-summarize.mjs"), "--check"], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
});

test("published e2e-bench files contain zero workstation paths, AWS account IDs, secrets, or canary GUID", () => {
  const benchFiles = readdirSync(BENCH_DIR)
    .filter((name) => name.startsWith("e2e-bench") || name === "E2E_BENCH.md" || name === "README.md")
    .map((name) => join(BENCH_DIR, name));
  const filesToScan = [...benchFiles, join(REPO_ROOT, "README.md")];

  const canaryGuid = ["4926c532", "1f9b", "49c7", "9979", "9bbe35cd0dd3"].join("-");
  const forbiddenPatterns = [
    /\/Users\//,
    /\/home\/[a-z0-9_-]+/i,
    /\b\d{12}\b/,
    /AKIA[0-9A-Z]{16}/,
    /sk-[A-Za-z0-9_-]{20,}/,
    new RegExp(canaryGuid, "i"),
  ];

  for (const filePath of filesToScan) {
    const content = readFileSync(filePath, "utf8");
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden pattern ${pattern} matched in ${filePath}`,
      );
    }
  }
});

test("assertSafeBedrockRun blocks AWS root credentials and multi-region fan-out by default", () => {
  const singleRegion = parseBedrockEndpoints(undefined, "us-west-2", "us.anthropic.claude-sonnet-4-6");
  const multiRegion = parseBedrockEndpoints(
    "us-west-2:us.anthropic.claude-opus-4-6-v1,us-east-1:us.anthropic.claude-opus-4-6-v1",
    "us-west-2",
    "us.anthropic.claude-opus-4-6-v1",
  );

  assert.throws(
    () =>
      assertSafeBedrockRun({
        provider: "amazon-bedrock",
        endpoints: singleRegion,
        callerArn: "arn:aws:iam::example-acct:root",
      }),
    /Refusing to run Amazon Bedrock benchmarks using AWS root credentials/,
  );

  assert.doesNotThrow(() =>
    assertSafeBedrockRun({
      provider: "amazon-bedrock",
      endpoints: singleRegion,
      callerArn: "arn:aws:iam::example-acct:root",
      allowAwsRoot: true,
    }),
  );

  assert.doesNotThrow(() =>
    assertSafeBedrockRun({
      provider: "amazon-bedrock",
      endpoints: singleRegion,
      callerArn: "arn:aws:sts::example-acct:assumed-role/bench-runner/session",
    }),
  );

  assert.throws(
    () =>
      assertSafeBedrockRun({
        provider: "amazon-bedrock",
        endpoints: multiRegion,
        callerArn: "arn:aws:iam::example-acct:user/bench-runner",
      }),
    /Refusing to fan out Amazon Bedrock calls across multiple regions/,
  );

  assert.doesNotThrow(() =>
    assertSafeBedrockRun({
      provider: "amazon-bedrock",
      endpoints: multiRegion,
      callerArn: "arn:aws:iam::example-acct:user/bench-runner",
      allowMultiRegion: true,
    }),
  );

  assert.doesNotThrow(() =>
    assertSafeBedrockRun({
      provider: "openai",
      endpoints: multiRegion,
      callerArn: "arn:aws:iam::example-acct:root",
    }),
  );
});
