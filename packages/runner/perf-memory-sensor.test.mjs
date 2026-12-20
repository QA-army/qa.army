// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import test from "node:test";
import {
  attachPerfMemorySensor,
  computeLatencyBugFingerprint,
  evaluateStepBugCandidates,
  filterBrowserPerfToActiveWindow,
} from "./perf-memory-sensor.js";

test("evaluateStepBugCandidates never emits LATENCY_REGRESSION when INP=0 and TBT=0", () => {
  const bugs = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 1,
    stepLabel: "Open https://qa.army/",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/",
    performance: { inpMs: 0, totalBlockingTimeMs: 0, stepSettleMs: 12000, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.deepEqual(
    bugs.filter((b) => b.kind === "LATENCY_REGRESSION"),
    [],
    "INP 0ms, TBT 0ms must never file a latency/CPU stall bug from settle time alone",
  );
});

test("evaluateStepBugCandidates enforces browser-side latency thresholds and severity", () => {
  const p2Inp = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/pricing",
    performance: { inpMs: 650, totalBlockingTimeMs: 100, stepSettleMs: 700, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(p2Inp.length, 1);
  assert.equal(p2Inp[0].kind, "LATENCY_REGRESSION");
  assert.equal(p2Inp[0].severity, "P2");

  const p2Tbt = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/pricing",
    performance: { inpMs: 0, totalBlockingTimeMs: 900, stepSettleMs: 900, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(p2Tbt.length, 1);
  assert.equal(p2Tbt[0].severity, "P2");

  const p1Inp = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/pricing",
    performance: { inpMs: 1300, totalBlockingTimeMs: 100, stepSettleMs: 1300, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(p1Inp[0].severity, "P1");

  const p1Tbt = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/pricing",
    performance: { inpMs: 0, totalBlockingTimeMs: 1800, stepSettleMs: 9000, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(p1Tbt[0].severity, "P1");

  // Long settle with non-zero but sub-threshold INP stays P2 (not P1 from settle alone).
  const settleOnlyP2 = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_1",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "Completed",
    observedUrlPath: "/pricing",
    performance: { inpMs: 150, totalBlockingTimeMs: 0, stepSettleMs: 10000, clsScore: 0 },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(settleOnlyP2.length, 1);
  assert.equal(settleOnlyP2[0].severity, "P2");
});

test("computeLatencyBugFingerprint is deterministic across slowestRequest and TBT variations", () => {
  const fp1 = computeLatencyBugFingerprint({
    projectId: "prj_1",
    observedUrlPath: "/pricing",
    stepId: "stp_price",
    stepLabel: "Open pricing (900ms)",
    loafCulpritScript: "/assets/app.js",
  });
  const fp2 = computeLatencyBugFingerprint({
    projectId: "prj_1",
    observedUrlPath: "/pricing",
    stepId: "stp_price",
    stepLabel: "Open pricing (1800ms)",
    loafCulpritScript: "/assets/app.js",
  });
  assert.equal(fp1, fp2);

  const run1 = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_price",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "ok",
    observedUrlPath: "/pricing",
    performance: { inpMs: 0, totalBlockingTimeMs: 850, stepSettleMs: 900, slowestRequest: { path: "/api/a" } },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  const run2 = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_price",
    stepSequence: 2,
    stepLabel: "Open pricing",
    status: "passed",
    observed: "ok",
    observedUrlPath: "/pricing",
    performance: { inpMs: 0, totalBlockingTimeMs: 1450, stepSettleMs: 1500, slowestRequest: { path: "/api/b" } },
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: [],
  });
  assert.equal(run1[0].fingerprint, run2[0].fingerprint);
  assert.equal(run1[0].title, run2[0].title);
});

test("filterBrowserPerfToActiveWindow excludes idle LLM wait longTasks and loafs", () => {
  const filtered = filterBrowserPerfToActiveWindow(
    {
      navEnd: 1200,
      events: [{ name: "click", duration: 60, startTime: 5000 }],
      longTasks: [
        { duration: 300, startTime: 1000 }, // inside initial navigation window
        { duration: 400, startTime: 5200 }, // inside user click window
        { duration: 50000, startTime: 45000 }, // idle LLM wait — excluded!
      ],
      loafs: [
        { duration: 200, blockingDuration: 150, startTime: 1100, firstUIEventTimestamp: 0, culpritScript: "/nav.js" },
        { duration: 500, blockingDuration: 450, startTime: 30000, firstUIEventTimestamp: 0, culpritScript: "/idle.js" },
        { duration: 250, blockingDuration: 200, startTime: 32000, firstUIEventTimestamp: 31990, culpritScript: "/ui.js" },
      ],
      shifts: [],
    },
    { beginPerfNow: 0, isLlmOrchestrated: true },
  );
  assert.equal(filtered.longTasks.length, 2);
  assert.equal(filtered.loafs.length, 2);
  assert.ok(filtered.loafs.every((l) => l.culpritScript !== "/idle.js"));
});

test("attachPerfMemorySensor excludes wall-clock LLM wait on isLlmOrchestrated steps", async () => {
  const drainedQueue = [
    { events: [], longTasks: [], loafs: [], shifts: [], now: 0, navEnd: 1000 },
    {
      events: [],
      longTasks: [{ duration: 50050, startTime: 45000 }],
      loafs: [{ duration: 50000, blockingDuration: 49000, startTime: 45000, firstUIEventTimestamp: 0, culpritScript: "" }],
      shifts: [],
      now: 55000,
      navEnd: 1000,
    },
  ];
  const fakePage = {
    async evaluate(fn) {
      if (fn.toString().includes("__qaArmyDrainPerf")) return drainedQueue.shift() ?? drainedQueue.at(-1);
      return undefined;
    },
  };
  const sensor = await attachPerfMemorySensor({
    context: undefined,
    getPage: () => fakePage,
    redactText: (t) => t,
    safePathUrl: (u) => u,
    startedAtMs: Date.now(),
    projectId: "prj_1",
  });
  const begin = await sensor.beginStep();
  begin.startedAt = Date.now() - 55000;
  const { snapshot, bugs } = await sensor.endStep(begin, {
    stepId: "stp_1",
    stepSequence: 1,
    stepLabel: "Verify pricing section is visible",
    status: "passed",
    observed: "Completed",
    observedUrl: "https://qa.army/",
    isLlmOrchestrated: true,
  });
  assert.equal(snapshot.performance.totalBlockingTimeMs, 0);
  assert.equal(snapshot.performance.stepSettleMs, 0);
  assert.equal(bugs.length, 0);
});

test("evaluateStepBugCandidates downgrades self-inflicted Open <url> 404/410 to P3 Test configuration", () => {
  const selfInflicted = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_open",
    stepSequence: 1,
    stepLabel: "Open https://qa.army/confirm",
    status: "failed",
    observed: "Page returned HTTP 404 Not Found",
    observedUrlPath: "/confirm",
    performance: {},
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: ["[1.200s] HTTP 404 GET /confirm (120ms)"],
  });
  assert.equal(selfInflicted.length, 1);
  assert.equal(selfInflicted[0].severity, "P3");
  assert.match(selfInflicted[0].title, /^Test configuration:/);

  const realBrokenLink = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "stp_click",
    stepSequence: 2,
    stepLabel: "Click Pricing link in header",
    status: "failed",
    observed: "Page returned HTTP 404 Not Found",
    observedUrlPath: "/pricing",
    performance: {},
    memory: {},
    consoleErrors: [],
    http5xx: [],
    consoleLines: [],
    networkLines: ["[2.200s] HTTP 404 GET /pricing (120ms)"],
  });
  assert.equal(realBrokenLink.length, 1);
  assert.equal(realBrokenLink[0].severity, "P0");
});
