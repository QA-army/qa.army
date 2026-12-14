// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { validateContract } from "../index.js";

const examples = new URL("../examples/", import.meta.url);
const load = async (name) => JSON.parse(await readFile(new URL(name + ".json", examples), "utf8"));
const pairs = {workspace:"WorkspaceView", project:"Project", test:"TestVersion", memory:"Memory", admission:"Admission", queued:"Run", run:"Run", receipt:"Receipt"};
for (const [file, type] of Object.entries(pairs)) validateContract(type, await load(file));
const run = await load("run");
const events = await load("events");
for (const event of events) validateContract("RunEvent", event);
assert.deepEqual(events.map(e => e.sequence), [1, 2, 3, 4, 5, 6]);
assert.equal(events.at(-1).sequence, run.lastSequence);
const receipt = await load("receipt");
assert.deepEqual(receipt.steps, run.steps);
assert.deepEqual(receipt.admission, run.admission);
for (const artifact of receipt.evidence) {
  const bytes = await readFile(new URL("evidence/" + artifact.file, examples));
  assert.equal(bytes.length, artifact.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), artifact.sha256);
}
assert.throws(() => validateContract("Run", { ...run, state: "success-ish" }));
assert.throws(() => validateContract("Candidate", { ...run.admission.candidate, revision: "unknown" }));
assert.throws(() => validateContract("Evidence", { ...receipt.evidence[0], file: "../observation.txt" }));
const memory = await load("memory");
assert.throws(() => validateContract("Memory", { ...memory, state: "unreviewed" }));

const validMapping = {
  schemaVersion: "step-handoff-mapping.v1",
  mappingId: "shm_demo_1",
  workspaceId: run.workspaceId,
  projectId: run.projectId,
  consumerTestId: "tst_open_integrations",
  consumerTestVersion: 1,
  prerequisiteSummary: "Requires an accessible Project in the Workspace.",
  sourceTestId: "tst_onboard_project",
  sourceTestName: "Onboard a new Project",
  sourceTestVersion: 1,
  includedStepIds: ["stp_1", "stp_2", "stp_3", "stp_4"],
  includedStepOrdinalEnd: 4,
  omittedStepIds: ["stp_5"],
  terminalAssertStepId: "stp_4",
  requiredAccountRole: "owner",
  allowExistingStateReuse: true,
  outputs: [
    { name: "projectId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Created Project ID" },
    { name: "workspaceId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Owning Workspace ID" },
  ],
  cleanupStrategy: { kind: "API_DELETE", endpointTemplate: "/api/projects/{{handoff.projectId}}", reverseOrder: true },
  provenance: { plannedBy: "hermes", hermesCalls: 1 },
};
validateContract("ValidatedStepHandoffMapping", validMapping);
validateContract("RunHandoffReceipt", {
  schemaVersion: "run-handoff-receipt.v1",
  mode: "EXECUTED_SOURCE_PREFIX",
  statusMessage: "Used Onboard a new Project, Steps 1-4. Continued with Open Project Integrations.",
  mappingId: validMapping.mappingId,
  sourceTestId: validMapping.sourceTestId,
  sourceTestName: validMapping.sourceTestName,
  sourceTestVersion: 1,
  includedStepRange: { start: 1, end: 4 },
  omittedStepCount: 1,
  verifiedOutputs: { projectId: "prj_temp_1", workspaceId: "wsp_app_1" },
  cleanupStatus: "CLEANED_UP",
  telemetry: { hermesCalls: 1, e2eCacheHits: 0, actionModelCalls: 3, freshAssertionsExecuted: 2 },
});
validateContract("RunHandoffReceipt", {
  schemaVersion: "run-handoff-receipt.v1",
  mode: "REUSED_EXISTING_STATE",
  statusMessage: "Verified existing accessible Project in Workspace; skipped duplicate creation.",
  omittedStepCount: 0,
  verifiedOutputs: { projectId: "prj_existing_1", workspaceId: "wsp_app_1" },
  cleanupStatus: "NOT_NEEDED",
  telemetry: { hermesCalls: 0, e2eCacheHits: 0, actionModelCalls: 0, freshAssertionsExecuted: 1 },
});
validateContract("StepHandoffPreviewResponse", {
  status: "RESOLVED",
  summary: "Resolved source Onboard a new Project (Steps 1-4).",
  mapping: validMapping,
});
assert.throws(() => validateContract("ValidatedStepHandoffMapping", { ...validMapping, includedStepIds: [] }));
assert.throws(() => validateContract("ValidatedStepHandoffMapping", {
  ...validMapping,
  outputs: [{ name: "projectId", type: "id", redactionClass: "SECRET", extractHint: "bad" }],
}));
assert.throws(() => validateContract("RunHandoffReceipt", {
  schemaVersion: "run-handoff-receipt.v1",
  mode: "SKIPPED_ALL",
  statusMessage: "invalid",
  omittedStepCount: 0,
  cleanupStatus: "NOT_NEEDED",
  telemetry: { hermesCalls: 0, e2eCacheHits: 0, actionModelCalls: 0, freshAssertionsExecuted: 0 },
}));
const bugPacket = {
  schemaVersion: "bug-evidence-packet.v1",
  kind: "MEMORY_REGRESSION",
  category: "MEMORY",
  severity: "P1",
  title: "90 Days filter retains +142 MB JS Heap",
  fingerprint: "a".repeat(64),
  stepId: firstStepId(run),
  stepSequence: 2,
  stepLabel: "Open 90 Days view",
  observedUrlPath: "/analytics",
  replayOffsetMs: 14200,
  replayWindowMs: [12200, 16200],
  performance: { inpMs: 1020, totalBlockingTimeMs: 940, stepSettleMs: 1180, loafCulpritScript: "/assets/Table.js" },
  memory: { jsHeapUsedMb: 190.4, peakHeapMb: 198.2, retainedHeapDeltaMb: 142.4, domNodes: 19420, domNodesDelta: 16200 },
  consoleLines: ["[14.210s] LoAF 940ms script: /assets/Table.js"],
  networkLines: [],
};
function firstStepId(r) { return r.steps[0]?.id ?? "step_1"; }
validateContract("BugEvidencePacket", bugPacket);
assert.throws(() => validateContract("BugEvidencePacket", { ...bugPacket, severity: "CRITICAL" }));
validateContract("Adapter", { name: "hermes", version: "0.21.1", target: "desktop", capabilities: ["navigate", "assertText", "screenshot", "replay"] });
validateContract("CustomDesktopTarget", {
  profileId: "desktop-macos-arm64",
  os: "macos",
  arch: "arm64",
  osVersion: "15",
  bundleId: "army.qa.desktop",
  buildFormat: ".dmg",
  buildSource: "apple_testflight",
  displayScale: 2,
  resolution: { width: 1440, height: 900 },
});
assert.throws(() => validateContract("CustomDesktopTarget", { profileId: "desktop-windows-x64", os: "macos", arch: "arm64" }));
validateContract("MacosShutoffReceipt", {
  schemaVersion: "macos-shutoff-receipt.v1",
  pollingStopped: true,
  drainedInFlightRuns: 2,
  timedOut: false,
  odrSweepStatus: "verified",
  action: "sleep",
  executed: true,
  startedAt: new Date(0).toISOString(),
  completedAt: new Date(1000).toISOString(),
});
console.log("Contract examples, event cursor, evidence bytes and rejection vectors verified.");
