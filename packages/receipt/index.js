// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { validateContract } from "@qa-army/contracts";

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function checkReceipt(receipt, candidate) {
  validateContract("Receipt", receipt);
  requireValue(receipt.admission.workspaceId === receipt.workspaceId && receipt.admission.projectId === receipt.projectId, "Admission scope mismatch");
  const tested = receipt.admission.candidate;
  requireValue(tested.revision === candidate.revision && tested.artifactDigest === candidate.artifactDigest, "Candidate binding mismatch");

  const steps = new Map();
  for (const [index, step] of receipt.steps.entries()) {
    requireValue(!steps.has(step.id) && step.sequence === index + 1, "Duplicate or unordered step");
    if (step.status === "passed" || step.status === "failed") requireValue(!!step.observed, "Missing observed assertion result");
    steps.set(step.id, step);
  }
  const evidence = new Map();
  const filenames = new Set();
  for (const file of receipt.evidence) {
    requireValue(!evidence.has(file.id) && !filenames.has(file.file), "Duplicate evidence ID or filename");
    for (const key of ["workspaceId", "projectId", "runId", "attemptId"]) requireValue(file[key] === receipt[key], "Evidence scope mismatch");
    if (file.stepId) requireValue(steps.has(file.stepId) && steps.get(file.stepId).evidenceIds.includes(file.id), "Evidence is not bound to its step");
    evidence.set(file.id, file);
    filenames.add(file.file);
  }
  for (const step of steps.values()) {
    requireValue(new Set(step.evidenceIds).size === step.evidenceIds.length, "Duplicate step evidence reference");
    for (const id of step.evidenceIds) {
      const file = evidence.get(id);
      requireValue(file && (!file.stepId || file.stepId === step.id), "Unknown or mismatched step evidence");
    }
    if (step.status === "passed" || step.status === "failed") {
      const observed = step.evidenceIds.some(id => {
        const file = evidence.get(id);
        return file.stepId === step.id && file.bytes > 0;
      });
      requireValue(observed, "An evaluated step needs nonempty evidence bound directly to that step");
    }
  }
  if (receipt.verdict === "passed") {
    requireValue(receipt.cleanup === "complete" && steps.size > 0 && receipt.steps.every(s => s.status === "passed" && s.evidenceIds.length > 0), "A passing receipt needs executed steps, evidence and cleanup");
  }
  if (receipt.verdict === "failed") requireValue(receipt.steps.some(s => s.status === "failed" && s.evidenceIds.length > 0), "A failed verdict needs an evidenced assertion failure");
}

export function createReceipt(run) {
  validateContract("Run", run);
  requireValue(["passed","failed","error","cancelled"].includes(run.state), "Run is not terminal");
  requireValue(["ready","unavailable"].includes(run.evidenceState), "Evidence is not finalized");
  requireValue(run.evidenceState !== "unavailable" || !run.evidence.length, "Unavailable evidence cannot contain files");
  const receipt = structuredClone({
    schemaVersion: "1", workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId, attemptId: run.attemptId,
    admission: run.admission, verdict: run.state, finishedAt: run.updatedAt, steps: run.steps,
    evidence: run.evidence, cleanup: run.cleanupState, integrity: "sha256-manifest"
  });
  checkReceipt(receipt, run.admission.candidate);
  return receipt;
}

function checkInventory(receipt, candidate, names) {
  checkReceipt(receipt, candidate);
  requireValue(names.size === receipt.evidence.length && receipt.evidence.every(file => names.has(file.file)), "Evidence inventory mismatch");
}

function checkFile(file, bytes, digest) {
  requireValue(file.bytes === bytes && file.sha256 === digest, "Hash or size mismatch for " + file.file);
}

function summary(receipt) {
  return { integrity: "verified", producerAuthenticated: false, artifacts: receipt.evidence.length, bytes: receipt.evidence.reduce((n, f) => n + f.bytes, 0) };
}

export function verifyReceiptBytes(receipt, candidate, files) {
  checkInventory(receipt, candidate, new Set(files.keys()));
  for (const file of receipt.evidence) {
    const bytes = files.get(file.file);
    requireValue(bytes instanceof Uint8Array, "Expected artifact bytes");
    checkFile(file, bytes.byteLength, createHash("sha256").update(bytes).digest("hex"));
  }
  return summary(receipt);
}

export async function verifyReceiptDirectory(receipt, candidate, directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  requireValue(entries.every(entry => entry.isFile()), "Evidence directory must contain only regular files");
  checkInventory(receipt, candidate, new Set(entries.map(entry => entry.name)));
  for (const file of receipt.evidence) {
    const handle = await open(join(directory, file.file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      requireValue(stat.isFile() && stat.size === file.bytes, "Unexpected evidence file size or type");
      const hash = createHash("sha256");
      let count = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        count += chunk.length;
        requireValue(count <= file.bytes, "Evidence grew during verification");
        hash.update(chunk);
      }
      checkFile(file, count, hash.digest("hex"));
    } finally {
      await handle.close();
    }
  }
  return summary(receipt);
}
