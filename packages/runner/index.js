// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { createHash } from "node:crypto";
import { validateContract } from "@qa-army/contracts";
import { checkTestAccount } from "./test-account.js";
import { openBrowserAttempt } from "./browser.js";
import { approvedUrl, candidateScope, getAdapter, RunnerError } from "./registry.js";
export { getAdapter, getAdapterTaskQueue } from "./registry.js";
import { localBrowserEvidence, sweepAttemptOdr } from "./local-chromium.js";
import { failureReason } from "./failure-reason.js";
export { localBrowserEvidence, sweepAttemptOdr };
export { createOdrCloudBrowserProvider } from "./odr-cloud-pool.js";
export { recoverInterruptedBrowser, reapAttemptScratch } from "./scratch.js";
export { packE2eCacheDir, unpackE2eCacheBundle, assertCacheSecretFree } from "./e2e-cache.js";
export { extractOpenApiOperations, computeScoutCoverage, runScoutSweep } from "./scout-runner.js";
export { buildUnboxTrace, redactTraceString } from "./unbox-trace.js";

function validateSelection(run, test, project) {
  const admission = run.admission;
  const pin = admission.engine.adapter;
  const adapter = getAdapter(pin.name, pin.target);
  const origin = new URL(project.origin).origin;
  const sameMemory = admission.memoryRevisions.length === test.memoryRevisions.length &&
    admission.memoryRevisions.every((item, i) => item.id === test.memoryRevisions[i].id && item.revision === test.memoryRevisions[i].revision);
  if (project.id !== run.projectId || project.workspaceId !== run.workspaceId ||
      admission.workspaceId !== run.workspaceId || admission.projectId !== run.projectId ||
      test.projectId !== project.id || test.workspaceId !== project.workspaceId ||
      test.id !== admission.testId || test.revision !== admission.testRevision ||
      test.contextDigest !== admission.contextDigest || test.testAccountId !== admission.testAccountId || !sameMemory) {
    throw new RunnerError("Run, Test revision and Project bindings differ.");
  }
  if (pin.version !== adapter.version || pin.capabilities.some(capability => !adapter.capabilities.includes(capability))) {
    throw new RunnerError("Unsupported adapter version or capability.");
  }
  approvedUrl(project.origin, origin);
  const scope = candidateScope(admission.candidate.previewUrl, origin);
  for (const step of test.steps) scope.target(step.url);
  return { origin, scope };
}

function evidenceFile(run, step, sequence, kind, bytes) {
  const image = kind === "screenshot";
  const id = "step-" + sequence + "-" + kind;
  return { descriptor: validateContract("Evidence", {
    id, stepId: step.id, workspaceId: run.workspaceId, projectId: run.projectId,
    runId: run.runId, attemptId: run.attemptId, kind,
    file: id + (image ? ".png" : ".txt"), mediaType: image ? "image/png" : "text/plain",
    bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")
  }), bytes };
}

