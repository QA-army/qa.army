// SPDX-License-Identifier: MIT
// verifiedFixWorkflow, copied from platform #274 run-pool/fix/workflows.mjs (6d994ee7) with its comments.
// Glue differences (listed in release/hermes-l2/verified-fix/README.md):
//   - TypeScript types on the two activity proxies and the checkpoint result.
//   - One new checkpoint state, VERIFY (gap 3): the fix preview's Run is a testRunWorkflow child of this
//     workflow, ID fix/{jobId}/{testId}/verify (REJECT_DUPLICATE), admitted and read back by the PR
//     check's own activities on qaarmy-runs; observeFixVerification hands the read-back Run to the Cloud,
//     which alone decides VERIFIED or UNVERIFIED.
import { ApplicationFailure, condition, continueAsNew, defineQuery, defineSignal, ParentClosePolicy, proxyActivities, setHandler, sleep, startChild, WorkflowIdReusePolicy, workflowInfo } from "@temporalio/workflow";
import type { AdmitPrCheckRunInput, PrCheckItem } from "./pr-check.ts";
import type { PrCheckActivities } from "./pr-check-activities.ts";
import { PRIORITY, RUNS_QUEUE, WORKFLOW_TYPE } from "./shared.ts";
import type { testRunWorkflow } from "./workflows.ts";

export const DRAFT_FIX_PR_WORKFLOW = "DraftFixPrWorkflow";
export const previewDeployedSignal = defineSignal<[{ sha: string; previewUrl: string }]>("previewDeployed");
export const cancelFixSignal = defineSignal<[{ reason?: string }]>("cancelFix");
export const prMergedSignal = defineSignal<[{ prNumber: number }]>("prMerged");
export const fixStatusQuery = defineQuery<{ jobId: string; lastState: string; previewReady: boolean; cancelled: boolean; mergedPrNumber: number | null }>("fixStatus");

export interface VerifiedFixRef {
  jobId: string;
  actorId: string;
  bugId?: string | null;
  targetMode?: "PR_HEAD" | "DEFAULT_BRANCH";
}
export type VerifiedFixCheckpoint =
  | { state: "PATCH"; claim: { jobId: string; claimId: string; issuedAt: string } }
  | { state: "WAIT" }
  | { state: "DONE"; job: string; outcome: string }
  | { state: "VERIFY"; verify: AdmitPrCheckRunInput & { workflowId: string } };
export interface VerifiedFixActivities {
  checkpointVerifiedFix(ref: VerifiedFixRef): Promise<VerifiedFixCheckpoint>;
  observeFixVerification(input: VerifiedFixRef & { runId: string | null; item: Partial<PrCheckItem> }): Promise<{ state: string }>;
}
export interface VerifiedFixSoldierActivities {
  answerFixClaim(input: VerifiedFixRef & { claimId: string }): Promise<{ jobId: string; accepted: boolean; state: string }>;
}

// verifiedFixWorkflow (and DraftFixPrWorkflow): the Cloud (PR worker Lambda, SQL) owns every transition
// of a Verified Fix job. This workflow drives checkpoints, handles signals (previewDeployed/cancelFix/prMerged),
// and hands a patch claim to the Hermes fix Soldier queue.
// History carries job, bug, and claim references only: no source, patch, credential or preview URL.
const { checkpointVerifiedFix, observeFixVerification } = proxyActivities<VerifiedFixActivities>({
  startToCloseTimeout: "2 minutes",
  retry: { initialInterval: "2 seconds", maximumInterval: "1 minute" },
});
const { answerFixClaim } = proxyActivities<VerifiedFixSoldierActivities>({
  taskQueue: "qa-fix-hermes",
  startToCloseTimeout: "8 minutes",
  scheduleToStartTimeout: "10 minutes",
  heartbeatTimeout: "60 seconds",
  // A failed answer leaves no patch. The next checkpoint issues a fresh claim within the job's claim limit.
  retry: { maximumAttempts: 1 },
});
// Glue (VERIFY): the PR check's admission and read-back, on the runs queue that serves them.
const runs = proxyActivities<Pick<PrCheckActivities, "admitPrCheckRun" | "readPrCheckRun">>({
  taskQueue: RUNS_QUEUE,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 5 },
});

