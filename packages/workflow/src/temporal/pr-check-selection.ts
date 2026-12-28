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
  readonly description?: string | null;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly rank: number;
  readonly routes: readonly string[];
  readonly boundFiles: readonly string[];
  readonly alreadyHeld?: boolean;
}

export interface IntelligentRegressionLlmPickRequest {
  readonly changedPaths: readonly string[];
  readonly impactedRoutes: readonly string[];
  readonly requestedCount: number;
  readonly candidates: readonly {
    readonly testId: string;
    readonly name: string;
    readonly description?: string | null;
    readonly priority: 'P0' | 'P1' | 'P2';
    readonly routes: readonly string[];
  }[];
}

export interface IntelligentRegressionLlmPickResult {
  readonly selectedTestIds: readonly string[];
  readonly rationale: string;
}

export type IntelligentRegressionLlmPicker = (
  request: IntelligentRegressionLlmPickRequest,
) => Promise<IntelligentRegressionLlmPickResult | null>;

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
        pathHits * 100 +
        routeHits * 40 +
        tokenHits * 15 +
        PRIORITY_SCORE[candidate.priority] +
        (candidate.alreadyHeld ? 1 : 0);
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

/**
 * Builds a concise system/user prompt for single-shot LLM regression test selection.
 * Pure function (safe inside Temporal workflows and browser/Node contexts).
 */
export function buildRegressionPickerPrompt(request: IntelligentRegressionLlmPickRequest): {
  readonly system: string;
  readonly user: string;
} {
  const candidateLines = request.candidates.slice(0, 50).map((c, idx) => {
    const cleanName = c.name.replace(/\s+/g, ' ').trim();
    const desc = c.description ? ` - ${c.description.replace(/\s+/g, ' ').trim().slice(0, 120)}` : '';
    const routes = c.routes.length > 0 ? c.routes.join(', ') : 'any';
    return `${idx + 1}. id=${c.testId} priority=${c.priority} routes=[${routes}] name="${cleanName}"${desc}`;
  });
  return {
    system:
      'You pick the most relevant E2E regression tests for a pull request diff. Return strict JSON only with selectedTestIds and rationale.',
    user: [
      `Select up to ${request.requestedCount} saved E2E regression tests most impacted by this pull request.`,
      `Changed files (${request.changedPaths.length}): ${request.changedPaths.slice(0, 60).join(', ') || 'none'}`,
      `Impacted routes: ${request.impactedRoutes.slice(0, 20).join(', ') || 'none'}`,
      'Rules: choose only IDs from the list below, ordered most-impacted first. Prefer broader end-to-end journeys when two tests overlap on setup or login.',
      'Candidates:',
      ...candidateLines,
      'Respond with strict JSON only: {"selectedTestIds":["..."],"rationale":"1-2 concise sentences"}',
    ].join('\n'),
  };
}

/**
 * Parses a strict JSON selection response from any LLM provider, stripping optional markdown fences.
 */
export function parseRegressionPickerResponse(rawText: string): IntelligentRegressionLlmPickResult | null {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const jsonMatch = /\{[\s\S]*\}/.exec(cleaned);
  if (!jsonMatch) return null;
  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      selectedTestIds?: unknown;
      rationale?: unknown;
    };
    if (!Array.isArray(parsed.selectedTestIds)) return null;
    return {
      selectedTestIds: parsed.selectedTestIds.filter((id): id is string => typeof id === 'string'),
      rationale: typeof parsed.rationale === 'string' ? parsed.rationale.trim() : '',
    };
  } catch {
    return null;
  }
}

/**
 * Selects up to requestedRegressionCount saved regression tests using an optional single-shot LLM picker,
 * validating IDs against real candidates, topping up deterministically, and falling back cleanly on error.
 */
