// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

// Projects the local /v1 Run record and its events onto the shared Run page model
// (run-page/run/model.ts). The Run record stays the only source of truth: every step
// row, outcome, offset and screenshot below is read from it, never inferred.

import { api, ApiError, type Evidence, type Run as LocalRun, type RunEvent as LocalEvent } from "../lib/api";
import { accessStatus, safeMediaUrl } from "../lib/model";
import { sha256Hex } from "../lib/receipt";
import type {
  BrowserDebuggerRecord, BrowserMetrics, EvidenceArtifact, EvidenceType, LiveViewCapability, ReplayVideo, Run, RunClient, RunConnection,
  RunEvent, RunFeedback, RunMetric, RunOutcome, RunPageState, RunScreenshot, RunStatus, RunTest,
} from "./run/model";

const STATUS: Record<LocalRun["state"], RunStatus> = {
  queued: "QUEUED", running: "RUNNING", passed: "PASSED", failed: "FAILED", error: "ERROR", cancelled: "CANCELLED",
  // An unknown state is not a verdict: the page keeps following and says so.
  unknown: "RUNNING",
};
const STEP_OUTCOME: Partial<Record<LocalRun["steps"][number]["status"], RunOutcome>> = {
  passed: "PASSED", failed: "FAILED", error: "ERROR", skipped: "SKIPPED",
};
const EVIDENCE_TYPE: Record<Evidence["kind"], EvidenceType> = {
  screenshot: "screenshot", transcript: "command_journal", trace: "state_trace", video: "replay", report: "manifest",
};

const time = (value: string) => Date.parse(value);