const REF = /^fix_[a-f0-9]{32}$/, CLAIM = /^vfc_[a-f0-9]{32}$/;

export async function verifiedFixWorkflow(ref: VerifiedFixRef): Promise<VerifiedFixCheckpoint> {
  if (!REF.test(ref?.jobId ?? "")) throw ApplicationFailure.nonRetryable("Invalid fix job", "INVALID_FIX_REF");
  let previewReady = false;
  let cancelled = false;
  let cancelReason: string | undefined;
  let activeVerifyRunId: string | null = null;
  let mergedPrNumber: number | null = null;
  let lastState = "STARTED";

  setHandler(previewDeployedSignal, () => { previewReady = true; });
  setHandler(cancelFixSignal, (payload) => {
    cancelled = true;
    cancelReason = payload?.reason;
  });
  setHandler(prMergedSignal, ({ prNumber }) => { mergedPrNumber = prNumber; });
  setHandler(fixStatusQuery, () => ({ jobId: ref.jobId, lastState, previewReady, cancelled, mergedPrNumber }));

  for (let step = 0; ; step++) {
    if (cancelled) {
      lastState = "CANCELLED";
      try {
        await observeFixVerification({
          ...ref,
          runId: activeVerifyRunId,
          item: { status: "CANCELLED", reason: cancelReason || "Cancelled via workflow signal" },
        });
      } catch {
        // Best-effort hold/bug release when controller already settled.
      }
      return { state: "DONE", job: ref.jobId, outcome: "CANCELLED" };
    }
    const result = await checkpointVerifiedFix(ref);
    lastState = result?.state ?? "UNKNOWN";
    if (result?.state === "DONE") return result;
    if (result?.state === "PATCH") {
      const claim = result.claim;
      if (!claim || claim.jobId !== ref.jobId || !CLAIM.test(claim.claimId ?? ""))
        throw ApplicationFailure.nonRetryable("Controller returned an invalid fix claim", "INVALID_FIX_CLAIM");
      try { await answerFixClaim({ jobId: ref.jobId, actorId: ref.actorId, claimId: claim.claimId, ...(ref.bugId ? { bugId: ref.bugId } : {}), ...(ref.targetMode ? { targetMode: ref.targetMode } : {}) }); }
      catch { await sleep("10 seconds"); }
      continue;
    }
    if (result?.state === "VERIFY") {
      // Glue (gap 3): the fix preview's Run, as a testRunWorkflow child on the same Test revision.
      const { workflowId, ...admit } = result.verify;
      const admitted = await runs.admitPrCheckRun(admit);
      if (!admitted.admitted) {
        await observeFixVerification({ ...ref, runId: null, item: { status: "ERROR", reason: `${admitted.error.code}: ${admitted.error.message}` } });
        continue;
      }
      activeVerifyRunId = admitted.runId;
      let ended: "completed" | "failed" = "completed";
      try {
        const child = await startChild<typeof testRunWorkflow>(WORKFLOW_TYPE, {
          workflowId, taskQueue: RUNS_QUEUE, args: [admitted.childInput],
          parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL, workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          priority: { priorityKey: PRIORITY.prGate },
          memo: { testTitle: admitted.childInput.job.testTitle, platform: admitted.childInput.job.platform, fixJobId: ref.jobId, runId: admitted.runId },
        });
        ended = await child.result().then(() => "completed" as const, () => "failed" as const);
      } catch (error) {
        // Started before (a replayed checkpoint): the Run record below decides.
        if ((error as Error | null)?.name !== 'WorkflowExecutionAlreadyStartedError') throw error;
      }
      const item = await runs.readPrCheckRun({ teamId: admit.check.teamId, runId: admitted.runId, testId: admit.test.testId, childEnded: ended });
      await observeFixVerification({ ...ref, runId: admitted.runId, item });
      activeVerifyRunId = null;
      continue;
    }
    if (result?.state !== "WAIT") throw ApplicationFailure.nonRetryable("Controller returned an invalid checkpoint", "INVALID_FIX_CHECKPOINT");
    previewReady = false;
    await condition(() => previewReady || cancelled, "15 seconds");
    if (step > 200 || workflowInfo().continueAsNewSuggested) return continueAsNew<typeof verifiedFixWorkflow>(ref);
  }
}

export const DraftFixPrWorkflow = verifiedFixWorkflow;
