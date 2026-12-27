// SPDX-License-Identifier: MIT
// Property tests for @qa-army/runner: local browser permissions, perf/memory bug sensor, and e2e substep projection.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { mock } from "node:test";
import fc from "fast-check";
import { chromium } from "playwright";
import { validateContract } from "@qa-army/contracts";
import { acquireBrowser } from "../local-chromium.js";
import {
  attachPerfMemorySensor,
  computeBugFingerprint,
  computeLatencyBugFingerprint,
  DEFAULT_PERF_MEMORY_THRESHOLDS,
  evaluateStepBugCandidates,
  filterBrowserPerfToActiveWindow,
  isSelfInflictedNotFoundNavigation,
  normalizeRoutePath,
  normalizeStepSignatureLabel,
} from "../perf-memory-sensor.js";
import { projectE2eSubsteps, SUBSTEP_TAG } from "../e2e-substeps.js";

const root = mkdtempSync(join(tmpdir(), "qa-runner-properties-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

test("a05c776: local headless Chromium always grants clipboard-read and clipboard-write across any launch options", async () => {
  const seen = [];
  const sentinel = new Error("stop-after-capture");
  const errStub = mock.method(console, "error", () => {});
  const stub = mock.method(chromium, "launchPersistentContext", async (profile, options) => {
    seen.push(options);
    // Mark an absent process group so ODR cleanup resolves immediately without waiting.
    const markerPath = join(dirname(profile), "browser-owner.json");
    const marker = JSON.parse(readFileSync(markerPath, "utf8"));
    writeFileSync(markerPath, JSON.stringify({ ...marker, group: 999_999_999 }));
    throw sentinel;
  });
  try {
    const viewport = fc.option(fc.record({ width: fc.integer({ min: 320, max: 1920 }), height: fc.integer({ min: 320, max: 1080 }) }), { nil: undefined });
    const headers = fc.option(fc.dictionary(fc.constantFrom("x-test", "accept-language"), fc.stringMatching(/^[a-z0-9-]{1,12}$/)), { nil: undefined });
    await fc.assert(
      fc.asyncProperty(viewport, headers, async (vp, extraHTTPHeaders) => {
        const dir = mkdtempSync(join(root, "chrom-"));
        const launchOptions = {
          ...(vp ? { viewport: vp } : {}),
          ...(extraHTTPHeaders ? { extraHTTPHeaders } : {}),
        };
        const before = seen.length;
        await assert.rejects(
          () => acquireBrowser(dir, { workspaceId: "w", projectId: "p", runId: "r", attemptId: "a" }, launchOptions),
          /Local Chromium allocation could not be verified/,
        );
        assert.equal(seen.length, before + 1);
        const passed = seen.at(-1);
        assert.ok(Array.isArray(passed.permissions), "permissions option must be an array");
        assert.ok(passed.permissions.includes("clipboard-read"), "must grant clipboard-read");
        assert.ok(passed.permissions.includes("clipboard-write"), "must grant clipboard-write");
        if (vp) assert.deepEqual(passed.viewport, vp);
      }),
      { numRuns: 15 },
    );
  } finally {
    stub.mock.restore();
    errStub.mock.restore();
  }
});

test("091388a: normalizeRoutePath collapses numeric IDs, UUIDs, and prefixed entity IDs and strips query/hash secrets", () => {
  const seg = fc.constantFrom("projects", "runs", "billing", "users", "settings");
  const numId = fc.integer({ min: 1, max: 999_999_999 }).map(String);
  const hex = (len) => fc.stringMatching(new RegExp(`^[0-9a-f]{${len}}$`));
  const uuid = fc.tuple(hex(8), hex(4), hex(4), hex(4), hex(12)).map((p) => p.join("-"));
  const entityId = fc.tuple(fc.constantFrom("prj", "wsp", "run", "tst", "bug", "fix", "prv"), hex(20)).map(([p, h]) => `${p}_${h}`);
  const secret = fc.stringMatching(/^[A-Za-z0-9]{12,24}$/);
  fc.assert(
    fc.property(seg, numId, uuid, entityId, secret, (s, n, u, e, tok) => {
      const normalized = normalizeRoutePath(`https://app.example/${s}/${n}/${u}/${e}?token=${tok}&api_key=${tok}#${tok}`);
      assert.equal(normalized, `/${s}/:num/:uuid/:id`);
      assert.ok(!normalized.includes(tok), "query/hash secrets must never survive normalization");
      assert.ok(!normalized.includes("?"));
      assert.ok(!normalized.includes("#"));
    }),
  );
});

test("3a9984a: filterBrowserPerfToActiveWindow drops idle LLM-window longTasks while preserving user-triggered and non-LLM work", () => {
  const navEnd = fc.integer({ min: 100, max: 2000 });
  const eventStart = fc.integer({ min: 10_000, max: 20_000 });
  const eventDur = fc.integer({ min: 10, max: 300 });
  const idleTs = fc.integer({ min: 25_000, max: 60_000 });
  const activeOffset = fc.integer({ min: 0, max: 1400 });

  fc.assert(
    fc.property(navEnd, eventStart, eventDur, idleTs, activeOffset, fc.boolean(), (nav, evStart, evDur, idle, off, isLlm) => {
      const browserPerf = {
        navEnd: nav,
        events: [{ startTime: evStart, duration: evDur }],
        longTasks: [
          { startTime: evStart + off, duration: 120 }, // inside user action window
          { startTime: idle, duration: 500 }, // idle wait between LLM turns
        ],
        loafs: [
          { startTime: idle, duration: 400, blockingDuration: 300, firstUIEventTimestamp: 0 }, // idle LoAF
          { startTime: idle, duration: 400, blockingDuration: 300, firstUIEventTimestamp: evStart }, // UI-linked LoAF
        ],
        shifts: [{ value: 0.05 }],
      };
      const filtered = filterBrowserPerfToActiveWindow(browserPerf, { beginPerfNow: nav + 5000, isLlmOrchestrated: isLlm });
      if (!isLlm) {
        assert.equal(filtered.longTasks.length, 2);
        assert.equal(filtered.loafs.length, 2);
      } else {
        assert.deepEqual(filtered.longTasks.map((l) => l.startTime), [evStart + off]);
        assert.equal(filtered.loafs.length, 1);
        assert.equal(filtered.loafs[0].firstUIEventTimestamp, evStart);
      }
    }),
  );
});

test("3a9984a, 091388a: 0ms stalls never emit LATENCY_REGRESSION, latency fingerprints dedupe, and self-inflicted 404s downgrade to P3", () => {
  const t = DEFAULT_PERF_MEMORY_THRESHOLDS;
  const projectId = fc.stringMatching(/^proj-[a-z0-9]{4,8}$/);
  const path = fc.constantFrom("/pricing", "/checkout/step-2", "/team/settings");
  const settle = fc.integer({ min: t.stepSettleMs + 1, max: 60_000 });
  const lowInp = fc.integer({ min: 0, max: t.minBrowserInpForSettleMs - 1 });
  const lowTbt = fc.integer({ min: 0, max: t.minBrowserTbtForSettleMs - 1 });
  const dur = fc.integer({ min: 10, max: 9999 });
  const slowReqPath = fc.constantFrom("/api/a", "/api/b", "/graphql", "/v1/items");

  fc.assert(
    fc.property(projectId, path, settle, lowInp, lowTbt, dur, slowReqPath, slowReqPath, (pid, route, settleMs, inpMs, tbtMs, ms, reqA, reqB) => {
      const empty = { consoleErrors: [], http5xx: [], consoleLines: [], networkLines: [] };
      // 1. High wall-clock settle with low browser INP & TBT must NEVER emit LATENCY_REGRESSION.
      const zeroStall = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepId: "s1",
        stepSequence: 1,
        stepLabel: "Verify dashboard loaded",
        status: "passed",
        observedUrlPath: route,
        performance: { inpMs, totalBlockingTimeMs: tbtMs, stepSettleMs: settleMs },
      });
      assert.equal(zeroStall.some((b) => b.kind === "LATENCY_REGRESSION"), false);

      // 2. Latency fingerprint is invariant to duration numbers in stepLabel and to slowestRequest path.
      const fp1 = computeLatencyBugFingerprint({ projectId: pid, observedUrlPath: route, stepLabel: `Wait ${ms}ms for table`, loafCulpritScript: "/assets/app.js" });
      const fp2 = computeLatencyBugFingerprint({ projectId: pid, observedUrlPath: route, stepLabel: `  wait  ${ms + 777} ms   for table `, loafCulpritScript: "/assets/app.js" });
      assert.equal(fp1, fp2);
      assert.equal(normalizeStepSignatureLabel(`Step ${ms}ms`), normalizeStepSignatureLabel(`step ${ms + 123} ms`));
      const latA = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepId: "s1",
        stepSequence: 1,
        stepLabel: "Click submit",
        status: "passed",
        observedUrlPath: route,
        performance: { inpMs: t.inpMs + 50, totalBlockingTimeMs: 0, stepSettleMs: 500, slowestRequest: { method: "POST", path: reqA, status: 200, durationMs: 300 } },
      });
      const latB = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepId: "s1",
        stepSequence: 1,
        stepLabel: "Click submit",
        status: "passed",
        observedUrlPath: route,
        performance: { inpMs: t.inpMs + 50, totalBlockingTimeMs: 0, stepSettleMs: 500, slowestRequest: { method: "POST", path: reqB, status: 200, durationMs: 900 } },
      });
      assert.equal(latA[0]?.fingerprint, latB[0]?.fingerprint);

      // 3. Direct Open to a non-root URL returning 404/410 downgrades ASSERTION_FAILED from P0 to P3; root or non-Open stays P0.
      const self404 = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepSequence: 1,
        stepLabel: `Open https://app.example${route}`,
        status: "failed",
        observed: "Page returned HTTP 404 Not Found",
        observedUrlPath: route,
      });
      assert.equal(self404[0]?.severity, "P3");
      assert.equal(isSelfInflictedNotFoundNavigation({ stepLabel: `Open https://app.example${route}`, observed: "HTTP 404", observedUrlPath: route }), true);

      const root404 = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepSequence: 1,
        stepLabel: "Open https://app.example/",
        status: "failed",
        observed: "Page returned HTTP 404 Not Found",
        observedUrlPath: "/",
      });
      assert.equal(root404[0]?.severity, "P0");

      const click404 = evaluateStepBugCandidates({
        ...empty,
        projectId: pid,
        stepSequence: 2,
        stepLabel: "Click Billing link",
        status: "failed",
        observed: "Page returned HTTP 404 Not Found",
        observedUrlPath: route,
      });
      assert.equal(click404[0]?.severity, "P0");
    }),
  );
});