/** The Run page's view of a local Run: the transcript events the shared projection reads. */
export function projectLocalRun(run: LocalRun, events: readonly LocalEvent[], now: number): { run: Run; events: RunEvent[]; test: RunTest } {
  const ordered = [...events].filter(event => event.runId === run.runId).sort((a, b) => a.sequence - b.sequence);
  const started = ordered.find(event => event.type === "started")?.at ?? run.createdAt;
  const origin = time(started);
  const elapsed = (at: string) => Math.max(0, time(at) - origin);
  const out: RunEvent[] = [];
  let sequence = 0;
  const push = (event: Omit<RunEvent, "runId" | "sequence" | "attempt">) => {
    sequence += 1;
    out.push({ ...event, runId: run.runId, sequence, attempt: 1 });
  };
  const correlation = (stepId: string | null, assertionId: string | null = null) => ({ stepId, actionId: null, assertionId });

  if (run.live && accessStatus(run.live, now).kind === "open") {
    push({ eventId: `${run.runId}:live`, elapsedMs: 0, replayOffsetMs: null, kind: "browser.state", type: "LIVE_VIEW_READY", phase: null, state: null, outcome: null, correlation: correlation(null), safePayload: {} });
  }

  const stepEventsByStep = new Map<string, LocalEvent[]>();
  for (const event of ordered) {
    if (event.type === "step" && event.stepId) {
      let list = stepEventsByStep.get(event.stepId);
      if (!list) {
        list = [];
        stepEventsByStep.set(event.stepId, list);
      }
      list.push(event);
    }
  }
  const evidenceById = new Map<string, Evidence>();
  for (const item of run.evidence) {
    if (!evidenceById.has(item.id)) evidenceById.set(item.id, item);
  }

  const steps = [...run.steps].sort((a, b) => a.sequence - b.sequence);
  for (const step of steps) {
    const stepEvents = stepEventsByStep.get(step.id) ?? [];
    const outcome = STEP_OUTCOME[step.status] ?? null;
    if (step.status === "pending" || (step.status === "unknown" && stepEvents.length === 0)) continue;
    const snapshot = { step: { position: step.sequence, title: step.label, type: "VERIFY", enabled: true } };
    const offset = step.replayOffsetMs ?? null;
    const startAt = stepEvents[0]?.at ?? started;
    if (step.status !== "skipped") {
      push({ eventId: `${step.id}:started`, elapsedMs: elapsed(startAt), replayOffsetMs: offset, kind: "step.state", type: "STARTED", phase: "STARTED", state: null, outcome: null, correlation: correlation(step.id), safePayload: snapshot });
      if (step.substeps?.length) {
        const endAt = elapsed(stepEvents.at(-1)?.at ?? startAt);
        for (const sub of step.substeps) {
          const subElapsed = sub.startedAtMs !== undefined && sub.startedAtMs !== null ? Math.max(0, sub.startedAtMs - origin) : endAt;
          push({
            eventId: `${step.id}:${sub.id}`,
            elapsedMs: subElapsed,
            replayOffsetMs: sub.replayOffsetMs ?? offset,
            kind: sub.kind,
            type: sub.type,
            phase: "COMPLETED",
            state: null,
            outcome: sub.status as RunOutcome,
            correlation: {
              stepId: step.id,
              actionId: sub.kind === "action" ? sub.id : null,
              assertionId: sub.kind === "assertion" ? sub.id : null,
            },
            safePayload: {
              summary: sub.summary,
              ...(sub.source ? { source: sub.source } : {}),
              ...(sub.tag ? { tag: sub.tag } : {}),
              ...(sub.decision ? { decision: sub.decision } : {}),
              ...(sub.tookMs !== undefined ? { took_ms: sub.tookMs } : {}),
              ...(sub.tokens ? { tokens: sub.tokens } : {}),
              ...(sub.code ? { code: sub.code } : {}),
              ...(sub.reasoning ? { reasoning: sub.reasoning } : {}),
              ...(sub.reason ? { reason: sub.reason } : {}),
              ...(sub.expectation ? { expectation: sub.expectation } : {}),
              ...(sub.actualSummary ? { actual_summary: sub.actualSummary } : {}),
              ...(sub.judgedFrom ? { judged_from: sub.judgedFrom } : {}),
              ...(sub.logCheck ? { log_check: sub.logCheck } : {}),
            },
          });
        }
      } else {
        const assertion = { expectation: step.expected, actual_summary: step.observed ?? null, summary: step.observed ?? step.expected };
        push({ eventId: `${step.id}:verify`, elapsedMs: elapsed(stepEvents.at(-1)?.at ?? startAt), replayOffsetMs: offset, kind: "assertion", type: "TEXT_VISIBLE", phase: outcome ? "COMPLETED" : "STARTED", state: null, outcome: outcome && outcome !== "SKIPPED" ? outcome : null, correlation: correlation(step.id, `${step.id}:verify`), safePayload: assertion });
      }
    }
    for (const id of step.evidenceIds) {
      const item = evidenceById.get(id);
      if (item?.kind !== "screenshot") continue;
      push({ eventId: `${step.id}:evidence:${id}`, elapsedMs: elapsed(stepEvents.at(-1)?.at ?? startAt), replayOffsetMs: offset, kind: "evidence.ready", type: "CAPTURED", phase: null, state: null, outcome: null, correlation: correlation(step.id), safePayload: { evidence_kind: "SCREENSHOT", evidence_id: id } });
    }
    if (outcome) {
      push({ eventId: `${step.id}:completed`, elapsedMs: elapsed(stepEvents.at(-1)?.at ?? startAt), replayOffsetMs: offset, kind: "step.state", type: "COMPLETED", phase: "COMPLETED", state: null, outcome, correlation: correlation(step.id), safePayload: snapshot });
    }
  }

  const status = STATUS[run.state];
  const terminalEvent = ordered.find(event => event.type === "terminal");
  if (["PASSED", "FAILED", "ERROR", "CANCELLED"].includes(status)) {
    let passedSteps = 0;
    let failedSteps = 0;
    let errorSteps = 0;
    for (const step of steps) {
      if (step.status === "passed") passedSteps += 1;
      else if (step.status === "failed") failedSteps += 1;
      else if (step.status === "error") errorSteps += 1;
    }
    push({ eventId: `${run.runId}:final`, elapsedMs: elapsed(terminalEvent?.at ?? run.updatedAt), replayOffsetMs: null, kind: "result.final", type: status, phase: null, state: null, outcome: null, correlation: correlation(null), safePayload: { passed_steps: passedSteps, failed_steps: failedSteps, error_steps: errorSteps } });
  } else if (status === "RUNNING") {
    // The header clock: wall time since the Run started, until the record settles.
    push({ eventId: `${run.runId}:clock`, elapsedMs: Math.max(0, now - origin), replayOffsetMs: null, kind: "run.state", type: "RUNNING", phase: null, state: null, outcome: null, correlation: correlation(null), safePayload: {} });
  }

  const cancellation = ordered.find(event => event.type === "cancel_requested");
  return {
    run: {
      id: run.runId,
      status,
      testId: run.admission.testId,
      resolvedAt: run.createdAt,
      cancellationRequestedAt: cancellation?.at ?? null,
      outcomeSummary: null,
      ...(run.handoff ? { handoff: run.handoff } : {}),
    },
    events: out,
    test: {
      name: run.admission.testId,
      enabled: true,
      steps: steps.map((step, index) => ({ id: step.id, position: index, type: "VERIFY", instruction: step.label, enabled: true })),
    },
  };
}

export function localPageState(run: LocalRun | null, events: readonly LocalEvent[], now: number, connection: RunConnection, warning: string | null): { page: RunPageState; test: RunTest | null } {
  if (!run) return { page: { kind: "loading", forbidden: false, message: "", connection, warning, run: null, events: [] }, test: null };
  const projected = projectLocalRun(run, events, now);
  const unknown = run.state === "unknown" ? "The local API reports this Run's state as unknown. It is not a verdict." : null;
  return { page: { kind: "ready", forbidden: false, message: "", connection, warning: warning ?? unknown, run: projected.run, events: projected.events }, test: projected.test };
}

/** Run facts for the diagnostics panel: what the receipt binds, in the local API's own words. */
export function localRunMetrics(run: LocalRun): RunMetric[] {
  return [
    { label: "Engine", value: `${run.admission.engine.adapter.name} ${run.admission.engine.adapter.target}` },
    { label: "Test revision", value: String(run.admission.testRevision) },
    { label: "Attempt", value: run.attemptId },
    { label: "Candidate", value: run.admission.candidate.revision },
    { label: "Context digest", value: run.admission.contextDigest.slice(0, 16) },
    { label: "Evidence", value: run.evidenceState },
    { label: "Replay", value: run.replayState },
    { label: "Cleanup", value: run.cleanupState },
    { label: "Receipt", value: run.receiptState },
  ];
}

