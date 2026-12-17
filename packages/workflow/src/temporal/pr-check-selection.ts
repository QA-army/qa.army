// SPDX-License-Identifier: MIT
// Dedicated Temporal child workflow for PR regression selection and dynamic test authoring on CONTROL_QUEUE.
// Workflow sandbox rules: no Node built-ins, no I/O, no clocks; activities are imported as types only.
// No raw secrets, DOM dumps, or full patch blobs enter workflow input, output, or history — IDs and hashes only.
import { proxyActivities } from '@temporalio/workflow';
import type { DynamicSubject } from './dynamic-validation.ts';
import type { PrCheckExploreGoal, PrCheckInput, PrCheckPlannerSkipped, PrCheckTest, PrTarget } from './pr-check.ts';
import { CONTROL_QUEUE } from './shared.ts';

export interface PrCheckSelectionInput {
  readonly check: PrCheckInput;
  readonly target: PrTarget;
  readonly requestedRegressionCount: number; // 0..50 from Project integration config
  readonly dynamicEnabled: boolean;
  readonly maxDynamicTests: number; // 0..10
  readonly autoSelectFromDiff: boolean;
  readonly prDiffRef?: { readonly filesChangedCount: number; readonly contextHash: string };
}

export interface PrSelectionCandidateTest {
  readonly testId: string;
  readonly revision: string;
  readonly name: string;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly rank: number;
  readonly routes: readonly string[];
  readonly boundFiles: readonly string[];
  readonly alreadyHeld?: boolean;
}

export interface PrSelectionCatalogJourney {
  readonly id: string;
  readonly rank: number;
  readonly name: string;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly routes: readonly string[];
}

export interface PrSelectionCandidates {
  readonly verificationId: string;
  readonly projectId: string;
  readonly headSha: string;
  readonly baseSha?: string;
  readonly skip?: boolean;
  readonly alreadyPlanned?: PrCheckSelectionResult;
  readonly preselectedRegression: readonly PrCheckTest[];
  readonly prDiffRef: {
    readonly filesChangedCount: number;
    readonly contextHash: string;
    readonly changedPaths: readonly string[];
    readonly changeSurface: 'NONE' | 'CUSTOMER_FACING' | 'UNCERTAIN';
  };
  readonly savedTests: readonly PrSelectionCandidateTest[];
  readonly catalogJourneys: readonly PrSelectionCatalogJourney[];
  readonly impactedRoutes: readonly string[];
  readonly handoffMappings: readonly {
    readonly mappingId: string;
    readonly sourceTestId: string;
    readonly targetTestId: string;
  }[];
  readonly effectiveConfig: {
    readonly requestedRegressionCount: number;
    readonly dynamicEnabled: boolean;
    readonly maxDynamicTests: number;
    readonly autoSelectFromDiff: boolean;
  };
}

export interface PrSelectionRegressionPlan {
  readonly selectedRegression: PrCheckTest[];
  readonly selectedJourneyIds: readonly string[];
  readonly mode: 'decision-model' | 'deterministic-fallback' | 'held';
  readonly rationale: string;
}

export interface PrSelectionDynamicPlan {
  readonly dynamicTests: PrCheckTest[];
  readonly dynamicSubjects?: DynamicSubject[];
  readonly exploreGoals?: PrCheckExploreGoal[];
  readonly plannerSkipped?: PrCheckPlannerSkipped;
}

export interface PrCheckSelectionResult {
  readonly tests: PrCheckTest[];
  readonly dynamicSubjects?: DynamicSubject[];
  readonly exploreGoals?: PrCheckExploreGoal[];
  readonly plannerSkipped?: PrCheckPlannerSkipped;
  readonly selectionMode?: 'decision-model' | 'deterministic-fallback' | 'held' | 'cached';
  readonly selectedJourneyIds?: readonly string[];
  readonly rationale?: string;
}

export interface PrSelectionActivities {
  loadPrSelectionCandidates(input: PrCheckSelectionInput): Promise<PrSelectionCandidates>;
  selectIntelligentRegressionTests(input: {
    readonly selection: PrCheckSelectionInput;
    readonly candidates: PrSelectionCandidates;
  }): Promise<PrSelectionRegressionPlan>;
  authorDynamicPrTests(input: {
    readonly selection: PrCheckSelectionInput;
    readonly candidates: PrSelectionCandidates;
    readonly selectedRegression: readonly PrCheckTest[];
  }): Promise<PrSelectionDynamicPlan>;
  persistPrSelectionPlan(input: {
    readonly selection: PrCheckSelectionInput;
    readonly candidates: PrSelectionCandidates;
    readonly regressionPlan: PrSelectionRegressionPlan;
    readonly dynamicPlan: PrSelectionDynamicPlan;
  }): Promise<PrCheckSelectionResult>;
}

