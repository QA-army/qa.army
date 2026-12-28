// SPDX-License-Identifier: MIT
// Property tests for @qa-army/ui: Run page models, router query preservation, and Svelte 5 SSR invariants.
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { createServer } from "vite";
import { finalDuration, formatCompactDate, formatDuration, isTerminalStatus, resultSummary } from "../src/run-page/run/run-detail-model.ts";
import { projectRecordingAvailability } from "../src/run-page/run/recording-availability.ts";
import { projectRunMediaKind } from "../src/run-page/run/run-presentation.ts";
import type { Run, RunEvent } from "../src/run-page/run/model.ts";

const uiRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// Minimal browser globals for Svelte 5 SSR of RunDetail, RunMedia, and router.svelte.ts.
const g = globalThis as Record<string, unknown>;
g.document ??= { documentElement: { dataset: {} } };
g.window ??= {
  location: { href: "https://app.qa.army/workspace", origin: "https://app.qa.army" },
  addEventListener() {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  history: { replaceState() {}, pushState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};

const vite = await createServer({ root: uiRoot, logLevel: "silent", server: { middlewareMode: true } });
test.after(async () => {
  await vite.close();
});

const { render } = (await vite.ssrLoadModule("svelte/server")) as { render: (comp: unknown, opts: { props: Record<string, unknown> }) => { body: string } };
const { default: RunDetail } = await vite.ssrLoadModule("/src/run-page/run/RunDetail.svelte");
const { default: RunMedia } = await vite.ssrLoadModule("/src/run-page/run/RunMedia.svelte");
const { parseRoute, workspaceHref } = (await vite.ssrLoadModule("/src/lib/router.svelte.ts")) as {
  parseRoute: (url: URL) => Record<string, unknown>;
  workspaceHref: (...args: unknown[]) => string;
};

const makeEvent = (over: Partial<RunEvent>): RunEvent => ({
  eventId: "e1",
  runId: "r1",
  sequence: 1,
  attempt: 1,
  kind: "run.state",
  type: "STARTED",
  outcome: null,
  timestamp: "2026-12-20T00:00:00.000Z",
  elapsedMs: 1000,
  replayOffsetMs: 1000,
  correlation: { stepId: null, actionId: null, assertionId: null },
  safePayload: {},
  ...over,
} as unknown as RunEvent);

test("60710b8: formatCompactDate returns a compact date without a 4-digit year for valid dates and empty string for invalid ones", () => {
  const validTs = fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 11, 31) }).map((ms) => new Date(ms).toISOString());
  const badDate = fc.constantFrom("", "not-a-date", "2026-99-99", "invalid");

  fc.assert(
    fc.property(validTs, badDate, (iso, bad) => {
      const compact = formatCompactDate(iso);
      assert.ok(compact.length > 0);
      assert.doesNotMatch(compact, /\b20\d\d\b/, `compact date should omit 4-digit year: ${compact}`);
      assert.equal(formatCompactDate(bad), "");
    }),
  );
});

test("f0decd9: projectRecordingAvailability and strict Run metrics never invent recordings or durations", () => {
  const status = fc.constantFrom<Run["status"]>("READY", "QUEUED", "RUNNING", "PASSED", "FLAKY", "FAILED", "ERROR", "CANCELLED", "MOCKED");
  const finalization = fc.constantFrom("SUCCEEDED", "FAILED", "NOT_REQUIRED", undefined);
  const attempt = fc.constantFrom(null, 1, 2, 3);
  const protectedStep = fc.boolean();

  fc.assert(
    fc.property(status, finalization, attempt, protectedStep, (st, fin, att, isProtected) => {
      const terminal = isTerminalStatus(st);
      const avail = projectRecordingAvailability({
        terminal,
        recordingFinalization: fin,
        effectiveAttempt: att,
        planSteps: isProtected ? [{ type: "verify_link" }] : [{ type: "act" }],
      });
      if (!terminal) assert.equal(avail.kind, "live");
      else if (fin === "FAILED") assert.equal(avail.kind, "failed");
      else if (att === null) assert.equal(avail.kind, "missing_attempt");
      else if (fin === "NOT_REQUIRED") {
        assert.equal(avail.kind, "omitted");
        assert.equal(avail.reason, isProtected ? "protected_onboarding" : "not_required");
      } else {
        assert.equal(avail.kind, "playable");
        assert.equal(avail.attempt, att);
      }

      // Strict duration & summary never invent numbers when terminal result.final is absent.
      if (terminal) {
        assert.equal(finalDuration([], st), null);
        assert.equal(formatDuration(null), "Not reported");
        assert.deepEqual(resultSummary([], [], true), { passedSteps: null, failedSteps: null, errorSteps: null });
      }
    }),
  );
});

