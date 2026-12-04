// SPDX-License-Identifier: MIT
// The prCheck parent's Verified Fix trigger (contract step 5, gap 8 and gap 9 of
// release/hermes-l2/verified-fix-gaps.md). Workflow code: no I/O, activities as types only.
//
// After the children end and before the TERMINAL publication, the parent asks for one fix job per
// FAILED child whose failed assertion was judged on a frame, when the Workspace opted in. The job is
// keyed fix:{verificationId}:{attempt}:{failedRunId}, so a retry, a replay or a repeated delivery
// finds the same job; its workflow ID is verified-fix-{jobId} (platform #274's controller ID), started
// once with REJECT_DUPLICATE and ABANDON, so the check ends now and the fix runs on. The item carries
// a fix link; the check's conclusion is not touched, so the original head keeps its verdict.
import { ParentClosePolicy, proxyActivities, startChild, WorkflowIdReusePolicy } from '@temporalio/workflow';
import type { AssertionResult, PrCheckInput, PrCheckItem, PrCheckSummary } from './pr-check.ts';

export const FIX_CONTROL_QUEUE = 'qa-fix-control';
export const VERIFIED_FIX_WORKFLOW_TYPE = 'verifiedFixWorkflow';

/** The Workspace's standing consent, read by the ingress with the check's Project (owner-set, member-read). */
export interface VerifiedFixOptIn {
  optedIn: boolean;
  /** The Workspace owner the job acts for (the #273 request's OWNER principal). */
  ownerActorId: string;
  /** At most this many fix jobs per check attempt (Free: the remaining of its 3 Fix Draft PRs). */
  maxJobs: number;
}

/** What the check records per item, and publishes with it. */
export interface PrCheckFixLink {
  key: string;
  jobId: string | null;
  workflowId: string | null;
  state: 'REQUESTED' | 'REFUSED';
  failedRunId: string;
  failedAssertion: string;
  reason: string | null;
}

export interface RequestVerifiedFixInput {
  key: string;
  actorId: string;
  check: Pick<PrCheckInput, 'teamId' | 'projectId' | 'repo' | 'prNumber' | 'headSha' | 'previewUrl' | 'verificationId' | 'attempt'>;
  /** The FAILED assertion: its title, and its 0-based position in the saved Test revision's steps (the job's assertion_position). */
  failed: { testId: string; revision: string; runId: string; assertion: string; position: number };
}

export type RequestedVerifiedFix = { jobId: string; created: boolean } | { refused: string };

export interface VerifiedFixTriggerActivities {
  requestVerifiedFix(input: RequestVerifiedFixInput): Promise<RequestedVerifiedFix>;
}

const fixes = proxyActivities<VerifiedFixTriggerActivities>({ taskQueue: FIX_CONTROL_QUEUE, startToCloseTimeout: '1 minute', retry: { maximumAttempts: 5 } });

export const verifiedFixKey = (verificationId: string, attempt: number, failedRunId: string) => `fix:${verificationId}:${attempt}:${failedRunId}`;

/**
 * A child the fix job may start from: FAILED (never ERROR or CANCELLED), with a judged FAILED assertion
 * that names its saved step (position), so two assertions with one title stay apart.
 */
export function fixableAssertion(item: PrCheckItem): (AssertionResult & { position: number }) | null {
  if (item.status !== 'FAILED' || !item.runId) return null;
  const failed = item.assertions.find((a) => a.status === 'FAILED' && a.evaluated && a.judgedFrame && Number.isInteger(a.position));
  return failed ? failed as AssertionResult & { position: number } : null;
}

/** Requests and starts the fix jobs; returns the links it set on the summary's items. */
export async function requestVerifiedFixes(input: PrCheckInput, optIn: VerifiedFixOptIn | undefined, summary: PrCheckSummary): Promise<PrCheckFixLink[]> {
  if (!optIn?.optedIn || optIn.maxJobs < 1) return [];
  const links: PrCheckFixLink[] = [];
  for (const item of summary.items) {
    const failed = fixableAssertion(item);
    if (!failed || links.length >= optIn.maxJobs) continue;
    const assertion = failed.title;
    const key = verifiedFixKey(input.verificationId, input.attempt, item.runId!);
    const got = await fixes.requestVerifiedFix({
      key, actorId: optIn.ownerActorId,
      check: { teamId: input.teamId, projectId: input.projectId, repo: input.repo, prNumber: input.prNumber, headSha: summary.headSha, previewUrl: summary.previewUrl, verificationId: input.verificationId, attempt: input.attempt },
      failed: { testId: item.testId, revision: item.revision, runId: item.runId!, assertion, position: failed.position },
    });
    let link: PrCheckFixLink;
    if ('refused' in got) {
      link = { key, jobId: null, workflowId: null, state: 'REFUSED', failedRunId: item.runId!, failedAssertion: assertion, reason: got.refused };
    } else {
      const workflowId = `verified-fix-${got.jobId}`;
      try {
        await startChild(VERIFIED_FIX_WORKFLOW_TYPE, {
          workflowId, taskQueue: FIX_CONTROL_QUEUE, args: [{ jobId: got.jobId, actorId: optIn.ownerActorId }],
          parentClosePolicy: ParentClosePolicy.ABANDON, workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
          memo: { verificationId: input.verificationId, attempt: input.attempt, failedRunId: item.runId },
        });
      } catch (error) {
        // The job's workflow already runs (or ran): the job is the same one, so nothing new starts.
        if ((error as Error | null)?.name !== 'WorkflowExecutionAlreadyStartedError') throw error;
      }
      link = { key, jobId: got.jobId, workflowId, state: 'REQUESTED', failedRunId: item.runId!, failedAssertion: assertion, reason: null };
    }
    (item as PrCheckItem & { fix?: PrCheckFixLink }).fix = link;
    links.push(link);
  }
  return links;
}
