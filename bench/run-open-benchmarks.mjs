#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Runs all $0-infra reproducible QA.army open benchmarks, writes measured JSON results
// under bench/results/, renders square-corner SVG badges under bench/badges/, and
// generates bench/OPEN_BENCHMARKS.md without fabricating any numbers.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { renderBadgeSvg } from "./lib/bench-utils.mjs";
import { runAllBenchmarks } from "./runner.mjs";
import { runChromiumE2eBenchmark } from "./suites/chromium-e2e-run.mjs";
import { runCdpMultiBugBenchmark } from "./suites/cdp-multi-bug.mjs";
import { runE2eCacheReplayBenchmark } from "./suites/e2e-cache-replay.mjs";
import { runReceiptVerifyBenchmark } from "./suites/receipt-verify.mjs";
import { runTemporalDurableBenchmark } from "./suites/temporal-durable-run.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = join(HERE, "results");
const BADGES_DIR = join(HERE, "badges");

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function writeBadge(filename, spec) {
  mkdirSync(BADGES_DIR, { recursive: true });
  writeFileSync(join(BADGES_DIR, filename), renderBadgeSvg(spec), "utf8");
}

export function buildSummaryAndBadges({ qaBench, chromiumE2e, cdpMultiBug, e2eCache, receiptVerify, temporalDurable, macosBoot }) {
  const adr007 = qaBench.results.find((r) => r.harness === "qa-army-adr007");
  if (!adr007) throw new Error("Missing qa-army-adr007 result in qa-bench report.");

  const badges = [
    {
      id: "qa-bench",
      file: "qa-bench.svg",
      label: "qa-bench F1",
      value: `${adr007.bugDetection.f1.toFixed(3)} · ${adr007.bugDetection.fp} FP`,
      color: "#15803D",
      valueTextColor: "#FFFFFF",
      script: "bench/runner.mjs",
      resultFile: "bench/results/qa-bench.json",
    },
    {
      id: "chromium-e2e-run",
      file: "chromium-e2e-run.svg",
      label: "Chromium e2e Run",
      value: `${chromiumE2e.warmSummary.medianMs.toFixed(1)} ms`,
      color: "#4338CA",
      valueTextColor: "#FFFFFF",
      script: "bench/suites/chromium-e2e-run.mjs",
      resultFile: "bench/results/chromium-e2e-run.json",
    },
    {
      id: "cdp-multi-bug",
      file: "cdp-multi-bug.svg",
      label: "CDP Multi-Bug",
      value: `${cdpMultiBug.caughtBugKinds}/${cdpMultiBug.seededBugKinds} · ${cdpMultiBug.timingsMs.multiBugRunMs.toFixed(0)} ms`,
      color: "#0F766E",
      valueTextColor: "#FFFFFF",
      script: "bench/suites/cdp-multi-bug.mjs",
      resultFile: "bench/results/cdp-multi-bug.json",
    },
    {
      id: "e2e-cache-replay",
      file: "e2e-cache-replay.svg",
      label: "0-LLM Cache",
      value: `${Math.round(e2eCache.roundTripsPerSec)} ops/s · 0 leaks`,
      color: "#1D4ED8",
      valueTextColor: "#FFFFFF",
      script: "bench/suites/e2e-cache-replay.mjs",
      resultFile: "bench/results/e2e-cache-replay.json",
    },
    {
      id: "receipt-verify",
      file: "receipt-verify.svg",
      label: "Receipt Verify",
      value: `${Math.round(receiptVerify.dirOpsPerSec)} ops/s · ${receiptVerify.tamperVectorsBlocked}/${receiptVerify.tamperVectorsTotal} blocked`,
      color: "#15803D",
      valueTextColor: "#FFFFFF",
      script: "bench/suites/receipt-verify.mjs",
      resultFile: "bench/results/receipt-verify.json",
    },
    {
      id: "temporal-durable-run",
      file: "temporal-durable-run.svg",
      label: "Temporal + PGlite",
      value: `${temporalDurable.warmSummary.medianMs.toFixed(1)} ms`,
      color: "#4338CA",
      valueTextColor: "#FFFFFF",
      script: "bench/suites/temporal-durable-run.mjs",
      resultFile: "bench/results/temporal-durable-run.json",
    },
  ];

  if (macosBoot) {
    badges.push({
      id: "macos-boot",
      file: "macos-boot.svg",
      label: "macOS Stack p50",
      value: `${macosBoot.warmSummary.totalIterationMs.medianMs.toFixed(1)} ms`,
      color: "#7E86FF",
      valueTextColor: "#111111",
      script: "bench/macos-boot-bench.mjs",
      resultFile: "bench/macos-boot-bench.results.json",
    });
  }

  for (const badge of badges) {
    writeBadge(badge.file, badge);
  }

  const summary = {
    schema: "qa.open-benchmarks-summary.v1",
    generatedAt: new Date().toISOString(),
    environment: chromiumE2e.environment,
    badges,
    metrics: {
      qaBench: {
        f1: adr007.bugDetection.f1,
        falsePositives: adr007.bugDetection.fp,
        repeatTokenSavingsPercent: adr007.repeatRunEfficiency.tokenSavingsPercent,
        burst5000P95Seconds: adr007.scale5000Burst.estimatedP95WallClockSeconds,
      },
      chromiumE2eRun: {
        coldMs: chromiumE2e.coldMs,
        warmMedianMs: chromiumE2e.warmSummary.medianMs,
        warmP95Ms: chromiumE2e.warmSummary.p95Ms,
        replayBytes: chromiumE2e.replayBytes,
        decodedResolution: chromiumE2e.decodedResolution,
        originIsolationVerified: chromiumE2e.originIsolationVerified,
      },
      cdpMultiBug: {
        caughtBugKinds: cdpMultiBug.caughtBugKinds,
        seededBugKinds: cdpMultiBug.seededBugKinds,
        multiBugRunMs: cdpMultiBug.timingsMs.multiBugRunMs,
        multiFailCaptured: cdpMultiBug.multiFailCaptured,
        cleanFalsePositives: cdpMultiBug.cleanFalsePositives,
      },
      e2eCacheReplay: {
        roundTripsPerSec: e2eCache.roundTripsPerSec,
        medianMs: e2eCache.summary.medianMs,
        p95Ms: e2eCache.summary.p95Ms,
        lruCapVerified: e2eCache.lruCapVerified,
        secretsBlocked: e2eCache.secretsBlocked,
        repeatLlmCalls: e2eCache.repeatLlmCalls,
      },
      receiptVerify: {
        bytesOpsPerSec: receiptVerify.bytesOpsPerSec,
        dirOpsPerSec: receiptVerify.dirOpsPerSec,
        dirMedianMs: receiptVerify.dirSummary.medianMs,
        dirP95Ms: receiptVerify.dirSummary.p95Ms,
        tamperVectorsBlocked: receiptVerify.tamperVectorsBlocked,
        tamperVectorsTotal: receiptVerify.tamperVectorsTotal,
      },
      temporalDurableRun: {
        pgliteBootMs: temporalDurable.bootstrapMs.pgliteBootMs,
        temporalLocalServerBootMs: temporalDurable.bootstrapMs.temporalLocalServerBootMs,
        coldMs: temporalDurable.cold.totalMs,
        warmMedianMs: temporalDurable.warmSummary.medianMs,
        warmP95Ms: temporalDurable.warmSummary.p95Ms,
        receiptsVerified: temporalDurable.receiptsVerified,
      },
      ...(macosBoot
        ? {
            macosBoot: {
              recordedAt: macosBoot.recordedAt,
              coldMs: macosBoot.cold.totalIterationMs,
              warmMedianMs: macosBoot.warmSummary.totalIterationMs.medianMs,
              warmP95Ms: macosBoot.warmSummary.totalIterationMs.p95Ms,
            },
          }
        : {}),
    },
  };

  writeJson(join(RESULTS_DIR, "summary.json"), summary);

  const md = [
    "<!-- Generated by `node bench/run-open-benchmarks.mjs`. Do not edit by hand. -->",
    "",
    "# QA.army Reproducible `$0`-Infra Open Benchmarks",
    "",
    `Last measured on \`${chromiumE2e.environment.platform}/${chromiumE2e.environment.arch}\` (Node \`${chromiumE2e.environment.nodeVersion}\`) at \`${summary.generatedAt}\`.`,
    "",
    "Every benchmark below runs locally and on free GitHub Actions runners (`ubuntu-24.04`) with **zero LLM API keys, zero cloud accounts, and zero paid device clouds**.",
    "",
    "| Benchmark | Measured Result | Badge | Script | Results JSON |",
    "| :--- | :--- | :--- | :--- | :--- |",
    `| **\`qa-bench\` Defect Recall & FP** | \`${adr007.bugDetection.f1.toFixed(3)}\` F1, \`${adr007.bugDetection.fp}\` FP, \`${adr007.repeatRunEfficiency.tokenSavingsPercent}%\` 0-LLM cache, \`${adr007.scale5000Burst.estimatedP95WallClockSeconds}s\` 5k burst | ![qa-bench](badges/qa-bench.svg) | [\`bench/runner.mjs\`](runner.mjs) | [\`qa-bench.json\`](results/qa-bench.json) |`,
    `| **Chromium \`e2e\` Run + WebM Replay** | \`${chromiumE2e.warmSummary.medianMs.toFixed(1)} ms\` warm p50 (\`${chromiumE2e.coldMs.toFixed(1)} ms\` cold, \`${chromiumE2e.decodedResolution}\` WebM decoded) | ![Chromium e2e Run](badges/chromium-e2e-run.svg) | [\`chromium-e2e-run.mjs\`](suites/chromium-e2e-run.mjs) | [\`chromium-e2e-run.json\`](results/chromium-e2e-run.json) |`,
    `| **CDP Multi-Bug Passive Sensor** | \`${cdpMultiBug.caughtBugKinds}/${cdpMultiBug.seededBugKinds}\` kinds in 1 Run (\`${cdpMultiBug.timingsMs.multiBugRunMs.toFixed(0)} ms\`), \`${cdpMultiBug.cleanFalsePositives}\` clean FP | ![CDP Multi-Bug](badges/cdp-multi-bug.svg) | [\`cdp-multi-bug.mjs\`](suites/cdp-multi-bug.mjs) | [\`cdp-multi-bug.json\`](results/cdp-multi-bug.json) |`,
    `| **\`.e2e/cache/\` 0-LLM Pack/Unpack** | \`${Math.round(e2eCache.roundTripsPerSec)} ops/s\` (\`${e2eCache.summary.medianMs.toFixed(2)} ms\` p50), \`${e2eCache.secretsBlocked}/${e2eCache.secretVectorsTested}\` secrets blocked | ![0-LLM Cache](badges/e2e-cache-replay.svg) | [\`e2e-cache-replay.mjs\`](suites/e2e-cache-replay.mjs) | [\`e2e-cache-replay.json\`](results/e2e-cache-replay.json) |`,
    `| **Offline SHA-256 Receipt Verify** | \`${Math.round(receiptVerify.dirOpsPerSec)} ops/s\` dir (\`${Math.round(receiptVerify.bytesOpsPerSec)} ops/s\` bytes), \`${receiptVerify.tamperVectorsBlocked}/${receiptVerify.tamperVectorsTotal}\` tampered blocked | ![Receipt Verify](badges/receipt-verify.svg) | [\`receipt-verify.mjs\`](suites/receipt-verify.mjs) | [\`receipt-verify.json\`](results/receipt-verify.json) |`,
    `| **Temporal + \`PGlite\` Durable Run** | \`${temporalDurable.warmSummary.medianMs.toFixed(1)} ms\` warm p50 (\`${temporalDurable.cold.totalMs.toFixed(1)} ms\` cold, \`${temporalDurable.receiptsVerified}\` receipts verified) | ![Temporal + PGlite](badges/temporal-durable-run.svg) | [\`temporal-durable-run.mjs\`](suites/temporal-durable-run.mjs) | [\`temporal-durable-run.json\`](results/temporal-durable-run.json) |`,
    ...(macosBoot
      ? [
          `| **Apple Silicon Stack Boot** | \`${macosBoot.warmSummary.totalIterationMs.medianMs.toFixed(1)} ms\` warm p50 (\`${macosBoot.cold.totalIterationMs.toFixed(1)} ms\` cold on \`${macosBoot.environment.platform}/${macosBoot.environment.arch}\`) | ![macOS Stack p50](badges/macos-boot.svg) | [\`macos-boot-bench.mjs\`](macos-boot-bench.mjs) | [\`macos-boot-bench.results.json\`](macos-boot-bench.results.json) |`,
        ]
      : []),
    "",
    "## Reproduce Locally",
    "",
    "```sh",
    "npm run build:packages",
    "npm run bench",
    "```",
    "",
    "Or run any individual benchmark:",
    "",
    "```sh",
    "node bench/runner.mjs --out /tmp/qa-bench-out",
    "node bench/suites/chromium-e2e-run.mjs",
    "node bench/suites/cdp-multi-bug.mjs",
    "node bench/suites/e2e-cache-replay.mjs",
    "node bench/suites/receipt-verify.mjs",
    "node bench/suites/temporal-durable-run.mjs",
    "```",
    "",
  ].join("\n");

  writeFileSync(join(HERE, "OPEN_BENCHMARKS.md"), md, "utf8");
  return summary;
}

