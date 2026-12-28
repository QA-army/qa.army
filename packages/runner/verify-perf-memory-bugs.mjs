// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { executeRun, getAdapter } from "./index.js";
import { computeBugFingerprint, evaluateStepBugCandidates } from "./perf-memory-sensor.js";

export async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

export async function verifyPerfMemoryAndMultiBug(run, test, project) {
  // 1. Unit check: deterministic fingerprint & multi-bug evaluation per step
  const fp1 = computeBugFingerprint({ projectId: "prj_1", kind: "HTTP_5XX", observedUrlPath: "/checkout/12345?secret=abc", signature: "POST:/api/orders/99:500" });
  const fp2 = computeBugFingerprint({ projectId: "prj_1", kind: "HTTP_5XX", observedUrlPath: "/checkout/67890?secret=xyz", signature: "POST:/api/orders/99:500" });
  assert.equal(fp1, fp2, "Numeric/query variations must collapse to the same deterministic fingerprint");

  const multiUnit = evaluateStepBugCandidates({
    projectId: "prj_1",
    stepId: "step_2",
    stepSequence: 2,
    stepLabel: "Open 90 Days view",
    status: "passed",
    observed: "Expected text was visible.",
    observedUrlPath: "/analytics",
    replayOffsetMs: 14200,
    screenshotEvidenceId: "step-2-screenshot",
    performance: { inpMs: 1020, totalBlockingTimeMs: 940, stepSettleMs: 1180, loafCulpritScript: "/assets/Table.js", clsScore: 0.01 },
    memory: { jsHeapUsedMb: 268.4, peakHeapMb: 270.1, retainedHeapDeltaMb: 142.4, domNodes: 19420, domNodesDelta: 16200 },
    consoleErrors: [],
    http5xx: [{ method: "POST", path: "/api/analytics", status: 500, durationMs: 880 }],
    consoleLines: ["LoAF 940ms culprit: /assets/Table.js"],
    networkLines: ["[14.210s] HTTP 500 POST /api/analytics (880ms)"],
  });
  assert.deepEqual(
    multiUnit.map((b) => b.kind),
    ["HTTP_5XX", "LATENCY_REGRESSION", "MEMORY_REGRESSION"],
    "Single passing step must capture HTTP 500 + Latency + Memory regressions cleanly",
  );

  // 2. Real Chromium integration: Step 1 passes functionally while triggering HTTP 500 + DOM/Memory spike; Step 2 fails assertion -> 2+ bugs in 1 Run!
  const fixture = createServer((req, res) => {
    if (req.url === "/api/fail") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "checkout_unavailable" }));
      return;
    }
    if (req.url === "/step1") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body>
        <h1>Dashboard Loaded</h1>
        <div id="mount"></div>
        <script>
          fetch('/api/fail').catch(() => {});
          const frag = document.createDocumentFragment();
          for (let i = 0; i < 1600; i++) {
            const el = document.createElement('span');
            el.textContent = 'row-' + i;
            frag.appendChild(el);
          }
          document.getElementById('mount').appendChild(frag);
          window.__leak = new Array(200000).fill('leak-payload');
        </script>
      </body></html>`);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Actual Wrong Heading</h1></body></html>");
  });

  const origin = await listen(fixture);
  try {
    const localProject = { ...project, origin };
    const localRun = structuredClone(run);
    localRun.admission.candidate.previewUrl = origin;
    localRun.admission.engine.adapter = getAdapter("e2e", "web");

    const baseStep = test.steps[0];
    const multiStepTest = {
      ...test,
      steps: [
        { ...baseStep, id: "step-perf", label: "Load dashboard", url: `${origin}/step1`, expectedText: "Dashboard Loaded" },
        { ...baseStep, id: "step-assert", label: "Verify checkout", url: `${origin}/step2`, expectedText: "Checkout Complete" },
      ],
    };

    // Default behavior (continueOnAssertionFailure omitted/false): Step 1 passes + emits passive bugs, Step 2 fails -> 1 Run catches 2+ bugs!
    const result = await executeRun({
      run: localRun,
      test: multiStepTest,
      project: localProject,
      perfThresholds: { domNodes: 1000, jsHeapUsedMb: 9999, retainedHeapDeltaMb: 9999, stepSettleMs: 99999 },
    });
    assert.equal(result.state, "failed");
    assert.equal(result.steps[0].status, "passed");
    assert.equal(result.steps[1].status, "failed");
    assert.ok(result.bugCandidates.some((b) => b.kind === "HTTP_5XX" && b.stepSequence === 1), "Expected HTTP_5XX on Step 1");
    assert.ok(result.bugCandidates.some((b) => b.kind === "MEMORY_REGRESSION" && b.stepSequence === 1), "Expected DOM/Memory spike on Step 1");
    assert.ok(result.bugCandidates.some((b) => b.kind === "ASSERTION_FAILED" && b.stepSequence === 2), "Expected ASSERTION_FAILED on Step 2");

    assert.ok(Array.isArray(result.stepTelemetry) && result.stepTelemetry.length === 2, "Expected stepTelemetry for both steps");
    assert.ok(result.stepTelemetry[0].performance && result.stepTelemetry[0].memory, "Expected performance & memory snapshots on Step 1");

    // Default stop-on-first-failure check: if Step 1 fails functionally and continueOnAssertionFailure is false, Step 2 is skipped.
    const defaultAbortTest = {
      ...test,
      steps: [
        { ...baseStep, id: "step-fail-1", label: "Missing first", url: `${origin}/step2`, expectedText: "First Missing" },
        { ...baseStep, id: "step-fail-2", label: "Missing second", url: `${origin}/step2`, expectedText: "Second Missing" },
      ],
    };
    const abortResult = await executeRun({ run: localRun, test: defaultAbortTest, project: localProject });
    assert.equal(abortResult.state, "failed");
    assert.equal(abortResult.steps[0].status, "failed");
    assert.equal(abortResult.steps[1].status, "skipped", "Default behavior must keep stopping on first failed assertion");

    // Opt-in continueOnAssertionFailure: true continues past Step 1 failure to capture Step 2 failure too, still ending failed.
    const continueResult = await executeRun({
      run: localRun,
      test: { ...defaultAbortTest, continueOnAssertionFailure: true },
      project: localProject,
    });
    assert.equal(continueResult.state, "failed");
    assert.equal(continueResult.steps[0].status, "failed");
    assert.equal(continueResult.steps[1].status, "failed");
    assert.equal(continueResult.bugCandidates.filter((b) => b.kind === "ASSERTION_FAILED").length, 2);
    console.log("Verified CDP perf/memory sensor, multi-bug single Run emission, default stop-on-fail, and opt-in continueOnAssertionFailure.");
  } finally {
    fixture.closeAllConnections();
    await new Promise((done) => fixture.close(done));
  }
}