test("3a9984a: attachPerfMemorySensor scopes LLM stepSettleMs to browser latency and honors endActionWindow", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 90 }), fc.integer({ min: 0, max: 140 }), async (inp, tbt) => {
      let drainCalls = 0;
      const page = {
        url: () => "https://app.example/dashboard",
        evaluate: async (fn) => {
          if (fn.name === "browserInitScript") return undefined;
          drainCalls += 1;
          if (drainCalls === 1) return { events: [], longTasks: [], loafs: [], shifts: [], now: 5000, navEnd: 100 };
          if (drainCalls === 2) {
            return {
              events: [{ startTime: 5100, duration: inp }],
              longTasks: tbt > 0 ? [{ startTime: 5120, duration: tbt + 50 }] : [],
              loafs: [],
              shifts: [],
              now: 5300,
              navEnd: 100,
            };
          }
          // Post-action drain (should be ignored when actionWindow was captured).
          return {
            events: [{ startTime: 9000, duration: 2500 }],
            longTasks: [{ startTime: 9050, duration: 2000 }],
            loafs: [],
            shifts: [],
            now: 12000,
            navEnd: 100,
          };
        },
      };
      const sensor = await attachPerfMemorySensor({
        context: {},
        getPage: () => page,
        startedAtMs: 0,
        projectId: "proj-1",
      });
      const begin = await sensor.beginStep();
      // Artificially simulate a long LLM-orchestrated wall-clock step.
      begin.startedAt -= 15_000;
      const actionWindow = await sensor.endActionWindow();
      await sensor.endStep(begin, {
        stepId: "s1",
        stepSequence: 1,
        stepLabel: "Click save",
        status: "passed",
        observed: "ok",
        actionWindow,
        isLlmOrchestrated: true,
      });
      const { bugCandidates, stepTelemetry } = sensor.summary();
      assert.equal(bugCandidates.length, 0);
      assert.equal(stepTelemetry.length, 1);
      assert.equal(stepTelemetry[0].performance.stepSettleMs, Math.max(inp, tbt));
    }),
    { numRuns: 30 },
  );
});