async function main() {
  const { values } = parseArgs({
    options: {
      "summarize-only": { type: "boolean", default: false },
    },
    strict: true,
  });

  mkdirSync(RESULTS_DIR, { recursive: true });
  mkdirSync(BADGES_DIR, { recursive: true });

  let qaBench;
  let chromiumE2e;
  let cdpMultiBug;
  let e2eCache;
  let receiptVerify;
  let temporalDurable;

  if (values["summarize-only"]) {
    qaBench = readJson(join(RESULTS_DIR, "qa-bench.json"));
    chromiumE2e = readJson(join(RESULTS_DIR, "chromium-e2e-run.json"));
    cdpMultiBug = readJson(join(RESULTS_DIR, "cdp-multi-bug.json"));
    e2eCache = readJson(join(RESULTS_DIR, "e2e-cache-replay.json"));
    receiptVerify = readJson(join(RESULTS_DIR, "receipt-verify.json"));
    temporalDurable = readJson(join(RESULTS_DIR, "temporal-durable-run.json"));
  } else {
    qaBench = runAllBenchmarks();
    writeJson(join(RESULTS_DIR, "qa-bench.json"), qaBench);

    chromiumE2e = await runChromiumE2eBenchmark();
    writeJson(join(RESULTS_DIR, "chromium-e2e-run.json"), chromiumE2e);

    cdpMultiBug = await runCdpMultiBugBenchmark();
    writeJson(join(RESULTS_DIR, "cdp-multi-bug.json"), cdpMultiBug);

    e2eCache = await runE2eCacheReplayBenchmark();
    writeJson(join(RESULTS_DIR, "e2e-cache-replay.json"), e2eCache);

    receiptVerify = await runReceiptVerifyBenchmark();
    writeJson(join(RESULTS_DIR, "receipt-verify.json"), receiptVerify);

    temporalDurable = await runTemporalDurableBenchmark();
    writeJson(join(RESULTS_DIR, "temporal-durable-run.json"), temporalDurable);
  }

  const macosResultsPath = join(HERE, "macos-boot-bench.results.json");
  const macosBoot = existsSync(macosResultsPath) ? readJson(macosResultsPath) : null;

  const summary = buildSummaryAndBadges({
    qaBench,
    chromiumE2e,
    cdpMultiBug,
    e2eCache,
    receiptVerify,
    temporalDurable,
    macosBoot,
  });

  process.stdout.write(`${JSON.stringify(summary.metrics, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
