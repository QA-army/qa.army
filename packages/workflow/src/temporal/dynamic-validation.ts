// SPDX-License-Identifier: MIT
// Differential acceptance of a PR check's Dynamic coverage (ruling 2026-12-04).
//
// After planPrCheck is ACCEPTED, the parent runs each Dynamic item's saved Test as a child on the head
// preview and, when a base preview exists, again on the base preview. A Dynamic item counts only when
// the runner shows its distinguishing assertion PASSED on the head and FAILED on the base. With no base
// preview, the head must pass and the plan must state why the assertion is specific to the change.
// Anything else leaves the plan INCOMPLETE, and the check is not green.
//
// Pure and deterministic: no I/O, no clock, type-only imports, so the parent workflow can call it
// directly and a replay computes the same answer.
import type { PrCheckItem } from './pr-check.ts';

/** One side of the comparison: the exact commit and the preview built from it. */
export interface DynamicTarget {
  sha: string;
  previewUrl: string;
}

/** One Dynamic item of an ACCEPTED plan, as the parent runs it. */
export interface DynamicSubject {
  /** The saved Test the item runs (an authored Test once saved, or the cited Test) at its revision. */
  testId: string;
  revision: string;
  /** The distinguishing assertion's title as the Run reports it (the Step's instruction). */
  assertion: string;
  /** Required when there is no base preview: why this assertion is specific to the change. */
  changeSpecificReason?: string;
}

export interface DynamicValidationInput {
  verificationId: string;
  attempt: number;
  head: DynamicTarget;
  /** null when no base preview exists. */
  base: DynamicTarget | null;
  subjects: DynamicSubject[];
  /** The children's items (PrCheckItem, as readPrCheckRun fills them) on each side. */
  headItems: PrCheckItem[];
  baseItems: PrCheckItem[];
}

export interface DynamicSideResult {
  runId: string | null;
  /** The child's terminal Run status. */
  status: string;
  /** The distinguishing assertion as judged; null when the Run never judged it. */
  assertion: string | null;
}

export interface DynamicSubjectResult {
  testId: string;
  revision: string;
  assertion: string;
  mode: 'differential' | 'head-only';
  head: DynamicSideResult;
  base: DynamicSideResult | null;
  validated: boolean;
  reason: string;
}

/** What the parent records, and what the summary carries as dynamicValidated. */
export interface DynamicValidation {
  dynamicValidated: boolean;
  runIds: { head: string[]; base: string[] };
  subjects: DynamicSubjectResult[];
  reason: string;
}

/**
 * The base side runs as the same check under this verification ID, so the existing admission key
 * (pr:{id}-base:{testId}:{attempt}) and child workflow ID ({id}-base/{testId}/{attempt}) stay unique.
 */
export function baseVerificationId(verificationId: string): string {
  return `${verificationId}-base`;
}

const side = (item: PrCheckItem | undefined, assertion: string): DynamicSideResult => {
  const judged = item?.assertions.find((a) => a.title === assertion && a.evaluated);
  return { runId: item?.runId ?? null, status: item?.status ?? 'NOT_RUN', assertion: judged ? judged.status : null };
};

export function validateDynamic(input: DynamicValidationInput): DynamicValidation {
  const runIds = {
    head: input.headItems.map((i) => i.runId).filter((id): id is string => Boolean(id)),
    base: input.baseItems.map((i) => i.runId).filter((id): id is string => Boolean(id)),
  };
  if (input.subjects.length === 0) {
    return { dynamicValidated: false, runIds, subjects: [], reason: 'INCOMPLETE: the plan has no Dynamic item to validate' };
  }
  const find = (items: PrCheckItem[], s: DynamicSubject) => items.find((i) => i.testId === s.testId && i.revision === s.revision);
  const subjects = input.subjects.map((s): DynamicSubjectResult => {
    const head = side(find(input.headItems, s), s.assertion);
    const headOk = head.status === 'PASSED' && head.assertion === 'PASSED';
    const headWhy = headOk ? null : `head Run ${head.runId ?? '(none)'} is ${head.status}, assertion ${head.assertion ?? 'not judged'}`;
    if (!input.base) {
      const reason = s.changeSpecificReason?.trim();
      const validated = headOk && Boolean(reason);
      return { ...s, mode: 'head-only', head, base: null, validated,
        reason: validated ? `head PASSED; no base preview; change-specific: ${reason}` : headWhy ?? 'no base preview and no stated change-specific reason' };
    }
    const base = side(find(input.baseItems, s), s.assertion);
    const baseOk = base.assertion === 'FAILED';
    const validated = headOk && baseOk;
    const baseWhy = baseOk ? null : base.assertion === 'PASSED'
      ? `base Run ${base.runId} PASSED the assertion too, so it does not distinguish the change`
      : `base Run ${base.runId ?? '(none)'} is ${base.status} without judging the assertion, so it does not prove the base differs`;
    return { ...s, mode: 'differential', head, base, validated,
      reason: validated ? `assertion PASSED on head (${head.runId}) and FAILED on base (${base.runId})` : [headWhy, baseWhy].filter(Boolean).join('; ') };
  });
  const dynamicValidated = subjects.every((s) => s.validated);
  return {
    dynamicValidated, runIds, subjects,
    reason: dynamicValidated ? `${subjects.length} Dynamic item(s) validated` : `INCOMPLETE: ${subjects.filter((s) => !s.validated).length} of ${subjects.length} Dynamic item(s) not validated`,
  };
}
