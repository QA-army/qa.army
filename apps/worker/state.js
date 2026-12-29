// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { evidenceMediaType } from "@qa-army/api/media";
import { validateContract } from "@qa-army/contracts";
import { localBrowserEvidence } from "@qa-army/runner";
import { createReceipt, verifyReceiptBytes } from "@qa-army/receipt";
import { ingestBugCandidates } from "../api/bugs.mjs";

const open = (run) => run.state === "running" || run.state === "queued";

async function lock(tx, ref) {
  const { rows } = await tx.query(
    "SELECT snapshot,cancel_requested,outcome FROM qa_runs WHERE run_id=$1 AND attempt_id=$2 FOR UPDATE",
    [ref.runId, ref.attemptId],
  );
  if (rows.length !== 1) throw new Error("The Run attempt could not be resolved.");
  return rows[0];
}

async function append(tx, run, type, info = {}) {
  run.updatedAt = new Date().toISOString();
  const event = validateContract("RunEvent", {
    workspaceId: run.workspaceId, projectId: run.projectId,
    runId: run.runId, attemptId: run.attemptId,
    sequence: ++run.lastSequence, at: run.updatedAt, type, ...info,
  });
  await tx.query(
    "INSERT INTO qa_events(run_id,sequence,event) VALUES($1,$2,$3)",
    [run.runId, event.sequence, JSON.stringify(event)],
  );
}

async function save(tx, run, receipt = null, outcome = null) {
  validateContract("Run", run);
  await tx.query(
    "UPDATE qa_runs SET snapshot=$3,receipt=COALESCE($4,receipt),outcome=COALESCE($5,outcome) WHERE run_id=$1 AND attempt_id=$2",
    [run.runId, run.attemptId, JSON.stringify(run), receipt && JSON.stringify(receipt), outcome && JSON.stringify(outcome)],
  );
}

export async function startAttempt(store, ref) {
  return store.transaction(async (tx) => {
    const { snapshot: run, cancel_requested: cancelled } = await lock(tx, ref);
    if (!open(run)) return null;
    if (run.state !== "queued") throw new Error("The attempt has already claimed execution.");
    if (cancelled) {
      for (const step of run.steps) step.status = "skipped";
      await finalize(tx, run, "cancelled", "complete", "Cancelled before execution.");
      return null;
    }
    const { testId, testRevision } = run.admission;
    const args = [run.workspaceId, run.projectId];
    const { rows: projects } = await tx.query(
      "SELECT document FROM qa_projects WHERE workspace_id=$1 AND id=$2", args);
    const { rows: tests } = await tx.query(
      "SELECT document FROM qa_tests WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND revision=$4",
      [...args, testId, testRevision]);
    const test = validateContract("TestVersion", tests[0]?.document);
    const project = validateContract("Project", projects[0]?.document);
    if (run.admission.memoryRevisions.length) {
      // Admission fixed these immutable revisions. Later review or archival cannot change this Run.
      const result = await tx.query(`
        SELECT m.document FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS pins(pin, position)
        JOIN qa_memory m ON m.id=pins.pin->>'id' AND m.revision=(pins.pin->>'revision')::bigint
        WHERE m.workspace_id=$1 AND (m.project_id IS NULL OR m.project_id=$2) ORDER BY pins.position
      `, [...args, JSON.stringify(run.admission.memoryRevisions)]);
      run.suppliedMemory = result.rows.map(({ document }) => validateContract("Memory", document));
      if (run.suppliedMemory.length !== run.admission.memoryRevisions.length ||
          run.suppliedMemory.some((fact) => fact.state !== "approved")) throw new Error("An admitted Memory revision is unavailable.");
    }
    run.state = "running";
    await append(tx, run, "started");
    await save(tx, run);
    if (!test.testAccountId) return { run, test, project };
    const { rows: accounts } = await tx.query(
      "SELECT document,revoked FROM qa_test_accounts WHERE workspace_id=$1 AND (project_id IS NULL OR project_id=$2) AND id=$3",
      [...args, test.testAccountId]);
    const row = accounts[0];
    return { run, test, project, testAccount: row && !row.revoked ? row.document : undefined };
  });
}

class InvalidObservation extends Error {}

function observation(type, value) {
  try { return validateContract(type, value); }
  catch { throw new InvalidObservation("Invalid " + type + " observation."); }
}

