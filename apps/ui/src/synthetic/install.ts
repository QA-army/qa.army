// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

// Synthetic preview API. Loaded only by `vite --mode synthetic`; production builds exclude it.
// It answers the same /v1 routes as the local API from the contract's example fixtures plus a
// second synthetic Project, so every screen state can be exercised without a running service.
// Nothing here is evidence of real execution.

import type { components } from "@qa-army/contracts";
import workspaceExample from "@qa-army/contracts/examples/workspace.json";
import testExample from "@qa-army/contracts/examples/test.json";
import memoryExample from "@qa-army/contracts/examples/memory.json";
import runExample from "@qa-army/contracts/examples/run.json";
import eventsExample from "@qa-army/contracts/examples/events.json";
import receiptExample from "@qa-army/contracts/examples/receipt.json";
import observation from "@qa-army/contracts/examples/evidence/observation.txt?raw";

type S = components["schemas"];
type Run = S["Run"];
type RunEvent = S["RunEvent"];

const WS = "workshop";
const COURSES = "course-studio";
const ORIGIN = "https://courses.example.test";
const START_KEY = "qa-army-synthetic-start";
const encoder = new TextEncoder();

async function sha256(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function screenshot(heading: string, note: string): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = 640; canvas.height = 400;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, 640, 400);
    g.fillStyle = "#eeeeee"; g.fillRect(0, 0, 640, 40);
    g.fillStyle = "#333333"; g.font = "600 28px sans-serif"; g.fillText(heading, 32, 110);
    g.font = "16px sans-serif"; g.fillStyle = "#666666"; g.fillText(note, 32, 150);
    g.fillStyle = "#c00000"; g.font = "600 14px monospace"; g.fillText("SYNTHETIC PREVIEW IMAGE", 32, 370);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return new Uint8Array(await (blob ?? new Blob()).arrayBuffer());
}

const source = (path: string, excerpt: string, digit: string) => ({ url: ORIGIN + path, excerpt, digest: digit.repeat(64), observedAt: "2026-01-02T09:00:00Z" });

const courseProject: S["Project"] = { id: COURSES, workspaceId: WS, name: "Course studio", origin: ORIGIN };
const courseTestV1: S["TestVersion"] = {
  id: "create-course", workspaceId: WS, projectId: COURSES, revision: 1, name: "Create a draft course",
  contextDigest: "3".repeat(64), memoryRevisions: [{ id: "course-words", revision: 1 }],
  steps: [{ id: "open-form", label: "Open the new course form", url: ORIGIN + "/courses/new", expectedText: "New course", source: source("/courses/new", "New course", "4") }],
};
const courseTest: S["TestVersion"] = {
  ...courseTestV1, revision: 2,
  steps: [
    ...courseTestV1.steps,
    { id: "save-draft", label: "Save the course as a draft", url: ORIGIN + "/courses/new", expectedText: "Draft saved", source: source("/courses/new", "Draft saved", "5") },
  ],
};
const courseMemory: S["Memory"][] = [
  { id: "course-words", workspaceId: WS, projectId: COURSES, revision: 1, state: "approved", text: "Instructors call an unpublished course a Draft and save it with Save draft.", sources: [source("/courses/new", "Save draft", "6")] },
  { id: "lesson-words", workspaceId: WS, projectId: COURSES, revision: 1, state: "proposed", text: "Each course is split into Lessons.", sources: [source("/courses/new", "Add lesson", "7")] },
];

// The worker copies the pinned revisions onto a Run as it starts.
const suppliedCourseMemory = courseMemory.filter((item) => courseTest.memoryRevisions.some((pin) => pin.id === item.id && pin.revision === item.revision));

function courseAdmission(key: string): S["Admission"] {
  return {
    workspaceId: WS, projectId: COURSES, testId: courseTest.id, testRevision: 2, contextDigest: courseTest.contextDigest,
    memoryRevisions: courseTest.memoryRevisions,
    candidate: { revision: "c".repeat(40), artifactDigest: "d".repeat(64), previewUrl: ORIGIN + "/courses/new" },
    engine: { name: "temporal", version: "example-1", adapter: { name: "e2e", version: "example-1", target: "web", capabilities: ["navigate", "assertText", "live", "screenshot"] } },
    spend: { unit: "run", units: 0, reservationId: "local-" + key },
    idempotencyKey: key,
  };
}

interface Stored { run: Run; events: RunEvent[]; files: Map<string, { bytes: Uint8Array; type: string }>; receipt: S["Receipt"] | null }