test("98ee976: projectRunMediaKind detects browser runs from replay/console/network evidence or succeeded recording, not only browser.state", () => {
  const attempt = fc.integer({ min: 1, max: 5 });
  const signal = fc.constantFrom(
    makeEvent({ kind: "browser.state" }),
    makeEvent({ kind: "evidence.ready", safePayload: { evidence_kind: "REPLAY" } }),
    makeEvent({ kind: "evidence.ready", safePayload: { evidence_kind: "CONSOLE" } }),
    makeEvent({ kind: "evidence.ready", safePayload: { evidence_kind: "NETWORK" } }),
    makeEvent({ kind: "result.final", safePayload: { recording_finalization: "SUCCEEDED" } }),
  );

  fc.assert(
    fc.property(attempt, signal, (att, ev) => {
      assert.equal(projectRunMediaKind([{ ...ev, attempt: att }], att), "browser");
      assert.equal(projectRunMediaKind([{ ...ev, attempt: att }], null), "unknown");
    }),
  );
});

test("908cdf6: workspaceHref and parseRoute preserve wtab, tab, and entity IDs across round-trips", () => {
  const idArb = fc.option(fc.stringMatching(/^[a-z0-9][a-z0-9_-]{1,16}$/), { nil: null });
  const ptab = fc.constantFrom("overview", "bugs", "accounts", "memory", "skill-review");
  const wtab = fc.constantFrom("projects", "memory", "skill-review", "accounts");

  fc.assert(
    fc.property(idArb, idArb, idArb, idArb, ptab, wtab, (wsId, projId, testId, groupId, tab, wt) => {
      const href = workspaceHref(wsId, projId, testId, tab, groupId, wt);
      const parsed = parseRoute(new URL(href, "https://app.qa.army"));
      assert.equal(parsed.name, "workspace");
      assert.equal(parsed.workspaceId, wsId);
      assert.equal(parsed.wtab, wt);
      if (wt === "projects") {
        assert.equal(parsed.projectId, projId);
        assert.equal(parsed.testId, testId);
        assert.equal(parsed.groupId, groupId);
        assert.equal(parsed.tab, tab);
      } else {
        assert.equal(parsed.projectId, null);
        assert.equal(parsed.testId, null);
      }
    }),
  );
});

const dummyClient = {
  getLiveView: async () => { throw new Error("none"); },
  loadScreenshots: async () => ({ items: [] }),
};

const readyPage = (status: Run["status"], events: RunEvent[] = []) => ({
  kind: "ready" as const,
  connection: "ready" as const,
  warning: null,
  run: {
    id: "run_1",
    status,
    targetOrigin: "https://app.example",
    resolvedAt: "2026-12-27T00:00:00.000Z",
    attempt: 1,
    totalSteps: 1,
  },
  events,
});