async function writeEvidence(tx, run, artifact) {
  const item = observation("Evidence", artifact?.descriptor);
  for (const key of ["workspaceId", "projectId", "runId", "attemptId"]) {
    if (run[key] !== item[key]) throw new InvalidObservation("Evidence belongs to another attempt.");
  }
  if (!(artifact.bytes instanceof Uint8Array) || item.bytes !== artifact.bytes.byteLength ||
      item.sha256 !== createHash("sha256").update(artifact.bytes).digest("hex")) {
    throw new InvalidObservation("Evidence content does not match its descriptor.");
  }
  const existing = run.evidence.find((x) => x.id === item.id || x.file === item.file);
  if (existing) {
    if (!isDeepStrictEqual(existing, item)) throw new InvalidObservation("Evidence identity changed.");
    return;
  }
  await tx.query("INSERT INTO qa_evidence(run_id,evidence_id,bytes) VALUES($1,$2,$3)",
    [run.runId, item.id, Buffer.from(artifact.bytes)]);
  run.evidence.push(item);
  await append(tx, run, "evidence", item.stepId ? { stepId: item.stepId } : {});
}

async function writeStep(tx, run, test, step) {
  observation("Step", step);
  const frozen = test.steps[step.sequence - 1];
  if (!frozen || step.id !== frozen.id || step.expected !== frozen.expectedText || step.label !== frozen.label) {
    throw new InvalidObservation("Step differs from the frozen Test.");
  }
  if (!step.evidenceIds.every((id) => run.evidence.some((item) => item.id === id && (!item.stepId || item.stepId === step.id)))) {
    throw new InvalidObservation("Step references unavailable evidence.");
  }
  const observed = ["passed", "failed"].includes(step.status);
  const direct = run.evidence.filter((item) => item.stepId === step.id);
  if (new Set(step.evidenceIds).size !== step.evidenceIds.length ||
      direct.some((item) => !step.evidenceIds.includes(item.id)) ||
      (observed && (!step.observed?.trim() || !direct.some((item) => item.bytes > 0)))) {
    throw new InvalidObservation("An evaluated step needs its own nonempty evidence and observation.");
  }
  const index = step.sequence - 1;
  const existing = run.steps[index];
  if (["pending", "running"].includes(step.status)) throw new InvalidObservation("Expected a completed step.");
  if (existing && existing.status !== "pending") {
    if (!isDeepStrictEqual(existing, step)) throw new InvalidObservation("Finalized step changed.");
    return;
  }
  if (index > run.steps.length || run.steps.slice(0, index).some((item) => item.status === "pending")) {
    throw new InvalidObservation("Out-of-order observed step.");
  }
  run.steps[index] = step;
  await append(tx, run, "step", { stepId: step.id });
}

export async function persistStep(store, ref, test, { step, evidence }) {
  await store.transaction(async (tx) => {
    const { snapshot: run, outcome } = await lock(tx, ref);
    if (run.state !== "running" || outcome) throw new Error("Attempt is fenced.");
    if (!Array.isArray(evidence) || evidence.some((item) => item?.descriptor?.stepId !== step?.id)) {
      throw new InvalidObservation("A step observation may only attach evidence from that step.");
    }
    for (const item of evidence) await writeEvidence(tx, run, item);
    await writeStep(tx, run, test, step);
    await save(tx, run);
  });
}

function terminalSnapshot(run, state, cleanup) {
  return { ...run, state, evidenceState: run.evidence.length ? "ready" : "unavailable",
    replayState: "unavailable", cleanupState: cleanup, receiptState: "available" };
}

async function verifiedReceipt(tx, run) {
  let receipt;
  try { receipt = createReceipt(run); }
  catch { throw new InvalidObservation("Run observations cannot support this receipt."); }
  const { rows } = await tx.query("SELECT evidence_id,bytes FROM qa_evidence WHERE run_id=$1", [run.runId]);
  const byId = new Map(rows.map((r) => [r.evidence_id, r.bytes]));
  if (rows.length !== run.evidence.length || run.evidence.some((item) => !byId.has(item.id))) {
    throw new Error("Stored evidence inventory differs from the Run.");
  }
  const files = new Map(run.evidence.map((item) => [item.file, byId.get(item.id)]));
  const { revision, artifactDigest } = run.admission.candidate;
  verifyReceiptBytes(receipt, { revision, artifactDigest }, files);
  const replay = run.evidence.find((item) => {
    if (item.kind !== "video" || item.stepId || !item.bytes) return false;
    const file = files.get(item.file);
    const prefix = Buffer.from(file.buffer, file.byteOffset, Math.min(file.byteLength, 256));
    return evidenceMediaType(item, prefix) === "video/webm";
  });
  if (replay) {
    run.replayState = "ready";
    run.replay = { url: "/v1/workspaces/" + run.workspaceId + "/projects/" + run.projectId +
      "/runs/" + run.runId + "/evidence/" + replay.id };
  }
  return receipt;
}