test("091388a: computeBugFingerprint is deterministic and distinct across project, kind, path, and signature", () => {
  const s = fc.stringMatching(/^[a-z0-9/_-]{1,20}$/);
  const kind = fc.constantFrom("ASSERTION_FAILED", "HTTP_5XX", "UNCAUGHT_EXCEPTION", "LATENCY_REGRESSION", "MEMORY_REGRESSION");
  fc.assert(
    fc.property(s, s, kind, kind, s, s, (p1, p2, k1, k2, r1, r2) => {
      const a = computeBugFingerprint({ projectId: p1, kind: k1, observedUrlPath: r1, signature: "sig" });
      const b = computeBugFingerprint({ projectId: p2, kind: k2, observedUrlPath: r2, signature: "sig" });
      assert.match(a, /^[0-9a-f]{64}$/);
      if (p1 === p2 && k1 === k2 && normalizeRoutePath(r1) === normalizeRoutePath(r2)) assert.equal(a, b);
      else assert.notEqual(a, b);
    }),
  );
});

test("f0decd9: projectE2eSubsteps always produces schema-valid StepSubstep rows with unique IDs and non-negative durations", () => {
  const api = fc.constantFrom("agent.act", "agent.waitFor", "agent.assert", "agent.extract");
  const status = fc.constantFrom("passed", "failed", "cancelled");
  const eventKind = fc.constantFrom("model", "engine", "observation", "navigation", "poll", "schema", "other");
  const eventArb = fc.record({
    kind: eventKind,
    status,
    name: fc.constantFrom("click", "fill", "scroll", "goto", "screenshot", "wait"),
    startedAt: fc.integer({ min: 1_700_000_000_000, max: 1_700_000_100_000 }).map((ms) => new Date(ms).toISOString()),
    durationMs: fc.integer({ min: 0, max: 5000 }),
    detail: fc.option(fc.stringMatching(/^[A-Za-z0-9 ._-]{1,40}$/), { nil: undefined }),
  });
  const stepArb = fc.record({
    api,
    label: fc.stringMatching(/^[A-Za-z0-9 ]{1,30}$/),
    status,
    startedAt: fc.constant("2026-12-08T00:00:00.000Z"),
    events: fc.array(eventArb, { maxLength: 8 }),
  });

  fc.assert(
    fc.property(
      fc.stringMatching(/^step-[0-9]{1,3}$/),
      fc.array(stepArb, { maxLength: 3 }),
      fc.option(fc.constantFrom("https://app.example/home", "https://app.example/docs"), { nil: undefined }),
      fc.boolean(),
      (stepId, recordedSteps, navigatedUrl, passed) => {
        const rows = projectE2eSubsteps(stepId, recordedSteps, {
          navigatedUrl,
          expectation: "The page renders",
          observed: "Rendered",
          passed,
          startedAtMs: 1_700_000_000_000,
          endedAtMs: 1_700_000_001_000,
        });
        const ids = new Set();
        for (const row of rows) {
          assert.doesNotThrow(() => validateContract("StepSubstep", row));
          assert.ok(!ids.has(row.id), `duplicate substep id ${row.id}`);
          ids.add(row.id);
          if (row.tookMs !== undefined) assert.ok(row.tookMs >= 0);
          if (row.source) assert.equal(row.tag, SUBSTEP_TAG[row.source] ?? "e2e");
        }
        // Fallback assertion row is always present when expectation is given and no check was already recorded.
        assert.ok(rows.some((r) => r.kind === "assertion"));
        if (navigatedUrl) assert.ok(rows.some((r) => r.source === "navigation"));
      },
    ),
    { numRuns: 60 },
  );
});