export async function selectRegressionCandidatesWithLlm(input: {
  readonly savedTests: readonly PrSelectionCandidateTest[];
  readonly changedPaths: readonly string[];
  readonly impactedRoutes: readonly string[];
  readonly requestedRegressionCount: number;
  readonly autoSelectFromDiff?: boolean;
  readonly llmPick?: IntelligentRegressionLlmPicker | null;
}): Promise<PrSelectionRegressionPlan> {
  const count = Math.max(0, Math.min(50, Math.floor(input.requestedRegressionCount)));
  const heldTests = input.savedTests.filter((t) => t.alreadyHeld);
  if (count === 0) {
    if (heldTests.length > 0) {
      return {
        selectedRegression: heldTests.map((t) => ({
          testId: t.testId,
          revision: t.revision,
          coverage: 'regression' as const,
        })),
        selectedJourneyIds: [],
        mode: 'held',
        rationale: `Preserved ${heldTests.length} held regression Test(s) with requestedCount=0`,
      };
    }
    return {
      selectedRegression: [],
      selectedJourneyIds: [],
      mode: 'deterministic-fallback',
      rationale: 'No regression tests requested (requestedCount=0)',
    };
  }

  const scored = scoreRegressionCandidatesDeterministically({
    savedTests: input.savedTests,
    changedPaths: input.autoSelectFromDiff === false ? [] : input.changedPaths,
    impactedRoutes: input.autoSelectFromDiff === false ? [] : input.impactedRoutes,
    requestedRegressionCount: 50,
  });
  const deterministic = {
    selected: scored.selected.slice(0, count),
    rationale:
      input.savedTests.length === 0
        ? scored.rationale
        : `Deterministically selected ${Math.min(count, scored.selected.length)}/${input.savedTests.length} regression test(s) across ${input.autoSelectFromDiff === false ? 0 : input.changedPaths.length} changed path(s)`,
  };

  if (!input.llmPick || input.savedTests.length <= 1 || input.autoSelectFromDiff === false) {
    return {
      selectedRegression: deterministic.selected,
      selectedJourneyIds: [],
      mode: 'deterministic-fallback',
      rationale: deterministic.rationale,
    };
  }

  try {
    const orderedCandidates = scored.selected;
    const byId = new Map(input.savedTests.map((t) => [t.testId, t]));
    const candidates = orderedCandidates
      .map((item) => byId.get(item.testId))
      .filter((t): t is PrSelectionCandidateTest => Boolean(t))
      .slice(0, 50)
      .map((t) => ({
        testId: t.testId,
        name: t.name,
        ...(t.description !== undefined ? { description: t.description } : {}),
        priority: t.priority,
        routes: t.routes,
      }));

    const picked = await input.llmPick({
      changedPaths: input.changedPaths.slice(0, 60),
      impactedRoutes: input.impactedRoutes.slice(0, 20),
      requestedCount: count,
      candidates,
    });

    if (picked && Array.isArray(picked.selectedTestIds)) {
      const selected: PrCheckTest[] = [];
      const seen = new Set<string>();
      for (const rawId of picked.selectedTestIds) {
        if (typeof rawId !== 'string' || seen.has(rawId)) continue;
        const match = byId.get(rawId);
        if (!match) continue;
        seen.add(rawId);
        selected.push({ testId: match.testId, revision: match.revision, coverage: 'regression' });
        if (selected.length >= count) break;
      }
      if (selected.length > 0) {
        for (const item of deterministic.selected) {
          if (selected.length >= count) break;
          if (seen.has(item.testId)) continue;
          seen.add(item.testId);
          selected.push(item);
        }
        return {
          selectedRegression: selected,
          selectedJourneyIds: [],
          mode: 'decision-model',
          rationale: (
            picked.rationale.trim() ||
            `LLM selected ${selected.length} regression test(s) from ${input.savedTests.length} candidate(s)`
          ).slice(0, 300),
        };
      }
    }
  } catch {
    // Fall through to deterministic diff scoring.
  }

  return {
    selectedRegression: deterministic.selected,
    selectedJourneyIds: [],
    mode: 'deterministic-fallback',
    rationale: deterministic.rationale,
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