async function prepareFinalize(tx, current, state, cleanup, detail) {
  const run = terminalSnapshot(current, state, cleanup);
  await append(tx, run, "terminal", detail ? { detail } : {});
  await append(tx, run, "cleanup");
  await append(tx, run, "receipt");
  const receipt = await verifiedReceipt(tx, run);
  return { run, receipt };
}

async function finalize(tx, current, state, cleanup, detail) {
  const { run, receipt } = await prepareFinalize(tx, current, state, cleanup, detail);
  await save(tx, run, receipt);
}

// The browser has released its resources. Commit the observed result before
// completing the Temporal activity, so recovery never needs to visit the target.
async function checkpoint(store, ref, test, result, detail, { publish = false } = {}) {
  return store.transaction(async (tx) => {
    const { snapshot: run, cancel_requested: cancelled, outcome } = await lock(tx, ref);
    if (!open(run) || outcome) return;
    if (run.state !== "running") throw new Error("Unclaimed attempt.");
    if (!["passed", "failed", "cancelled", "error"].includes(result?.state) ||
        !["complete", "error"].includes(result.cleanupState) ||
        !Array.isArray(result.steps) || !Array.isArray(result.evidence)) throw new InvalidObservation("Invalid adapter outcome.");
    for (const item of result.evidence) await writeEvidence(tx, run, item);
    for (const step of result.steps) await writeStep(tx, run, test, step);
    if (result.state === "passed" && (run.steps.length !== test.steps.length || run.steps.some((s) => s.status !== "passed"))) {
      throw new InvalidObservation("An incomplete Test cannot pass.");
    }
    // A shutdown can complete a previously requested cancellation, but an
    // aborted adapter on its own cannot classify the Run as user-cancelled.
    let state = result.state;
    if (result.cleanupState === "error" || result.state === "cancelled") state = "error";
    if (cancelled) state = "cancelled";
    if (detail) {
      for (const step of run.steps) if (step.status === "pending" || step.status === "running") step.status = "unknown";
    }
    const outcomeRecord = { state, cleanupState: result.cleanupState, detail };
    let target = run;
    let receipt = null;
    if (publish) {
      ({ run: target, receipt } = await prepareFinalize(tx, run, state, result.cleanupState, detail));
    } else {
      await verifiedReceipt(tx, terminalSnapshot(run, state, result.cleanupState));
    }
    if (Array.isArray(result.bugCandidates) && result.bugCandidates.length > 0) {
      await ingestBugCandidates(tx, {
        workspaceId: target.workspaceId,
        projectId: target.projectId,
        runId: target.runId,
        attempt: 1,
        commitSha: target.admission?.candidate?.revision ?? null,
        testId: target.admission?.testId ?? null,
        source: "MAIN_RUN",
        candidates: result.bugCandidates,
      });
    }
    await save(tx, target, receipt, outcomeRecord);
  });
}

export async function recordOutcome(store, ref, test, result, options) {
  try { await checkpoint(store, ref, test, result, undefined, options); }
  catch (error) {
    if (!(error instanceof InvalidObservation)) throw error;
    // The transaction rejected malformed result data. Only observations
    // committed by earlier, validated callbacks survive in this error receipt.
    await checkpoint(store, ref, test, {
      state: "error", cleanupState: result?.cleanupState === "complete" ? "complete" : "error", steps: [], evidence: [],
    }, "Adapter returned an invalid observation.", options);
  }
}

export async function finalizeAttempt(store, ref, recovered) {
  return store.transaction(async (tx) => {
    const { snapshot: run, cancel_requested: cancelled, outcome } = await lock(tx, ref);
    if (!open(run)) return run.cleanupState === "error";
    if (outcome) {
      await finalize(tx, run, outcome.state, outcome.cleanupState, outcome.detail);
      return outcome.cleanupState === "error";
    }
    const claimed = run.state === "running";
    // A missing observation after process loss is unknown. A queued attempt
    // or pre-execution cancellation has never touched the target.
    for (const step of run.steps) {
      if (step.status === "pending" || step.status === "running") step.status = claimed ? "unknown" : "skipped";
    }
    if (claimed && recovered?.state === "closed") await writeEvidence(tx, run, localBrowserEvidence(run, recovered));
    const interrupted = recovered?.state === "closed"
      ? "Worker interrupted. OpenDeviceRouter verified the local browser closed."
      : "Worker interrupted. Session cleanup could not be confirmed.";
    await finalize(tx, run, cancelled ? "cancelled" : "error", claimed ? "error" : "complete",
      claimed ? interrupted : "Execution did not start.");
    return claimed;
  });
}