test("b5af252: Rerun button never sets an overriding aria-label so its accessible name tracks Starting… and Rerun live", () => {
  const terminalStatus = fc.constantFrom<Run["status"]>("PASSED", "FLAKY", "FAILED", "ERROR", "CANCELLED", "MOCKED");

  fc.assert(
    fc.property(terminalStatus, fc.boolean(), (status, externalRerunning) => {
      const { body } = render(RunDetail, {
        props: {
          page: readyPage(status),
          test: { id: "t1", name: "Checkout", enabled: true, steps: [] },
          client: dummyClient,
          onClose() {},
          onRefresh() {},
          onRerun: async () => {},
          externalRerunning,
        },
      });
      const match = /<button\b[^>]*class="[^"]*\brun-rerun\b[^"]*"[^>]*>/.exec(body);
      assert.ok(match, `expected .run-rerun button for terminal status ${status}`);
      assert.doesNotMatch(match[0], /\baria-label=/, `Rerun button must not override accessible name with aria-label: ${match[0]}`);
      assert.ok(body.includes(externalRerunning ? "Starting…" : "Rerun"));
    }),
    { numRuns: 20 },
  );
});

test("922f844: an exploration shows no verdict/Rerun, neutral steps, and hides dead controls once the browser closes", () => {
  const labelArb = fc.stringMatching(/^[A-Za-z ]{4,24}$/).filter((s) => s.trim().length >= 3);
  const detailArb = fc.stringMatching(/^[A-Za-z0-9 .]{6,40}$/).filter((s) => s.trim().length >= 4);

  fc.assert(
    fc.property(labelArb, detailArb, fc.boolean(), fc.constantFrom<"PASSED" | "SKIPPED">("PASSED", "SKIPPED"), (label, detail, active, stepOutcome) => {
      const stepEvents: RunEvent[] = [
        makeEvent({
          eventId: "e1",
          sequence: 1,
          kind: "step.state",
          type: "STARTED",
          outcome: null,
          correlation: { stepId: "s1", actionId: null, assertionId: null },
          safePayload: { step: { position: 1, title: "Open pricing", type: "ACT", enabled: true } },
        }),
        makeEvent({
          eventId: "e2",
          sequence: 2,
          kind: "step.state",
          type: "COMPLETED",
          outcome: stepOutcome,
          correlation: { stepId: "s1", actionId: null, assertionId: null },
          safePayload: { step: { position: 1, title: "Open pricing", type: "ACT", enabled: true } },
        }),
      ];

      const { body: detailHtml } = render(RunDetail, {
        props: {
          page: readyPage(active ? "RUNNING" : "PASSED", stepEvents),
          test: { id: "t1", name: "Explore site", enabled: true, steps: [] },
          client: dummyClient,
          onClose() {},
          onRefresh() {},
          onRerun: async () => {},
          exploration: { active, label, detail },
        },
      });
      assert.ok(detailHtml.includes(label), "exploration label must render");
      assert.ok(!detailHtml.includes("run-rerun"), "exploration must never show Rerun button");
      assert.ok(!detailHtml.includes("run-badge--passed"), "exploration must never show a PASSED verdict badge");
      assert.ok(!detailHtml.includes("run-badge--failed"), "exploration must never show a FAILED verdict badge");
      assert.ok(detailHtml.includes("Exploration steps"), "exploration heading must be neutral");
      const expectedStepWord = stepOutcome === "PASSED" ? "DONE" : "NOT COMPLETED";
      assert.ok(detailHtml.includes(expectedStepWord), `exploration step must render neutral label ${expectedStepWord}`);

      const { body: mediaHtml } = render(RunMedia, {
        props: {
          runs: dummyClient,
          runId: "run_explore",
          mediaKind: "browser",
          attempt: 1,
          terminal: false,
          liveViewReady: false,
          selectedOffsetMs: null,
          selectedStepId: null,
          seekVersion: 0,
          timeline: [],
          totalSteps: 1,
          elapsedMs: null,
          exploration: { active, label, detail },
          onSelect() {},
          onPlayback() {},
        },
      });
      assert.ok(mediaHtml.includes(detail), "exploration detail must show when no frame is rendered");
      assert.equal(mediaHtml.includes("Live View controls"), active, "closed exploration must hide dead Live View controls");
    }),
    { numRuns: 20 },
  );
});
