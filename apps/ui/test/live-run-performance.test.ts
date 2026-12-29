// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import type { Run as LocalRun, RunEvent as LocalEvent } from "../src/lib/api.ts";
import type { RunEvent, RunPageState, RunTest } from "../src/run-page/run/model.ts";
import type { RunTimelineStep, TranscriptPlanStep, TranscriptStep } from "../src/run-page/run/run-transcript.ts";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = "/@live-run-perf-test-entry.ts";
const viteCacheDir = mkdtempSync(join(tmpdir(), "qa-army-ui-live-perf-"));

const viteServer = await createServer({
  root: uiRoot,
  cacheDir: viteCacheDir,
  logLevel: "silent",
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [
    {
      name: "live-run-perf-test-harness",
      resolveId: (id) => (id === entry ? entry : null),
      load(id) {
        if (id !== entry) return null;
        return `
          import { mount, unmount } from "svelte";
          import { RunFollower } from "/src/lib/run-follower.svelte.ts";
          import RunPage from "/src/routes/RunPage.svelte";
          import PlatformRunView from "/src/platform/RunView.svelte";
          window.__harness = { mount, unmount, RunFollower, RunPage, PlatformRunView };
        `;
      },
      configureServer(srv) {
        srv.middlewares.use((req, res, next) => {
          if (req.url !== "/__live_run_perf_test__.html") return next();
          res.setHeader("Content-Type", "text/html");
          res.end(`<!doctype html><html><body><div id="app"></div><script type="module" src="${entry}"></script></body></html>`);
        });
      },
    },
  ],
});
test.after(async () => {
  await viteServer.close();
  rmSync(viteCacheDir, { recursive: true, force: true });
});

const { localPageState, projectLocalRun } = (await viteServer.ssrLoadModule("/src/run-page/local-run.ts")) as {
  localPageState: (run: LocalRun | null, events: readonly LocalEvent[], now: number, connection: string, warning: string | null) => { page: RunPageState; test: RunTest | null };
  projectLocalRun: (run: LocalRun, events: readonly LocalEvent[], now: number) => { run: { status: string }; events: RunEvent[]; test: RunTest };
};
const { projectRunTimeline, projectTimelineFromTranscript, projectTranscript } = (await viteServer.ssrLoadModule("/src/run-page/run/run-transcript.ts")) as {
  projectRunTimeline: (events: readonly RunEvent[], planSteps?: readonly TranscriptPlanStep[]) => readonly RunTimelineStep[];
  projectTimelineFromTranscript: (steps: readonly TranscriptStep[], onlyAttempt?: number) => readonly RunTimelineStep[];
  projectTranscript: (events: readonly RunEvent[], planSteps?: readonly TranscriptPlanStep[]) => readonly TranscriptStep[];
};

function makeTranscriptEvent(over: Partial<RunEvent> & Pick<RunEvent, "eventId" | "sequence" | "kind" | "type">): RunEvent {
  return {
    runId: "run_equiv",
    attempt: 1,
    elapsedMs: 1_000,
    replayOffsetMs: 1_000,
    phase: null,
    state: null,
    outcome: null,
    correlation: { stepId: null, actionId: null, assertionId: null },
    safePayload: {},
    ...over,
  };
}

