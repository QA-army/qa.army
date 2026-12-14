import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareScorecards, renderScorecardMarkdown, runAllBenchmarks } from "../runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

test("qa-bench produces reproducible scorecards across e2e-vanilla, vostride-agent-qa, and qa-army-adr007", () => {
  const report = runAllBenchmarks({ parallelCustomers: 100, runsPerCustomer: 50 });
  assert.equal(report.schema, "qa.bench-report.v1");
  assert.equal(report.scenarioCount, 12);
  const byId = Object.fromEntries(report.results.map((r) => [r.harness, r]));

  // QA.army ADR-007 achieves 1.0 F1 (AppMap frontier + Multi-Persona + Scout + ASSERTION_FAILED repro filter),
  // strict session-start/end Memory contract + secret scrubbing, 100% repeat-run LLM token savings via .e2e/cache/,
  // and single-wave 5,000-slot execution with ODR closure verification.
  assert.equal(byId["qa-army-adr007"].bugDetection.f1, 1);
  assert.equal(byId["qa-army-adr007"].bugDetection.fp, 0);
  assert.equal(byId["qa-army-adr007"].repeatRunEfficiency.repeatModelCalls, 0);
  assert.equal(byId["qa-army-adr007"].repeatRunEfficiency.tokenSavingsPercent, 100);
  assert.equal(byId["qa-army-adr007"].scale5000Burst.wavesRequired, 1);
  assert.equal(byId["qa-army-adr007"].scale5000Burst.odrClosureVerified, true);
  assert.equal(byId["qa-army-adr007"].memoryContract.sessionStartPinnedRead, true);
  assert.equal(byId["qa-army-adr007"].memoryContract.sessionEndReceiptRequired, true);
  assert.equal(byId["qa-army-adr007"].memoryContract.secretScrubEnforced, true);
  assert.deepEqual(Object.keys(byId["qa-army-adr007"].surfaces).sort(), ["android", "api", "ios", "web"]);
  assert.ok(
    byId["qa-army-adr007"].scale5000Burst.estimatedP95WallClockSeconds <
      byId["vostride-agent-qa"].scale5000Burst.estimatedP95WallClockSeconds,
  );
  assert.ok(byId["qa-army-adr007"].bugDetection.f1 > byId["e2e-vanilla"].bugDetection.f1);
  assert.ok(byId["qa-army-adr007"].bugDetection.f1 > byId["vostride-agent-qa"].bugDetection.f1);
});

test("qa-bench paired A/B comparator and markdown scorecard renderer work deterministically", () => {
  const report = runAllBenchmarks({ parallelCustomers: 100, runsPerCustomer: 50 });
  const degraded = structuredClone(report);
  degraded.results[2].bugDetection.f1 = 0.75;
  degraded.results[2].bugDetection.fp = 1;

  const comparison = compareScorecards(degraded, report);
  assert.equal(comparison.schema, "qa.bench-comparison.v1");
  const adrDelta = comparison.rows.find((r) => r.harness === "qa-army-adr007");
  assert.equal(adrDelta.verdict, "improved");
  assert.equal(adrDelta.f1Delta, 0.25);
  assert.equal(adrDelta.fpDelta, -1);

  const md = renderScorecardMarkdown(report, comparison);
  assert.match(md, /# qa-bench Scorecard/);
  assert.match(md, /qa-army-adr007/);
  assert.match(md, /Pinned \+ Receipt \+ Scrub/);
  assert.match(md, /## Paired A\/B Delta/);
});

test("apply-profile.sh validates and activates all 4 Soldier offering profiles from the single Golden Base layout", () => {
  for (const [tier, expectedParallel] of [
    ["free", 2],
    ["starter", 5],
    ["pro", 25],
    ["dedicated", 50],
  ]) {
    const out = mkdtempSync(join(tmpdir(), `qa-profile-${tier}-`));
    try {
      execFileSync("bash", [join(REPO_ROOT, "infra/soldier/apply-profile.sh"), tier, out], {
        stdio: "pipe",
      });
      const active = JSON.parse(readFileSync(join(out, "active-profile.json"), "utf8"));
      assert.equal(active.tier, tier);
      assert.equal(active.limits.maxParallelRuns, expectedParallel);
      assert.equal(active.resolvedSkills.length, active.skills.length);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});