const selectionControl = proxyActivities<PrSelectionActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '5 minutes',
  retry: { maximumAttempts: 3 },
});

const PRIORITY_SCORE: Record<'P0' | 'P1' | 'P2', number> = {
  P0: 30,
  P1: 20,
  P2: 10,
};

function normalizeTokens(values: readonly string[]): string[] {
  const stop = new Set(['test', 'tests', 'page', 'pages', 'flow', 'flows', 'src', 'app', 'the', 'and', 'for', 'with']);
  const out = new Set<string>();
  for (const val of values) {
    for (const part of val.toLowerCase().split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !stop.has(part)) out.add(part);
    }
  }
  return [...out];
}

/**
 * Pure deterministic regression scorer used as fallback when DecisionModel is null, refused, or rate-limited.
 * Scores candidates by changed-path overlap with bound files / impacted routes, token overlap, and criticality,
 * breaking ties stably by rank then testId.
 */
export function scoreRegressionCandidatesDeterministically(input: {
  readonly savedTests: readonly PrSelectionCandidateTest[];
  readonly changedPaths: readonly string[];
  readonly impactedRoutes: readonly string[];
  readonly requestedRegressionCount: number;
}): { readonly selected: PrCheckTest[]; readonly rationale: string } {
  const count = Math.max(0, Math.min(50, Math.floor(input.requestedRegressionCount)));
  if (count === 0 || input.savedTests.length === 0) {
    return { selected: [], rationale: 'Zero regression tests requested or available' };
  }

  const changedLower = input.changedPaths.map((p) => p.toLowerCase());
  const diffTokens = normalizeTokens([...input.changedPaths, ...input.impactedRoutes]);
  const impactedRouteSet = new Set(input.impactedRoutes.map((r) => r.toLowerCase()));

  const ranked = input.savedTests
    .map((candidate) => {
      let pathHits = 0;
      for (const bound of candidate.boundFiles) {
        const b = bound.toLowerCase();
        if (changedLower.some((p) => p === b || p.endsWith(`/${b}`) || b.endsWith(`/${p}`))) {
          pathHits += 1;
        }
      }
      let routeHits = 0;
      for (const route of candidate.routes) {
        if (impactedRouteSet.has(route.toLowerCase())) {
          routeHits += 1;
        }
      }
      const candidateTokens = normalizeTokens([candidate.name, ...candidate.routes, ...candidate.boundFiles]);
      let tokenHits = 0;
      for (const tok of candidateTokens) {
        if (diffTokens.includes(tok)) tokenHits += 1;
      }
      const score =
        (candidate.alreadyHeld ? 1000 : 0) +
        pathHits * 100 +
        routeHits * 40 +
        tokenHits * 15 +
        PRIORITY_SCORE[candidate.priority];
      return { candidate, score };
    })
    .sort((a, b) =>
      b.score - a.score ||
      a.candidate.rank - b.candidate.rank ||
      a.candidate.testId.localeCompare(b.candidate.testId),
    );

  const chosen = ranked.slice(0, count);
  return {
    selected: chosen.map(({ candidate }) => ({
      testId: candidate.testId,
      revision: candidate.revision,
      coverage: 'regression' as const,
    })),
    rationale: `Deterministically selected ${chosen.length}/${input.savedTests.length} regression test(s) across ${input.changedPaths.length} changed path(s)`,
  };
}

export async function PrCheckSelectionWorkflow(input: PrCheckSelectionInput): Promise<PrCheckSelectionResult> {
  const candidates = await selectionControl.loadPrSelectionCandidates(input);
  if (candidates.alreadyPlanned) {
    return {
      ...candidates.alreadyPlanned,
      selectionMode: candidates.alreadyPlanned.selectionMode ?? 'cached',
    };
  }
  if (candidates.skip) {
    return {
      tests: [...candidates.preselectedRegression],
      selectionMode: 'cached',
      rationale: 'PR selection skipped by repository policy or terminal state',
    };
  }

  const regressionPlan = await selectionControl.selectIntelligentRegressionTests({
    selection: input,
    candidates,
  });
  const dynamicPlan = await selectionControl.authorDynamicPrTests({
    selection: input,
    candidates,
    selectedRegression: regressionPlan.selectedRegression,
  });
  return selectionControl.persistPrSelectionPlan({
    selection: input,
    candidates,
    regressionPlan,
    dynamicPlan,
  });
}
