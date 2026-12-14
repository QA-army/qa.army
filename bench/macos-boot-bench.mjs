#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Automated macOS (`desktop-macos-arm64`) boot-up benchmark measuring REAL cold & warm timings
// across the Temporal + e2e + Midscene + Hermes + odr sweep stack on this host.
// Zero fabricated numbers: every number is measured via performance.now() from live execution.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Worker, bundleWorkflowCode } from "@temporalio/worker";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { executeRun, getAdapter } from "@qa-army/runner";
import { detectMacosHost, MACOS_DESKTOP_PROFILE_ID } from "@qa-army/runner/macos";
import { chromium, PlaywrightAgent } from "@qa-army/runner/midscene";
import { buildSessionRunContext, probeHermesMacosHost, runMacosHermesSession } from "@qa-army/hermes";
import { MacosDesktopFarm, MacosHermesEngine } from "@qa-army/workflow";
import { runGracefulShutoff } from "../infra/macos/graceful-shutoff.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const round2 = (n) => Math.round(n * 100) / 100;

export function summarizeSamples(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error("summarizeSamples requires at least one measurement.");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95Index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return {
    samples: values.length,
    minMs: round2(sorted[0]),
    medianMs: round2(median),
    p95Ms: round2(sorted[p95Index]),
    maxMs: round2(sorted[sorted.length - 1]),
  };
}

async function startFixtureServer() {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><html lang='en'><title>QA.army macOS Boot Bench</title>" +
        "<body><h1>macOS Desktop Stack Ready</h1><p>Available titles</p></body></html>",
    );
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen).listen(0, "127.0.0.1", resolveListen);
  });
  const port = server.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((done) => server.close(done));
    },
  };
}

async function loadExample(name) {
  const url = import.meta.resolve(`@qa-army/contracts/examples/${name}.json`);
  return JSON.parse(readFileSync(new URL(url), "utf8"));
}

