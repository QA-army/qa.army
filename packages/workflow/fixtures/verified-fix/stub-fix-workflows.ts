// SPDX-License-Identifier: MIT
// A stand-in for the Verified Fix worker's verifiedFixWorkflow (queue qa-fix-control), for the PR check
// seam journey only (verify-pr-check-verified-fix.mjs): it proves the parent started the fix job's
// workflow once, with the job and owner, and runs nothing. The real workflow is src/temporal/verified-fix.ts.
export async function verifiedFixWorkflow(ref: { jobId: string; actorId: string }): Promise<{ jobId: string; actorId: string; stub: true }> {
  return { ...ref, stub: true };
}