function event(run: Pick<Run, "workspaceId" | "projectId" | "runId" | "attemptId">, sequence: number, type: RunEvent["type"], at: string, extra: Partial<RunEvent> = {}): RunEvent {
  return { workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId, attemptId: run.attemptId, sequence, at, type, ...extra };
}

function receiptFor(run: Run): S["Receipt"] {
  return {
    schemaVersion: "1", workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId, attemptId: run.attemptId,
    admission: run.admission, verdict: run.state as S["Receipt"]["verdict"], finishedAt: run.updatedAt,
    steps: run.steps, evidence: run.evidence, cleanup: "complete", integrity: "sha256-manifest",
  };
}

export async function installSyntheticApi() {
  const runs = new Map<string, Stored>();
  const exampleRun: Run = { ...(runExample as Run), suppliedMemory: [memoryExample as S["Memory"]] };
  runs.set(exampleRun.runId, {
    run: exampleRun, events: eventsExample as RunEvent[], receipt: receiptExample as S["Receipt"],
    files: new Map([["transcript", { bytes: encoder.encode(observation), type: "text/plain" }]]),
  });

  // A failed course Run: an observed mismatch, expired live access and an expired replay.
  const failedBase = { workspaceId: WS, projectId: COURSES, runId: "run-course-failed", attemptId: "attempt-1" };
  const failedShots = await Promise.all([
    { id: "shot-form", stepId: "open-form", file: "open-form.png", heading: "New course", note: "Course title, Lessons, Save draft" },
    { id: "shot-title", stepId: "save-draft", file: "enter-title.png", heading: "New course", note: "Course title: Intro to pottery" },
    { id: "shot-save", stepId: "save-draft", file: "save-draft.png", heading: "New course", note: "Status: Untitled draft" },
  ].map(async ({ heading, note, ...shot }) => ({ ...shot, bytes: await screenshot(heading, note) })));
  const failed: Run = {
    ...failedBase, admission: courseAdmission("course-failed"), suppliedMemory: suppliedCourseMemory, state: "failed",
    createdAt: "2026-01-03T10:00:00Z", updatedAt: "2026-01-03T10:01:10Z",
    steps: [
      { id: "open-form", sequence: 1, label: "Open the new course form", expected: "New course", status: "passed", observed: "New course", evidenceIds: ["shot-form"] },
      { id: "save-draft", sequence: 2, label: "Save the course as a draft", expected: "Draft saved", status: "failed", observed: "Untitled draft", evidenceIds: ["shot-title", "shot-save"] },
    ],
    evidence: await Promise.all(failedShots.map(async ({ id, stepId, file, bytes }) => ({ ...failedBase, id, stepId, kind: "screenshot" as const, file, mediaType: "image/png", bytes: bytes.length, sha256: await sha256(bytes) }))),
    evidenceState: "ready", replayState: "ready", cleanupState: "complete", receiptState: "available",
    live: { url: ORIGIN + "/live/expired", expiresAt: "2026-01-03T10:05:00Z" },
    replay: { url: `/v1/workspaces/${WS}/projects/${COURSES}/runs/run-course-failed/evidence/replay`, expiresAt: "2026-01-04T10:00:00Z" },
    lastSequence: 0,
  };
  const failedEvents = (["admitted", "started", "step", "step", "evidence", "terminal", "cleanup", "receipt"] as const)
    .map((type, index) => event(failedBase, index + 1, type, failed.updatedAt, type === "step" ? { stepId: index === 2 ? "open-form" : "save-draft" } : type === "terminal" ? { detail: "Observed text did not match." } : {}));
  failed.lastSequence = failedEvents.length;
  runs.set(failed.runId, { run: failed, events: failedEvents, receipt: receiptFor(failed), files: new Map(failedShots.map(({ id, bytes }) => [id, { bytes, type: "image/png" }])) });

  // A course Run cancelled in the queue: it never started, so its facts were never copied onto it.
  const cancelledBase = { workspaceId: WS, projectId: COURSES, runId: "run-course-cancelled", attemptId: "attempt-1" };
  const cancelled: Run = {
    ...cancelledBase, admission: courseAdmission("course-cancelled"), state: "cancelled",
    createdAt: "2026-01-03T11:00:00Z", updatedAt: "2026-01-03T11:00:05Z",
    steps: courseTest.steps.map(({ id, label, expectedText }, index) => ({ id, sequence: index + 1, label, expected: expectedText, status: "skipped" as const, evidenceIds: [] })),
    evidence: [], evidenceState: "unavailable", replayState: "unavailable", cleanupState: "complete", receiptState: "available",
    lastSequence: 4,
  };
  const cancelledEvents = (["admitted", "terminal", "cleanup", "receipt"] as const)
    .map((type, index) => event(cancelledBase, index + 1, type, cancelled.updatedAt, type === "terminal" ? { detail: "Cancelled before execution." } : {}));
  runs.set(cancelled.runId, { run: cancelled, events: cancelledEvents, receipt: receiptFor(cancelled), files: new Map() });

  // A course Run that progresses in real time; the start survives reload to test deep-link restore.
  const liveShot = await screenshot("New course", "Status: Draft saved");
  const liveShotSha = await sha256(liveShot);
  let start = Number(sessionStorage.getItem(START_KEY));
  if (!Number.isFinite(start) || start <= 0) { start = Date.now(); sessionStorage.setItem(START_KEY, String(start)); }
  const liveBase = { workspaceId: WS, projectId: COURSES, runId: "run-course-live", attemptId: "attempt-1" };
  const liveFiles = new Map([["shot-draft", { bytes: liveShot, type: "image/png" }]]);
  function liveRun(): Stored {
    const t = (Date.now() - start) / 1000;
    const at = (s: number) => new Date(start + s * 1000).toISOString();
    const evidence: S["Evidence"] = { ...liveBase, id: "shot-draft", stepId: "save-draft", kind: "screenshot", file: "draft-saved.png", mediaType: "image/png", bytes: liveShot.length, sha256: liveShotSha };
    const timeline: [number, RunEvent["type"], Partial<RunEvent>][] = [
      [0, "admitted", {}], [4, "started", {}], [8, "step", { stepId: "open-form" }], [14, "step", { stepId: "save-draft" }],
      [15, "evidence", { stepId: "save-draft" }], [16, "terminal", {}], [20, "cleanup", {}], [26, "receipt", {}],
    ];
    const events = timeline.filter(([s]) => t >= s).map(([s, type, extra], index) => event(liveBase, index + 1, type, at(s), extra));
    const step1 = t >= 8 ? { status: "passed" as const, observed: "New course" } : { status: (t >= 4 ? "running" : "pending") as S["Step"]["status"] };
    const step2 = t >= 14 ? { status: "passed" as const, observed: "Draft saved", evidenceIds: ["shot-draft"] } : { status: (t >= 8 ? "running" : "pending") as S["Step"]["status"] };
    const steps: S["Step"][] = t < 4 ? [] : [
      { id: "open-form", sequence: 1, label: "Open the new course form", expected: "New course", evidenceIds: [], ...step1 },
      ...(t >= 8 ? [{ id: "save-draft", sequence: 2, label: "Save the course as a draft", expected: "Draft saved", evidenceIds: [], ...step2 }] : []),
    ];
    const run: Run = {
      ...liveBase, admission: courseAdmission("course-live"),
      ...(t >= 4 ? { suppliedMemory: suppliedCourseMemory } : {}),
      state: t < 4 ? "queued" : t < 16 ? "running" : "passed",
      createdAt: at(0), updatedAt: at(Math.min(t, 26)), steps,
      evidence: t >= 15 ? [evidence] : [],
      evidenceState: t < 16 ? "pending" : t < 20 ? "finalizing" : "ready",
      replayState: t < 20 ? "pending" : "unavailable",
      cleanupState: t < 20 ? "pending" : "complete",
      receiptState: t < 26 ? "pending" : "available",
      ...(t >= 4 && t < 16 ? { live: { url: ORIGIN + "/live/session", expiresAt: at(12) } } : {}),
      lastSequence: events.length,
    };
    return { run, events, files: liveFiles, receipt: t >= 26 ? receiptFor(run) : null };
  }

  const control = { offline: false, restart() { sessionStorage.removeItem(START_KEY); location.reload(); } };
  (window as unknown as { qaArmySynthetic: typeof control }).qaArmySynthetic = control;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const problem = (status: number, code: string, message: string) => json(status, { code, message });
  const find = (runId: string): Stored | null => runId === "run-course-live" ? liveRun() : runs.get(runId) ?? null;
  const projects = [...(workspaceExample as S["WorkspaceView"]).projects, courseProject];

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/v1/")) return realFetch(input, init);
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (control.offline) throw new TypeError("Synthetic network failure");
    const method = (init?.method ?? "GET").toUpperCase();
    const parts = url.pathname.split("/").slice(2).map(decodeURIComponent);

    if (parts[0] === "runs" && parts[2] === "location" && parts.length === 3) {
      if (parts[1] === "run-denied") return problem(403, "scope_denied", "This Run belongs to a Workspace you cannot read.");
      const stored = find(parts[1] ?? "");
      return stored ? json(200, { workspaceId: stored.run.workspaceId, projectId: stored.run.projectId, runId: stored.run.runId }) : problem(404, "not_found", "The scoped resource does not exist.");
    }
    if (parts[0] !== "workspaces") return problem(404, "not_found", "Unknown API path.");
    if (parts.length === 1) return json(200, [(workspaceExample as S["WorkspaceView"]).workspace]);
    if (parts[1] !== WS) return problem(404, "not_found", "The scoped resource does not exist.");
    if (parts.length === 2) return json(200, { workspace: (workspaceExample as S["WorkspaceView"]).workspace, projects });
    const allTests: S["TestVersion"][] = [testExample as S["TestVersion"], courseTest, courseTestV1];
    const allMemories: S["Memory"][] = [memoryExample as S["Memory"], ...courseMemory];
    if (parts[2] === "memory" && parts.length === 3) return json(200, allMemories);
    if (parts[2] === "memory" && parts[3] === "context" && parts.length === 4) {
      const tests: S["TestVersionSummary"][] = allTests.map(({ id, projectId: pid, revision, name, memoryRevisions, testAccountId }) => ({
        id, projectId: pid, revision, name, memoryRevisions, ...(testAccountId ? { testAccountId } : {}),
      }));
      return json(200, { memories: allMemories, testAccounts: [], tests, provenanceRunProjects: {} });
    }
    if (parts[2] === "test-accounts" && parts.length === 3) return json(200, []);
    const projectId = parts[3];
    if (parts[2] !== "projects" || !projects.some((item) => item.id === projectId)) return problem(404, "not_found", "The scoped resource does not exist.");
    const resource = parts[4];
    if (resource === "tests") {
      const list = projectId === COURSES ? [courseTestV1, courseTest] : [testExample as S["TestVersion"]];
      if (parts.length === 5) return json(200, list);
      if (parts.length === 8 && parts[6] === "versions") {
        const rev = Number(parts[7]);
        const found = list.find((item) => item.id === parts[5] && item.revision === rev);
        return found ? json(200, found) : problem(404, "not_found", "The scoped resource does not exist.");
      }
    }
    if (resource === "memory" && parts.length === 5) return json(200, projectId === COURSES ? courseMemory : [memoryExample]);
    if (resource === "test-accounts" && parts.length === 5) return json(200, []);
    if (resource !== "runs") return problem(404, "not_found", "Unknown API path.");
    if (parts.length === 5) {
      const list = ["run-example", "run-course-failed", "run-course-cancelled", "run-course-live"].map(find).filter((item): item is Stored => item !== null && item.run.projectId === projectId).map((item) => item.run);
      return json(200, list);
    }
    const stored = find(parts[5] ?? "");
    if (!stored || stored.run.projectId !== projectId) return problem(404, "not_found", "The scoped resource does not exist.");
    const { run } = stored;
    if (parts.length === 6) return json(200, run);
    if (parts[6] === "events" && parts.length === 7) {
      const after = Number(url.searchParams.get("after") ?? "0");
      return json(200, stored.events.filter((item) => item.sequence > after));
    }
    if (parts[6] === "receipt" && parts.length === 7) return stored.receipt ? json(200, stored.receipt) : problem(404, "receipt_unavailable", "No receipt is available yet.");
    if (parts[6] === "cancel" && method === "POST") return json(202, run);
    if (parts[6] === "evidence" && parts.length === 8) {
      const file = stored.files.get(parts[7] ?? "");
      if (!file) return problem(404, "not_found", "The scoped resource does not exist.");
      return new Response(file.bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": file.type } });
    }
    return problem(404, "not_found", "Unknown API path.");
  };

  // <img> and <video> requests bypass fetch, so serve synthetic evidence through blob URLs.
  // The Run page asks for scoped evidence paths; map them once the DOM requests them.
  const observer = new MutationObserver(() => {
    for (const element of document.querySelectorAll<HTMLImageElement | HTMLSourceElement | HTMLVideoElement>("img[src^='/v1/'], video[src^='/v1/'], source[src^='/v1/']")) {
      const src = element.getAttribute("src") ?? "";
      const parts = src.split("/").map(decodeURIComponent);
      const stored = find(parts[7] ?? "");
      const file = stored?.files.get(parts[9] ?? "");
      if (file) element.setAttribute("src", URL.createObjectURL(new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.type })));
      else element.setAttribute("src", "data:,");
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
}