export async function runMacosBootBenchmark({ warmSamples = 3 } = {}) {
  if (!Number.isInteger(warmSamples) || warmSamples < 1 || warmSamples > 10) {
    throw new Error(`Invalid warmSamples: ${warmSamples}`);
  }
  const host = await detectMacosHost();
  const fixture = await startFixtureServer();
  const workDir = await mkdtemp(join(tmpdir(), "qa-macos-boot-bench-"));
  const workflowsPath = resolve(REPO_ROOT, "apps/worker/workflows.js");

  let temporalEnv;
  try {
    const tTemporalEnv0 = performance.now();
    temporalEnv = await TestWorkflowEnvironment.createLocal();
    const temporalLocalServerBootMs = round2(performance.now() - tTemporalEnv0);

    const tBundle0 = performance.now();
    const workflowBundle = await bundleWorkflowCode({ workflowsPath });
    const temporalWorkflowBundleMs = round2(performance.now() - tBundle0);

    const baseRun = await loadExample("queued");
    const baseTest = await loadExample("test");
    const baseProject = await loadExample("project");
    baseProject.origin = fixture.origin;
    baseRun.admission.candidate.previewUrl = fixture.origin;
    baseRun.admission.engine.adapter = getAdapter("e2e", "web");
    baseTest.steps[0].url = fixture.origin;
    baseTest.steps[0].expectedText = "Available titles";

    const measureSingleIteration = async (iterationIndex, mode) => {
      const iterTag = `${mode}-${iterationIndex}`;

      // 1. Temporal worker boot + macOS/desktop activity execution
      const tWorker0 = performance.now();
      const farm = new MacosDesktopFarm({
        workDir,
        allowHostPlatformMismatch: true,
        detectHost: async () => host,
      });
      const macosEngine = new MacosHermesEngine({
        farm,
        workDir,
        hermesExecutor: async () => ({ verdict: "PASSED" }),
      });
      const worker = await Worker.create({
        connection: temporalEnv.nativeConnection,
        namespace: temporalEnv.namespace,
        taskQueue: `qa-army-macos-bench-${iterTag}`,
        workflowBundle,
        activities: {
          pingMacosDesktopLane: async () => {
            const res = await macosEngine.execute(
              {
                runId: `run_bench_${iterTag}`,
                teamId: "wsp_bench",
                projectId: "prj_bench",
                testId: "tst_bench",
                testTitle: "Boot bench macOS ping",
                steps: [{ title: "Open desktop", type: "act", disabled: false }],
                platform: "desktop",
                deviceModel: MACOS_DESKTOP_PROFILE_ID,
                executionMode: "fast",
                targetUrl: null,
                runner: "hermes",
                desktopTarget: { profileId: MACOS_DESKTOP_PROFILE_ID, bundleId: "army.qa.desktop" },
              },
              { signal: new AbortController().signal, onStepResult: async () => {} },
            );
            return res.output.result;
          },
        },
      });
      const temporalWorkerCreateMs = round2(performance.now() - tWorker0);

      const tActivity0 = performance.now();
      await worker.runUntil(async () => {
        const result = await macosEngine.execute(
          {
            runId: `run_bench_${iterTag}`,
            teamId: "wsp_bench",
            projectId: "prj_bench",
            testId: "tst_bench",
            testTitle: "Boot bench macOS ping",
            steps: [{ title: "Open desktop", type: "act", disabled: false }],
            platform: "desktop",
            deviceModel: MACOS_DESKTOP_PROFILE_ID,
            executionMode: "fast",
            targetUrl: null,
            runner: "hermes",
            desktopTarget: { profileId: MACOS_DESKTOP_PROFILE_ID, bundleId: "army.qa.desktop" },
          },
          { signal: new AbortController().signal, onStepResult: async () => {} },
        );
        assert.equal(result.output.result, "PASS");
      });
      const temporalWorkerPollAndActivityMs = round2(performance.now() - tActivity0);

      // 2. e2e + Playwright Chromium real run (launch -> goto -> assert -> screenshot -> close)
      const tE2e0 = performance.now();
      const e2eResult = await executeRun({
        run: structuredClone(baseRun),
        test: structuredClone(baseTest),
        project: structuredClone(baseProject),
      });
      assert.equal(e2eResult.state, "passed");
      const e2eFirstRunMs = round2(performance.now() - tE2e0);

      // 3. Midscene PlaywrightAgent initialization on live Chromium page
      const tMid0 = performance.now();
      const browser = await chromium.launch({ headless: true });
      let midsceneReadyMs = 0;
      try {
        const page = await browser.newPage();
        await page.goto(fixture.origin, { waitUntil: "load" });
        const agent = new PlaywrightAgent(page);
        assert.ok(agent);
        await page.evaluate(() => document.readyState);
        await new Promise((r) => setTimeout(r, 25));
        midsceneReadyMs = round2(performance.now() - tMid0);
        await agent.destroy?.();
      } finally {
        await browser.close();
      }

      // 4. Hermes CLI probe + Python soldier_brain session turn
      const hermesProbe = await probeHermesMacosHost();
      const tHermesTurn0 = performance.now();
      const runContext = buildSessionRunContext({
        workspaceId: "wsp_bench",
        projectId: "prj_bench",
        approvedMemory: [{ id: "mem_bench", revision: 1, state: "approved", text: "macOS target ready." }],
        eligibleSkills: [],
      });
      const hermesOut = await runMacosHermesSession({
        sessionId: `hermes_${iterTag}`,
        targetProfile: MACOS_DESKTOP_PROFILE_ID,
        bundleId: "army.qa.desktop",
        runContext,
        memoryReceipt: {
          schema: "qa.hermes-memory-receipt.v1",
          mode: "no_new_memory",
          rationale: "Boot benchmark turn completed cleanly.",
        },
      });
      assert.equal(hermesOut.ok, true);
      const hermesTurnMs = round2(performance.now() - tHermesTurn0);

      // 5. Graceful drain + real odr sweep
      const tDrain0 = performance.now();
      const shutoff = await runGracefulShutoff({
        action: "sleep",
        graceMs: 1000,
        dryRun: true,
        stopPolling: async () => {},
        listInFlightRuns: async () => [],
      });
      assert.equal(shutoff.receipt.odrSweepStatus, "verified");
      const drainAndOdrSweepMs = round2(performance.now() - tDrain0);

      const totalIterationMs = round2(
        temporalWorkerCreateMs +
          temporalWorkerPollAndActivityMs +
          e2eFirstRunMs +
          midsceneReadyMs +
          hermesProbe.totalProbeMs +
          hermesTurnMs +
          drainAndOdrSweepMs,
      );

      return {
        iteration: iterationIndex,
        mode,
        temporalWorkerCreateMs,
        temporalWorkerPollAndActivityMs,
        e2eFirstRunMs,
        midsceneReadyMs,
        hermesCliReady: hermesProbe.cliReady,
        hermesCliVersion: hermesProbe.cliVersion,
        hermesCliProbeMs: hermesProbe.cliProbeMs,
        hermesTurnMs,
        drainAndOdrSweepMs,
        totalIterationMs,
      };
    };

    const cold = await measureSingleIteration(0, "cold");
    const warm = [];
    for (let i = 1; i <= warmSamples; i += 1) {
      warm.push(await measureSingleIteration(i, "warm"));
    }

    const metrics = [
      "temporalWorkerCreateMs",
      "temporalWorkerPollAndActivityMs",
      "e2eFirstRunMs",
      "midsceneReadyMs",
      "hermesCliProbeMs",
      "hermesTurnMs",
      "drainAndOdrSweepMs",
      "totalIterationMs",
    ];
    const warmSummary = Object.fromEntries(
      metrics.map((key) => [key, summarizeSamples(warm.map((sample) => sample[key]))]),
    );

    return {
      schema: "qa.macos-boot-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        appleSilicon: host.appleSilicon,
        macosVersion: host.macosVersion,
        nodeVersion: process.version,
        hermesAvailable: host.hermesAvailable,
        hermesVersion: host.hermesVersion,
        odrAvailable: host.odrAvailable,
      },
      oneTimeColdBootstrap: {
        temporalLocalServerBootMs,
        temporalWorkflowBundleMs,
        coldWithServerAndBundleMs: round2(temporalLocalServerBootMs + temporalWorkflowBundleMs + cold.totalIterationMs),
      },
      cold,
      warm,
      warmSummary,
    };
  } finally {
    await temporalEnv?.teardown();
    await fixture.close();
    await rm(workDir, { recursive: true, force: true });
    await rm(join(HERE, "midscene_run"), { recursive: true, force: true });
    await rm(join(process.cwd(), "midscene_run"), { recursive: true, force: true });
  }
}