const MAX_SCREENSHOT = 12 * 1024 * 1024;
const MAX_REPLAY = 512 * 1024 * 1024;

function artifact(item: Evidence): EvidenceArtifact {
  return { evidenceId: item.id, runId: item.runId, attempt: 1, replayPart: null, type: EVIDENCE_TYPE[item.kind], mediaType: item.mediaType, sha256: item.sha256, byteSize: item.bytes, capturedAt: "" };
}

/** Bytes of one listed evidence file, checked against its recorded size and SHA-256 before use. */
async function verifiedBytes(run: LocalRun, item: Evidence, limit: number): Promise<Uint8Array> {
  if (item.runId !== run.runId || item.bytes > limit) throw new Error("Evidence does not belong to this Run or is too large.");
  const bytes = await api.getEvidenceBytes(run, item.id);
  const digest = await sha256Hex(bytes);
  if (bytes.length !== item.bytes || (digest !== null && digest !== item.sha256)) throw new Error("Evidence bytes do not match the Run record.");
  return bytes;
}

const FEEDBACK_KEY = "qa-army-run-feedback";
function readFeedback(): Record<string, RunFeedback> {
  try { return JSON.parse(window.localStorage.getItem(FEEDBACK_KEY) ?? "{}") as Record<string, RunFeedback>; } catch { return {}; }
}

/** The page's evidence client over the local API. `current` returns the latest Run record. */
export function createLocalRunClient(current: () => LocalRun | null): RunClient {
  const runFor = (runId: string) => {
    const run = current();
    if (!run || run.runId !== runId) throw new ApiError("missing", 404, null, "This Run is not loaded.");
    return run;
  };
  const noMetrics: BrowserMetrics = { creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null };
  return {
    async loadScreenshots(runId, evidenceIds) {
      const run = runFor(runId);
      const shots: RunScreenshot[] = [];
      for (const id of evidenceIds) {
        const item = run.evidence.find(candidate => candidate.id === id);
        if (!item || item.kind !== "screenshot" || !item.mediaType.startsWith("image/")) continue;
        shots.push({ evidence: artifact(item), bytes: await verifiedBytes(run, item, MAX_SCREENSHOT) });
      }
      return shots;
    },
    async loadReplayVideo(runId): Promise<ReplayVideo> {
      const run = runFor(runId);
      const url = run.replay && accessStatus(run.replay, Date.now()).kind === "open" ? safeMediaUrl(run.replay.url) : null;
      const item = run.evidence.find(candidate => candidate.kind === "video" && (url?.endsWith(`/evidence/${encodeURIComponent(candidate.id)}`) || url?.endsWith(`/evidence/${candidate.id}`)))
        ?? (run.replayState === "ready" ? run.evidence.find(candidate => candidate.kind === "video") : undefined);
      if (!item || (item.mediaType !== "video/mp4" && item.mediaType !== "video/webm")) throw new Error("No replay recording is available for this Run.");
      return { bytes: await verifiedBytes(run, item, MAX_REPLAY), mediaType: item.mediaType, sha256: item.sha256 };
    },
    async getLiveView(runId): Promise<LiveViewCapability> {
      const run = runFor(runId);
      const live = accessStatus(run.live, Date.now());
      const url = live.kind === "open" ? safeMediaUrl(live.url) : null;
      if (!url || live.kind !== "open") throw new Error(live.kind === "expired" ? "Live View access expired. Reload the Run." : "This Run offers no Live View.");
      return { url, expiresAt: (live.expiresAt ?? new Date(Date.now() + 3_600_000)).toISOString(), viewport: { width: 1280, height: 800 } };
    },
    async loadDebugger(runId, type): Promise<readonly BrowserDebuggerRecord[]> {
      const run = runFor(runId);
      const item = run.evidence.find(candidate => candidate.id === type && candidate.kind === "trace" && candidate.mediaType === "application/x-ndjson");
      if (!item || item.bytes === 0) return [];
      const bytes = await verifiedBytes(run, item, 16 * 1024 * 1024);
      const text = new TextDecoder().decode(bytes);
      const records: BrowserDebuggerRecord[] = [];
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as BrowserDebuggerRecord;
        records.push(parsed);
      }
      return records;
    },
    async loadMetrics() { return noMetrics; },
    // Self-hosted: feedback stays in this browser.
    async getFeedback(runId) { return readFeedback()[runId] ?? null; },
    async setFeedback(runId, useful) {
      const all = readFeedback();
      const at = new Date().toISOString();
      const value: RunFeedback = { runId, useful, createdAt: all[runId]?.createdAt ?? at, updatedAt: at };
      all[runId] = value;
      try { window.localStorage.setItem(FEEDBACK_KEY, JSON.stringify(all)); } catch { /* private mode: still shown this session */ }
      return value;
    },
  };
}
