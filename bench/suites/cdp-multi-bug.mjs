// SPDX-License-Identifier: AGPL-3.0-only
// Real Chromium CDP passive perf/memory sensor + multi-bug single-Run benchmark.

import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { executeRun, getAdapter } from "@qa-army/runner";
import { loadContractExample, round2, startFixtureServer } from "../lib/bench-utils.mjs";

export async function runCdpMultiBugBenchmark() {
  const fixture = await startFixtureServer((req, res) => {
    if (req.url === "/api/fail") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "checkout_unavailable" }));
      return;
    }
    if (req.url === "/buggy-step1") {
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
    if (req.url === "/clean") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body><h1>Clean Dashboard</h1></body></html>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><body><h1>Actual Wrong Heading</h1></body></html>");
  });

  try {
    const baseRun = loadContractExample("queued");
    const baseTest = loadContractExample("test");
    const baseProject = { ...loadContractExample("project"), origin: fixture.origin };
    baseRun.admission.candidate.previewUrl = fixture.origin;
    baseRun.admission.engine.adapter = getAdapter("e2e", "web");
    const baseStep = baseTest.steps[0];

    // 1. Multi-bug single Run: Step 1 passes functionally while leaking DOM/heap + hitting HTTP 500; Step 2 fails assertion.
    const t0 = performance.now();
    const multiResult = await executeRun({
      run: { ...structuredClone(baseRun), runId: "run_bench_multibug", attemptId: "att_bench_multibug" },
      project: baseProject,
      test: {
        ...structuredClone(baseTest),
        steps: [
          { ...baseStep, id: "step-perf", label: "Load dashboard", url: `${fixture.origin}/buggy-step1`, expectedText: "Dashboard Loaded" },
          { ...baseStep, id: "step-assert", label: "Verify checkout", url: `${fixture.origin}/buggy-step2`, expectedText: "Checkout Complete" },
        ],
      },
      perfThresholds: { domNodes: 1000, jsHeapUsedMb: 9999, retainedHeapDeltaMb: 9999, stepSettleMs: 99999 },
    });
    const multiBugRunMs = round2(performance.now() - t0);

    const kindsCaught = [...new Set(multiResult.bugCandidates.map((b) => b.kind))].sort();
    const expectedKinds = ["ASSERTION_FAILED", "HTTP_5XX", "MEMORY_REGRESSION"];
    for (const kind of expectedKinds) {
      assert.ok(kindsCaught.includes(kind), `Missing expected bug kind ${kind}`);
    }

    // 2. Opt-in continueOnAssertionFailure captures multiple assertion failures in one Run.
    const tContinue0 = performance.now();
    const continueResult = await executeRun({
      run: { ...structuredClone(baseRun), runId: "run_bench_continue", attemptId: "att_bench_continue" },
      project: baseProject,
      test: {
        ...structuredClone(baseTest),
        continueOnAssertionFailure: true,
        steps: [
          { ...baseStep, id: "step-fail-1", label: "Check A", url: `${fixture.origin}/buggy-step2`, expectedText: "Missing A" },
          { ...baseStep, id: "step-fail-2", label: "Check B", url: `${fixture.origin}/buggy-step2`, expectedText: "Missing B" },
        ],
      },
    });
    const continueRunMs = round2(performance.now() - tContinue0);
    const multiFailCount = continueResult.bugCandidates.filter((b) => b.kind === "ASSERTION_FAILED").length;
    assert.equal(multiFailCount, 2);

    // 3. Clean baseline control: 0 false positives.
    const tClean0 = performance.now();
    const cleanResult = await executeRun({
      run: { ...structuredClone(baseRun), runId: "run_bench_clean", attemptId: "att_bench_clean" },
      project: baseProject,
      test: {
        ...structuredClone(baseTest),
        steps: [{ ...baseStep, id: "step-clean", label: "Load clean page", url: `${fixture.origin}/clean`, expectedText: "Clean Dashboard" }],
      },
      perfThresholds: { domNodes: 1000, jsHeapUsedMb: 9999, retainedHeapDeltaMb: 9999, stepSettleMs: 99999 },
    });
    const cleanRunMs = round2(performance.now() - tClean0);
    assert.equal(cleanResult.state, "passed");
    assert.equal(cleanResult.bugCandidates.length, 0);

    return {
      schema: "qa.cdp-multi-bug-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
      },
      seededBugKinds: expectedKinds.length,
      caughtBugKinds: expectedKinds.filter((k) => kindsCaught.includes(k)).length,
      kindsCaught,
      multiFailCaptured: multiFailCount,
      multiFailExpected: 2,
      cleanFalsePositives: cleanResult.bugCandidates.length,
      timingsMs: {
        multiBugRunMs,
        continueRunMs,
        cleanRunMs,
        totalMs: round2(multiBugRunMs + continueRunMs + cleanRunMs),
      },
    };
  } finally {
    await fixture.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const report = await runCdpMultiBugBenchmark();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
