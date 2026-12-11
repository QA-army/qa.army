// SPDX-License-Identifier: MIT
// The Verified Fix worker's workflows (queue qa-fix-control): verifiedFixWorkflow, and for the local
// journey only, prCheckWorkflowWithFix. The latter runs Seat 1's prCheckWorkflow body unchanged (the
// same function, so the same activities, children and IDs), then the trigger seam exactly as the
// pr-check.ts snippet places it, so the evidence shows the parent's hook before Seat 1 inlines it.
// It is not a product workflow: once Seat 1 applies the snippet, prCheckWorkflow does this itself.
import type { PrCheckInput, PrCheckSummary } from './pr-check.ts';
import { prCheckWorkflow } from './pr-check.ts';
import { type PrCheckFixLink, requestVerifiedFixes, type VerifiedFixOptIn } from './verified-fix-trigger.ts';

export { DraftFixPrWorkflow, verifiedFixWorkflow } from './verified-fix.ts';

export async function prCheckWorkflowWithFix(input: PrCheckInput & { verifiedFix?: VerifiedFixOptIn }): Promise<PrCheckSummary & { fixes: PrCheckFixLink[] }> {
  const { verifiedFix, ...check } = input;
  const summary = await prCheckWorkflow(check);
  const fixes = await requestVerifiedFixes(check, verifiedFix, summary);
  return { ...summary, fixes };
}