test("projectTimelineFromTranscript matches projectRunTimeline for all attempts and single-attempt filtering", () => {
  const planSteps: TranscriptPlanStep[] = [
    { id: "step_1", position: 0, type: "navigate", instruction: "Open checkout", enabled: true },
    { id: "step_2", position: 1, type: "verify", instruction: "Verify cart total", enabled: true },
    { id: "step_3", position: 2, type: "act", instruction: "Disabled step", enabled: false },
  ];

  const events: RunEvent[] = [
    // Attempt 1: step_1 passes, step_2 fails, step_3 skipped
    makeTranscriptEvent({
      eventId: "e1", sequence: 1, attempt: 1, kind: "step.state", type: "STARTED", phase: "STARTED",
      elapsedMs: 100, replayOffsetMs: 100, correlation: { stepId: "step_1", actionId: null, assertionId: null },
      safePayload: { step: { position: 1, title: "Open checkout", type: "NAVIGATE", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e2", sequence: 2, attempt: 1, kind: "action", type: "GOTO", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 300, replayOffsetMs: 300, correlation: { stepId: "step_1", actionId: "act_1", assertionId: null },
      safePayload: { summary: "Opened /checkout" },
    }),
    makeTranscriptEvent({
      eventId: "e3", sequence: 3, attempt: 1, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 400, replayOffsetMs: 400, correlation: { stepId: "step_1", actionId: null, assertionId: null },
      safePayload: { step: { position: 1, title: "Open checkout", type: "NAVIGATE", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e4", sequence: 4, attempt: 1, kind: "step.state", type: "STARTED", phase: "STARTED",
      elapsedMs: 500, replayOffsetMs: 500, correlation: { stepId: "step_2", actionId: null, assertionId: null },
      safePayload: { step: { position: 2, title: "Verify cart total", type: "VERIFY", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e5", sequence: 5, attempt: 1, kind: "assertion", type: "TEXT_VISIBLE", phase: "COMPLETED", outcome: "FAILED",
      elapsedMs: 800, replayOffsetMs: 800, correlation: { stepId: "step_2", actionId: null, assertionId: "asrt_1" },
      safePayload: { summary: "Expected $42.00", expectation: "$42.00 visible", actual_summary: "Missing" },
    }),
    makeTranscriptEvent({
      eventId: "e6", sequence: 6, attempt: 1, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", outcome: "FAILED",
      elapsedMs: 900, replayOffsetMs: 900, correlation: { stepId: "step_2", actionId: null, assertionId: null },
      safePayload: { step: { position: 2, title: "Verify cart total", type: "VERIFY", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e7", sequence: 7, attempt: 1, kind: "step.state", type: "SKIPPED", phase: "COMPLETED", outcome: "SKIPPED",
      elapsedMs: 950, replayOffsetMs: 950, correlation: { stepId: "step_3", actionId: null, assertionId: null },
      safePayload: { step: { position: 3, title: "Disabled step", type: "ACT", enabled: false } },
    }),
    // Attempt 2: step_1 passes, step_2 passes, plus an unplanned step_extra
    makeTranscriptEvent({
      eventId: "e8", sequence: 8, attempt: 2, kind: "step.state", type: "STARTED", phase: "STARTED",
      elapsedMs: 1100, replayOffsetMs: 150, correlation: { stepId: "step_1", actionId: null, assertionId: null },
      safePayload: { step: { position: 1, title: "Open checkout", type: "NAVIGATE", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e9", sequence: 9, attempt: 2, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 1300, replayOffsetMs: 350, correlation: { stepId: "step_1", actionId: null, assertionId: null },
      safePayload: { step: { position: 1, title: "Open checkout", type: "NAVIGATE", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e10", sequence: 10, attempt: 2, kind: "step.state", type: "STARTED", phase: "STARTED",
      elapsedMs: 1400, replayOffsetMs: 450, correlation: { stepId: "step_2", actionId: null, assertionId: null },
      safePayload: { step: { position: 2, title: "Verify cart total", type: "VERIFY", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e11", sequence: 11, attempt: 2, kind: "assertion", type: "TEXT_VISIBLE", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 1700, replayOffsetMs: 750, correlation: { stepId: "step_2", actionId: null, assertionId: "asrt_2" },
      safePayload: { summary: "Found $42.00", expectation: "$42.00 visible", actual_summary: "$42.00" },
    }),
    makeTranscriptEvent({
      eventId: "e12", sequence: 12, attempt: 2, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 1800, replayOffsetMs: 850, correlation: { stepId: "step_2", actionId: null, assertionId: null },
      safePayload: { step: { position: 2, title: "Verify cart total", type: "VERIFY", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e13", sequence: 13, attempt: 2, kind: "step.state", type: "STARTED", phase: "STARTED",
      elapsedMs: 1900, replayOffsetMs: 950, correlation: { stepId: "step_extra", actionId: null, assertionId: null },
      safePayload: { step: { position: 4, title: "Extra verification", type: "VERIFY", enabled: true } },
    }),
    makeTranscriptEvent({
      eventId: "e14", sequence: 14, attempt: 2, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", outcome: "PASSED",
      elapsedMs: 2100, replayOffsetMs: 1150, correlation: { stepId: "step_extra", actionId: null, assertionId: null },
      safePayload: { step: { position: 4, title: "Extra verification", type: "VERIFY", enabled: true } },
    }),
  ];

  const transcript = projectTranscript(events, planSteps);

  assert.deepEqual(projectTimelineFromTranscript(transcript), projectRunTimeline(events, planSteps));
  assert.deepEqual(
    projectTimelineFromTranscript(transcript, 1),
    projectRunTimeline(events.filter((e) => e.attempt === 1), planSteps),
  );
  assert.deepEqual(
    projectTimelineFromTranscript(transcript, 2),
    projectRunTimeline(events.filter((e) => e.attempt === 2), planSteps),
  );
  assert.deepEqual(projectTimelineFromTranscript(transcript, 99), []);
});

test("projectLocalRun buckets step events and evidence in O(S+E) with identical projection output", () => {
  const base = Date.UTC(2026, 11, 28, 12, 0, 0);
  const run: LocalRun = {
    runId: "run_local_1",
    workspaceId: "ws_1",
    projectId: "prj_1",
    attemptId: "att_1",
    state: "failed",
    createdAt: new Date(base).toISOString(),
    updatedAt: new Date(base + 10_000).toISOString(),
    lastSequence: 7,
    evidenceState: "ready",
    replayState: "unavailable",
    receiptState: "available",
    cleanupState: "complete",
    live: null,
    admission: {
      testId: "tst_1",
      testRevision: 3,
      contextDigest: "a".repeat(64),
      candidate: { revision: "abc1234", url: "http://127.0.0.1:3000" },
      engine: { adapter: { name: "e2e", target: "chromium", capabilities: [] } },
      memoryRevisions: [],
    },
    steps: [
      {
        id: "step_2",
        sequence: 2,
        label: "Verify banner",
        expected: "Banner visible",
        observed: "Missing",
        status: "failed",
        replayOffsetMs: 3_000,
        evidenceIds: ["ev_shot", "ev_trace"],
      },
      {
        id: "step_1",
        sequence: 1,
        label: "Click submit",
        expected: "Submitted",
        observed: "Submitted",
        status: "passed",
        replayOffsetMs: 500,
        evidenceIds: [],
        substeps: [
          {
            id: "sub_1",
            kind: "action",
            type: "CLICK",
            status: "PASSED",
            summary: "Click submit",
            startedAtMs: base + 600,
            replayOffsetMs: 600,
            tookMs: 40,
          },
        ],
      },
      {
        id: "step_3",
        sequence: 3,
        label: "Pending step",
        expected: "Not run",
        status: "pending",
        evidenceIds: [],
      },
    ],
    evidence: [
      { id: "ev_shot", runId: "run_local_1", kind: "screenshot", mediaType: "image/png", sha256: "b".repeat(64), bytes: 100 },
      { id: "ev_shot", runId: "run_local_1", kind: "trace", mediaType: "application/x-ndjson", sha256: "c".repeat(64), bytes: 50 },
      { id: "ev_trace", runId: "run_local_1", kind: "trace", mediaType: "application/x-ndjson", sha256: "d".repeat(64), bytes: 50 },
    ],
  };

  const events: LocalEvent[] = [
    { runId: "run_local_1", attemptId: "att_1", sequence: 1, type: "started", at: new Date(base).toISOString(), detail: {} },
    { runId: "run_local_1", attemptId: "att_1", sequence: 2, type: "step", stepId: "step_1", at: new Date(base + 500).toISOString(), detail: {} },
    { runId: "run_local_1", attemptId: "att_1", sequence: 3, type: "step", stepId: "step_1", at: new Date(base + 1_200).toISOString(), detail: {} },
    { runId: "run_local_1", attemptId: "att_1", sequence: 4, type: "step", stepId: "step_2", at: new Date(base + 3_000).toISOString(), detail: {} },
    { runId: "run_local_1", attemptId: "att_1", sequence: 5, type: "step", stepId: "step_2", at: new Date(base + 5_500).toISOString(), detail: {} },
    { runId: "run_local_1", attemptId: "att_1", sequence: 6, type: "terminal", at: new Date(base + 6_000).toISOString(), detail: {} },
  ];

  const projected = projectLocalRun(run, events, base + 9_000);
  assert.equal(projected.run.status, "FAILED");
  assert.deepEqual(
    projected.events.map((e) => e.eventId),
    [
      "step_1:started",
      "step_1:sub_1",
      "step_1:completed",
      "step_2:started",
      "step_2:verify",
      "step_2:evidence:ev_shot",
      "step_2:completed",
      "run_local_1:final",
    ],
  );
  const finalEv = projected.events.at(-1)!;
  assert.deepEqual(finalEv.safePayload, { passed_steps: 1, failed_steps: 1, error_steps: 0 });
  assert.equal(finalEv.elapsedMs, 6_000);

  const runningState = localPageState(
    { ...run, state: "running", evidenceState: "pending", replayState: "pending", receiptState: "pending", cleanupState: "pending" },
    events.slice(0, 4),
    base + 4_500,
    "connected",
    null,
  );
  assert.equal(runningState.page.kind, "ready");
  assert.equal(runningState.page.events.at(-1)?.eventId, "run_local_1:clock");
  assert.equal(runningState.page.events.at(-1)?.elapsedMs, 4_500);
});

test("Chromium: RunFollower, RunPage, and platform RunView pause on hidden tab, avoid empty-page reallocation, and stop clocks on terminal runs", async () => {
  await viteServer.listen();
  const address = viteServer.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      // Controllable document.visibilityState + listener & timer instrumentation
      let vis: DocumentVisibilityState = "visible";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => vis,
      });
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => vis === "hidden",
      });

      const docVisListeners = new Set<EventListenerOrEventListenerObject>();
      const winOnlineListeners = new Set<EventListenerOrEventListenerObject>();
      const origDocAdd = document.addEventListener.bind(document);
      const origDocRemove = document.removeEventListener.bind(document);
      document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        if (type === "visibilitychange" && listener) docVisListeners.add(listener);
        return origDocAdd(type, listener, opts);
      }) as typeof document.addEventListener;
      document.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
        if (type === "visibilitychange" && listener) docVisListeners.delete(listener);
        return origDocRemove(type, listener, opts);
      }) as typeof document.removeEventListener;

      const origWinAdd = window.addEventListener.bind(window);
      const origWinRemove = window.removeEventListener.bind(window);
      window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        if (type === "online" && listener) winOnlineListeners.add(listener);
        return origWinAdd(type, listener, opts);
      }) as typeof window.addEventListener;
      window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
        if (type === "online" && listener) winOnlineListeners.delete(listener);
        return origWinRemove(type, listener, opts);
      }) as typeof window.removeEventListener;

      const activeIntervals = new Set<number>();
      const origSetInterval = window.setInterval.bind(window);
      const origClearInterval = window.clearInterval.bind(window);
      window.setInterval = ((...args: Parameters<typeof window.setInterval>) => {
        const id = origSetInterval(...args);
        activeIntervals.add(id);
        return id;
      }) as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        if (typeof id === "number") activeIntervals.delete(id);
        return origClearInterval(id);
      }) as typeof window.clearInterval;

      (window as unknown as Record<string, unknown>).__testCtrl = {
        setVisibility(next: DocumentVisibilityState) {
          vis = next;
          document.dispatchEvent(new Event("visibilitychange"));
        },
        counts() {
          return {
            visListeners: docVisListeners.size,
            onlineListeners: winOnlineListeners.size,
            activeIntervals: activeIntervals.size,
          };
        },
      };
    });

    await page.goto(`${baseUrl}/__live_run_perf_test__.html`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => "__harness" in window);

    // 1. RunFollower: empty-page no-reallocation, hidden-tab pause, immediate visible wake, zero listener leaks
    const followerResult = await page.evaluate(async () => {
      const ctrl = (window as any).__testCtrl;
      const { RunFollower } = (window as any).__harness;
      const runId = "run_follower_test";
      const base = Date.now() - 5_000;
      let runState: "running" | "passed" = "running";
      let serverEvents = [
        { runId, attemptId: "att_1", sequence: 1, type: "started", at: new Date(base).toISOString(), detail: {} },
      ];
      let eventPollCount = 0;

      const makeRun = () => ({
        runId,
        workspaceId: "ws_1",
        projectId: "prj_1",
        attemptId: "att_1",
        state: runState,
        createdAt: new Date(base).toISOString(),
        updatedAt: new Date().toISOString(),
        lastSequence: serverEvents.at(-1)!.sequence,
        evidenceState: runState === "running" ? "pending" : "ready",
        replayState: runState === "running" ? "pending" : "unavailable",
        receiptState: runState === "running" ? "pending" : "available",
        cleanupState: runState === "running" ? "pending" : "complete",
        live: null,
        admission: {
          testId: "tst_1",
          testRevision: 1,
          contextDigest: "a".repeat(64),
          candidate: { revision: "abc1234", url: "http://127.0.0.1:3000" },
          engine: { adapter: { name: "e2e", target: "chromium", capabilities: [] } },
          memoryRevisions: [],
        },
        steps: [
          { id: "step_1", sequence: 1, label: "Step 1", expected: "OK", status: runState === "running" ? "running" : "passed", evidenceIds: [] },
        ],
        evidence: [],
      });

      const origFetch = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
        const json = (data: unknown) =>
          new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
        if (url.pathname === `/v1/runs/${runId}/location`) return json({ workspaceId: "ws_1", projectId: "prj_1", runId });
        if (url.pathname === `/v1/workspaces/ws_1/projects/prj_1/runs/${runId}`) return json(makeRun());
        if (url.pathname === `/v1/workspaces/ws_1/projects/prj_1/runs/${runId}/events`) {
          eventPollCount += 1;
          const after = Number(url.searchParams.get("after") ?? "0");
          return json(serverEvents.filter((e) => e.sequence > after));
        }
        return origFetch(input, init);
      }) as typeof window.fetch;

      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const beforeListeners = ctrl.counts();

      const follower = new RunFollower(runId);
      follower.start();
      await sleep(250);
      const firstRef = follower.events;
      const pollsAfterInitial = eventPollCount;

      // Wait for at least 1 idle poll returning [] -> reference MUST stay identical
      await sleep(1_300);
      const pollsAfterIdle = eventPollCount;
      const sameRefAfterEmptyPage = follower.events === firstRef;

      // Hide tab -> zero polls for 2.2s
      ctrl.setVisibility("hidden");
      await sleep(100);
      const pollsWhenHidden = eventPollCount;
      await sleep(2_200);
      const pollsWhileHidden = eventPollCount - pollsWhenHidden;

      // Push a new terminal event while hidden, then return to visible -> immediate catch-up & settle
      runState = "passed";
      serverEvents = [
        ...serverEvents,
        { runId, attemptId: "att_1", sequence: 2, type: "terminal", at: new Date().toISOString(), detail: {} },
      ];
      const tWake = performance.now();
      ctrl.setVisibility("visible");
      while (follower.connection !== "settled" && performance.now() - tWake < 2_000) {
        await sleep(25);
      }
      const wakeLatencyMs = Math.round(performance.now() - tWake);
      const settledConnection = follower.connection;
      const eventsLengthAfterWake = follower.events.length;
      const listenersAfterSettled = ctrl.counts();

      follower.stop();
      const listenersAfterStop = ctrl.counts();
      window.fetch = origFetch;

      return {
        pollsAfterInitial,
        pollsAfterIdle,
        sameRefAfterEmptyPage,
        pollsWhileHidden,
        wakeLatencyMs,
        settledConnection,
        eventsLengthAfterWake,
        visLeakedAfterSettled: listenersAfterSettled.visListeners - beforeListeners.visListeners,
        onlineLeakedAfterSettled: listenersAfterSettled.onlineListeners - beforeListeners.onlineListeners,
        visLeakedAfterStop: listenersAfterStop.visListeners - beforeListeners.visListeners,
        onlineLeakedAfterStop: listenersAfterStop.onlineListeners - beforeListeners.onlineListeners,
      };
    });

    assert.ok(followerResult.pollsAfterIdle > followerResult.pollsAfterInitial, "should have completed at least one idle poll");
    assert.equal(followerResult.sameRefAfterEmptyPage, true, "empty event page must not reallocate follower.events");
    assert.equal(followerResult.pollsWhileHidden, 0, "RunFollower must not poll while tab is hidden");
    assert.equal(followerResult.settledConnection, "settled", "RunFollower must catch up and settle immediately on visible");
    assert.equal(followerResult.eventsLengthAfterWake, 2);
    assert.ok(followerResult.wakeLatencyMs < 500, `visible wake should be immediate, took ${followerResult.wakeLatencyMs}ms`);
    assert.equal(followerResult.visLeakedAfterSettled, 0);
    assert.equal(followerResult.onlineLeakedAfterSettled, 0);
    assert.equal(followerResult.visLeakedAfterStop, 0);
    assert.equal(followerResult.onlineLeakedAfterStop, 0);

    // 2. RunPage: live clock ticks when visible, pauses when hidden, stops on terminal without recreating step DOM
    const runPageResult = await page.evaluate(async () => {
      const ctrl = (window as any).__testCtrl;
      const { mount, unmount, RunPage } = (window as any).__harness;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const runId = "run_page_clock_test";
      const base = Date.now() - 10_000;
      let runState: "running" | "passed" = "running";
      let serverEvents = [
        { runId, attemptId: "att_1", sequence: 1, type: "started", at: new Date(base).toISOString(), detail: {} },
        { runId, attemptId: "att_1", sequence: 2, type: "step", stepId: "step_1", at: new Date(base + 1_000).toISOString(), detail: {} },
      ];

      const makeRun = () => ({
        runId,
        workspaceId: "ws_1",
        projectId: "prj_1",
        attemptId: "att_1",
        state: runState,
        createdAt: new Date(base).toISOString(),
        updatedAt: new Date().toISOString(),
        lastSequence: serverEvents.at(-1)!.sequence,
        evidenceState: runState === "running" ? "pending" : "ready",
        replayState: "unavailable",
        receiptState: runState === "running" ? "pending" : "available",
        cleanupState: runState === "running" ? "pending" : "complete",
        live: null,
        admission: {
          testId: "tst_1",
          testRevision: 1,
          contextDigest: "a".repeat(64),
          candidate: { revision: "abc1234", url: "http://127.0.0.1:3000" },
          engine: { adapter: { name: "e2e", target: "chromium", capabilities: [] } },
          memoryRevisions: [],
        },
        steps: [
          { id: "step_1", sequence: 1, label: "Live step", expected: "Visible", observed: runState === "passed" ? "Visible" : undefined, status: runState === "running" ? "running" : "passed", replayOffsetMs: 1_000, evidenceIds: [] },
        ],
        evidence: [],
      });

      const origFetch = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
        const json = (data: unknown, status = 200) =>
          new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
        if (url.pathname === `/v1/runs/${runId}/location`) return json({ workspaceId: "ws_1", projectId: "prj_1", runId });
        if (url.pathname === `/v1/workspaces/ws_1`) return json({ workspace: { id: "ws_1", name: "Local" }, projects: [{ id: "prj_1", workspaceId: "ws_1", name: "Demo", targetUrl: "http://127.0.0.1:3000" }] });
        if (url.pathname.endsWith("/test-groups")) return json([]);
        if (url.pathname.includes("/versions/")) return json({ id: "tst_1", name: "Clock Test", revision: 1, steps: [] });
        if (url.pathname === `/v1/workspaces/ws_1/projects/prj_1/runs/${runId}`) return json(makeRun());
        if (url.pathname === `/v1/workspaces/ws_1/projects/prj_1/runs/${runId}/events`) {
          const after = Number(url.searchParams.get("after") ?? "0");
          return json(serverEvents.filter((e) => e.sequence > after));
        }
        return json({ code: "not_found" }, 404);
      }) as typeof window.fetch;

      const beforeCounts = ctrl.counts();
      const target = document.getElementById("app")!;
      target.innerHTML = "";
      const comp = mount(RunPage, { target, props: { runId } });
      await sleep(350);

      const durationEl = target.querySelector(".run-header__duration");
      const firstDurationText = durationEl?.textContent?.trim() ?? "";
      const firstStepNode = target.querySelector(".transcript-step");
      const intervalsWhileRunningVisible = ctrl.counts().activeIntervals - beforeCounts.activeIntervals;

      // Wait 1.2s so the live duration ticks while visible
      await sleep(1_250);
      const secondDurationText = durationEl?.textContent?.trim() ?? "";
      const sameStepDomNode = target.querySelector(".transcript-step") === firstStepNode;

      // Hide tab -> live clock interval MUST pause (0 active intervals)
      ctrl.setVisibility("hidden");
      await sleep(100);
      const intervalsWhileHidden = ctrl.counts().activeIntervals - beforeCounts.activeIntervals;

      // Transition Run to terminal while hidden, return to visible -> catches up and stops clock permanently
      runState = "passed";
      serverEvents = [
        ...serverEvents,
        { runId, attemptId: "att_1", sequence: 3, type: "step", stepId: "step_1", at: new Date(base + 12_000).toISOString(), detail: {} },
        { runId, attemptId: "att_1", sequence: 4, type: "terminal", at: new Date(base + 12_000).toISOString(), detail: {} },
      ];
      ctrl.setVisibility("visible");
      await sleep(400);
      const intervalsAfterTerminal = ctrl.counts().activeIntervals - beforeCounts.activeIntervals;
      const terminalBadgeText = target.querySelector(".run-badge")?.textContent?.trim() ?? "";

      unmount(comp);
      const afterUnmount = ctrl.counts();
      window.fetch = origFetch;

      return {
        firstDurationText,
        secondDurationText,
        sameStepDomNode,
        intervalsWhileRunningVisible,
        intervalsWhileHidden,
        intervalsAfterTerminal,
        terminalBadgeText,
        visLeaked: afterUnmount.visListeners - beforeCounts.visListeners,
        intervalsLeaked: afterUnmount.activeIntervals - beforeCounts.activeIntervals,
      };
    });

    assert.equal(runPageResult.intervalsWhileRunningVisible, 1, "active visible Run should run 1 duration interval");
    assert.notEqual(runPageResult.firstDurationText, runPageResult.secondDurationText, "live duration should tick while visible");
    assert.equal(runPageResult.sameStepDomNode, true, "ticking duration must not recreate transcript DOM nodes");
    assert.equal(runPageResult.intervalsWhileHidden, 0, "hidden tab must pause the duration interval");
    assert.equal(runPageResult.intervalsAfterTerminal, 0, "terminal Run must stop the duration interval");
    assert.equal(runPageResult.terminalBadgeText, "PASSED");
    assert.equal(runPageResult.visLeaked, 0);
    assert.equal(runPageResult.intervalsLeaked, 0);

    // 3. platform/RunView: pauses 3s setTimeout poll while hidden, wakes immediately on visible, cleans up on unmount
    const runViewResult = await page.evaluate(async () => {
      const ctrl = (window as any).__testCtrl;
      const { mount, unmount, PlatformRunView } = (window as any).__harness;
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const runId = "run_platform_vis_test";
      let status: "RUNNING" | "PASSED" = "RUNNING";
      let pageFetches = 0;

      const origFetch = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
        if (url.pathname === `/v1/x/runs/${runId}/page`) {
          pageFetches += 1;
          return new Response(
            JSON.stringify({
              run: { id: runId, status, testId: "tst_1", resolvedAt: "2026-12-28T10:00:00.000Z", cancellationRequestedAt: null, outcomeSummary: null },
              test: { name: "Platform RunView Test", enabled: true, steps: [] },
              events: [],
              hasRecording: false,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ code: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
      }) as typeof window.fetch;

      const beforeCounts = ctrl.counts();
      const target = document.getElementById("app")!;
      target.innerHTML = "";
      const comp = mount(PlatformRunView, { target, props: { runId } });
      await sleep(200);
      const fetchesAfterMount = pageFetches;

      // Hide tab before the 3s poll fires -> zero fetches over 3.6s
      ctrl.setVisibility("hidden");
      await sleep(3_600);
      const fetchesWhileHidden = pageFetches - fetchesAfterMount;

      // Flip status to PASSED and return to visible -> immediate catch-up fetch
      status = "PASSED";
      const tWake = performance.now();
      ctrl.setVisibility("visible");
      while (pageFetches === fetchesAfterMount && performance.now() - tWake < 1_500) {
        await sleep(25);
      }
      const wakeLatencyMs = Math.round(performance.now() - tWake);
      await sleep(150);
      const fetchesAfterVisible = pageFetches;

      unmount(comp);
      const afterUnmount = ctrl.counts();
      window.fetch = origFetch;

      return {
        fetchesAfterMount,
        fetchesWhileHidden,
        fetchesAfterVisible,
        wakeLatencyMs,
        visLeaked: afterUnmount.visListeners - beforeCounts.visListeners,
      };
    });

    assert.equal(runViewResult.fetchesAfterMount, 1);
    assert.equal(runViewResult.fetchesWhileHidden, 0, "platform RunView must not poll while hidden");
    assert.equal(runViewResult.fetchesAfterVisible, 2, "platform RunView must fetch immediately when returning to visible");
    assert.ok(runViewResult.wakeLatencyMs < 500, `platform RunView wake should be immediate, took ${runViewResult.wakeLatencyMs}ms`);
    assert.equal(runViewResult.visLeaked, 0, "platform RunView must remove visibilitychange listener on destroy");
  } finally {
    await browser.close();
  }
});