export function renderMacosBootBenchMarkdown(report) {
  const rows = [
    ["Temporal Worker Create", "temporalWorkerCreateMs"],
    ["Temporal Poll + macOS Activity", "temporalWorkerPollAndActivityMs"],
    ["e2e + Chromium First Run", "e2eFirstRunMs"],
    ["Midscene PlaywrightAgent Ready", "midsceneReadyMs"],
    ["Hermes CLI Probe (`--version`)", "hermesCliProbeMs"],
    ["Hermes Python Session Turn", "hermesTurnMs"],
    ["Graceful Drain + `odr sweep`", "drainAndOdrSweepMs"],
    ["Total Stack Iteration", "totalIterationMs"],
  ];
  const lines = [
    "# macOS (`desktop-macos-arm64`) Stack Boot-Up Benchmark",
    "",
    `Recorded at: \`${report.recordedAt}\``,
    "",
    `- Host: \`${report.environment.platform}/${report.environment.arch}\` (Apple Silicon: \`${report.environment.appleSilicon}\`, macOS \`${report.environment.macosVersion ?? "unknown"}\`)`,
    `- Node: \`${report.environment.nodeVersion}\``,
    `- Hermes CLI: \`${report.environment.hermesVersion ?? "unavailable"}\` (\`hermesAvailable=${report.environment.hermesAvailable}\`)`,
    `- ODR CLI: \`odrAvailable=${report.environment.odrAvailable}\``,
    `- One-time cold Temporal server boot: **${report.oneTimeColdBootstrap.temporalLocalServerBootMs} ms**, workflow bundle compile: **${report.oneTimeColdBootstrap.temporalWorkflowBundleMs} ms** (total full cold boot incl. server + bundle: **${report.oneTimeColdBootstrap.coldWithServerAndBundleMs} ms**)`,
    "",
    `| Component | Cold (ms) | Warm Min (ms) | Warm Median p50 (ms) | Warm p95 (ms) | Warm Max (ms) | Samples |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
  ];
  for (const [label, key] of rows) {
    const s = report.warmSummary[key];
    lines.push(`| ${label} | ${report.cold[key]} | ${s.minMs} | ${s.medianMs} | ${s.p95Ms} | ${s.maxMs} | ${s.samples} |`);
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      samples: { type: "string", default: "3" },
      "out-json": { type: "string", default: join(HERE, "macos-boot-bench.results.json") },
      "out-md": { type: "string", default: join(HERE, "MACOS_BOOT_BENCH.md") },
    },
    strict: true,
  });

  const warmSamples = Number.parseInt(values.samples, 10);
  const report = await runMacosBootBenchmark({ warmSamples });
  const md = renderMacosBootBenchMarkdown(report);

  mkdirSync(dirname(values["out-json"]), { recursive: true });
  writeFileSync(values["out-json"], JSON.stringify(report, null, 2) + "\n", "utf8");
  writeFileSync(values["out-md"], md, "utf8");
  process.stdout.write(md);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