async function execute({ run, test, project, signal, onStep, localModel, recordReplay = true, testAccount, resolveCredentials, providerPools, spend, onLiveView, onReceipt, perfThresholds }) {
  validateContract("Run", run);
  validateContract("TestVersion", test);
  validateContract("Project", project);
  const continueOnAssertionFailure = test.continueOnAssertionFailure === true;
  const cleanup = [];
  const steps = [];
  const evidence = [];
  let state = "passed";
  let hadAssertionFailure = false;
  let cleanupState = "complete";
  let browser, lifecycle;
  let bugCandidates = [];
  let stepTelemetry = [];
  try {
    for (const [index, instruction] of test.steps.entries()) {
      const sequence = index + 1;
      const files = [];
      let status = "skipped";
      let observed;
      let observedUrl, approvedDocumentSha256, replayOffsetMs, substeps;
      let reason;
      if (signal?.aborted) state = "cancelled";
      if (state === "passed") {
        try {
          if (!browser) {
            const selection = validateSelection(run, test, project);
            checkTestAccount(test, testAccount, project, run.admission.engine.adapter.name, selection.scope);
            browser = await openBrowserAttempt({ ...selection, signal, localModel, test, testAccount, resolveCredentials, onLeaseClosed: receipt => { lifecycle = receipt; },
              providerPools, spend, onLiveView, onReceipt, tenant: run.workspaceId,
              recordReplay: recordReplay && run.admission.engine.adapter.capabilities.includes("replay"),
              adapter: run.admission.engine.adapter.name, runId: run.runId, attemptId: run.attemptId, perfThresholds }, cleanup);
          }
          const offset = browser.replayOffsetMs?.();
          if (Number.isSafeInteger(offset)) replayOffsetMs = offset;
          const result = await browser.observe({ ...instruction, sequence });
          signal?.throwIfAborted();
          observedUrl = new URL(result.observedUrl);
          approvedDocumentSha256 = result.approvedDocumentSha256;
          substeps = result.substeps;
          if (result.screenshot) files.push(evidenceFile(run, instruction, sequence, "screenshot", result.screenshot));
          status = result.matches ? "passed" : "failed";
          observed = result.matches ? "Expected text was visible." : "Expected text was not visible.";
          if (status === "failed") {
            hadAssertionFailure = true;
            if (!continueOnAssertionFailure) state = "failed";
          }
        } catch (error) {
          status = "error";
          state = signal?.aborted ? "cancelled" : "error";
          observed = signal?.aborted ? "Run cancelled." : error instanceof RunnerError
            ? error.message : "Browser, model, or evidence collection failed.";
          if (!signal?.aborted) {
            const detail = failureReason(error);
            console.error(JSON.stringify({ event: "runner_step_error", runId: run.runId, attemptId: run.attemptId, step: sequence, reason: detail }));
            if (!(error instanceof RunnerError)) reason = detail;
          }
        }
        const transcript = test.testAccountId ? [
          observed, approvedDocumentSha256
            ? "Protected observation. Only the approved post-login assertion was captured. HTML SHA-256 " + approvedDocumentSha256 + ". Login pixels and URL are withheld."
            : "Protected observation. Account-bound page pixels, replay and URL are withheld.",
        ].join("\n") : observedUrl ? [
          observed, "Observed URL (query and fragment withheld): " + observedUrl.origin + observedUrl.pathname,
          "Full observed URL SHA-256: " + createHash("sha256").update(observedUrl.href).digest("hex")
        ].join("\n") : reason ? [observed, "Reason: " + reason].join("\n") : observed;
        files.push(evidenceFile(run, instruction, sequence, "transcript", Buffer.from(transcript, "utf8")));
      }
      const step = validateContract("Step", { id: instruction.id, sequence, label: instruction.label,
        expected: instruction.expectedText, status, ...(observed ? { observed } : {}), ...(replayOffsetMs !== undefined ? { replayOffsetMs } : {}), ...(substeps?.length ? { substeps } : {}), evidenceIds: files.map(f => f.descriptor.id) });
      steps.push(step);
      evidence.push(...files);
      await onStep?.({ step, evidence: files });
    }
    if (state === "passed" && hadAssertionFailure) state = "failed";
    if (browser && !testAccount && browser.debuggerLogs) {
      const logs = browser.debuggerLogs();
      for (const [id, records] of [["console", logs.console], ["network", logs.network]]) {
        const body = Buffer.from(records.map(record => JSON.stringify(record)).join("\n") + (records.length ? "\n" : ""), "utf8");
        evidence.push({
          descriptor: validateContract("Evidence", {
            id, workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId,
            attemptId: run.attemptId, kind: "trace", file: `${id}.ndjson`, mediaType: "application/x-ndjson",
            bytes: body.length, sha256: createHash("sha256").update(body).digest("hex"),
          }),
          bytes: body,
        });
      }
    }
    if (browser && browser.perfMemorySummary) {
      const perfSummary = browser.perfMemorySummary();
      bugCandidates = perfSummary.bugCandidates.map(packet => validateContract("BugEvidencePacket", packet));
      stepTelemetry = perfSummary.stepTelemetry;
    }
    if (browser && ["passed", "failed"].includes(state)) {
      const bytes = await browser.finishReplay(true);
      if (bytes) evidence.push({ descriptor: validateContract("Evidence", {
        id: "replay", workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId,
        attemptId: run.attemptId, kind: "video", file: "replay.webm", mediaType: "video/webm",
        bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex")
      }), bytes });
    }
  } finally {
    for (const close of cleanup.reverse()) {
      try {
        const errors = await close();
        if (Array.isArray(errors) && errors.length) cleanupState = "error";
      } catch {
        cleanupState = "error";
      }
    }
  }
  if (lifecycle) evidence.push(localBrowserEvidence(run, lifecycle));
  if (state === "passed" && cleanupState === "error") state = "error";
  if (signal?.aborted) state = "cancelled";
  return { state, steps, evidence, bugCandidates, stepTelemetry, cleanupState, replayState: evidence.some(file => file.descriptor.kind === "video") ? "ready" : "unavailable" };
}

// openHost allows one active session per process. Parallel workers each have
// their own process; activities within one worker share this ordered queue.
let available = Promise.resolve();
export function executeRun(options) {
  const finished = available.then(() => execute(options));
  available = finished.catch(() => {});
  return finished;
}
