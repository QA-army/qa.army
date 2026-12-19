// TestGenerationWorkflow: durable, context-hydrated Test authoring workflow (`brief !== null`).
// Hydrates Screengraph, Memory/Knowledge Graph, INTENT.md, Personas, and PR Ship-Lane context
// before either running a grounded child DiscoveryRunWorkflow (`e2e explore`) or synthesizing
// directly from verified graph/journey fragments, then validates and commits atomically.
// Workflow sandbox rules: no Node, no I/O, no clocks; activities are imported as types only.
import {
  ActivityFailure,
  ApplicationFailure,
  ChildWorkflowFailure,
  executeChild,
  isCancellation,
  ParentClosePolicy,
  proxyActivities,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import type {
  DiscoveryExecutionResult,
  DiscoveryRunInput,
  DiscoveryRunWorkflow,
  DiscoveryTargetJourney,
  ExplorePrContext,
} from './discovery-run.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE } from './shared.ts';

export interface TestGenerationWorkflowInput {
  readonly userId: string;
  readonly generationId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly targetUrl: string;
  readonly brief: string;
  readonly surface?: 'web';
  readonly dedicatedSoldier?: boolean;
  readonly prContext?: ExplorePrContext;
}

export interface ScreengraphContextNode {
  readonly screenKey: string;
  readonly name: string;
  readonly route: string;
  readonly anchors: readonly string[];
  readonly driftState: string;
}

export interface ScreengraphContextMove {
  readonly fromRoute: string;
  readonly toRoute: string;
  readonly actionLabel: string;
}

export interface HydratedPersonaSummary {
  readonly id: string;
  readonly name: string;
  readonly posture: string;
  readonly promptExcerpt: string;
  readonly testAccountId?: string | null;
}

export interface HydratedPrShipLaneContext {
  readonly prNumber?: number;
  readonly headSha?: string;
  readonly previewUrl?: string;
  readonly changedRoutes: readonly string[];
  readonly recentFailures: readonly string[];
  readonly traceSymbols: readonly string[];
}

export interface HydratedAuthoringContext {
  readonly targetUrl: string;
  readonly startRoute: string;
  readonly screengraphSummary: {
    readonly nodes: readonly ScreengraphContextNode[];
    readonly moves: readonly ScreengraphContextMove[];
    readonly uncoveredRoutes: readonly string[];
    readonly driftedRoutes: readonly string[];
  };
  readonly memoryFacts: readonly {
    readonly id: string;
    readonly intentLayer: 'BUSINESS_INTENT' | 'TECHNICAL_INTENT';
    readonly title: string;
    readonly content: string;
  }[];
  readonly intentDocumentExcerpt: string | null;
  readonly journeyFragments: readonly {
    readonly id: string;
    readonly summary: string;
    readonly steps: readonly string[];
  }[];
  readonly existingTestNames: readonly string[];
  readonly personas: readonly HydratedPersonaSummary[];
  readonly prShipLaneContext: HydratedPrShipLaneContext | null;
  readonly managedOnboarding: {
    readonly emailDomain: string;
    readonly signupPath?: string | null;
  } | null;
  readonly siteContext?: {
    readonly digestSha256: string;
    readonly digestMarkdown: string;
    readonly productSummary: string;
    readonly entities: readonly string[];
    readonly businessRules: readonly string[];
    readonly routes: readonly string[];
    readonly authWallDetected: boolean;
  } | null;
  readonly unavailableCode?: string;
}

export interface AuthoringStrategyPlan {
  readonly mode: 'LIVE_EXPLORE' | 'GRAPH_SYNTHESIS';
  readonly exploreRunId?: string;
  readonly exploreGoal: string;
  readonly startRoute: string;
  readonly maxSteps: number;
  readonly personaId?: string;
  readonly personaPrompt?: string;
  readonly testAccountId?: string;
  readonly intentConstraints: readonly string[];
  readonly memoryHints: readonly string[];
  readonly knownRoutes: readonly string[];
  readonly focusRoutes?: readonly string[];
  readonly avoidRoutes?: readonly string[];
  readonly targetJourney?: DiscoveryTargetJourney;
  readonly priorFindings?: readonly string[];
  readonly explorationRound?: number;
  readonly contextEnriched?: boolean;
  readonly candidateDraft?: unknown;
}

export interface TestGenerationCommitResult {
  readonly status: 'READY' | 'FAILED';
  readonly testId?: string;
  readonly errorCode?: string;
}

export interface TestGenerationWorkflowResult {
  readonly status: 'READY' | 'FAILED';
  readonly testId?: string;
  readonly errorCode?: string;
}

export interface TestGenerationActivities {
  markGenerationPhase(input: {
    readonly userId: string;
    readonly generationId: string;
    readonly phase: 'DISCOVERING' | 'PLANNING' | 'VALIDATING';
    readonly detail?: string;
    readonly sourceCount?: number;
    readonly generationMode?: string;
  }): Promise<void>;
  hydrateAuthoringContext(input: TestGenerationWorkflowInput): Promise<HydratedAuthoringContext>;
  planAuthoringStrategy(input: {
    readonly request: TestGenerationWorkflowInput;
    readonly context: HydratedAuthoringContext;
  }): Promise<AuthoringStrategyPlan>;
  compileAndCommitGeneratedTest(input: {
    readonly request: TestGenerationWorkflowInput;
    readonly context: HydratedAuthoringContext;
    readonly strategy: AuthoringStrategyPlan;
    readonly exploreResult?: DiscoveryExecutionResult;
    readonly exploreRunId?: string;
  }): Promise<TestGenerationCommitResult>;
  failGeneration(input: {
    readonly userId: string;
    readonly generationId: string;
    readonly errorCode: string;
    readonly detail?: string;
  }): Promise<void>;
}

const controlActs = proxyActivities<TestGenerationActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '3 minutes',
  retry: { maximumAttempts: 3 },
});

function extractTypedErrorCode(error: unknown, fallback: string): string {
  let cursor: unknown = error;
  for (let depth = 0; depth < 6 && cursor; depth++) {
    if (cursor instanceof ApplicationFailure && cursor.type) {
      return cursor.type;
    }
    if (cursor instanceof ChildWorkflowFailure || cursor instanceof ActivityFailure) {
      cursor = cursor.cause;
      continue;
    }
    if (typeof cursor === 'object' && cursor !== null && 'cause' in cursor) {
      cursor = (cursor as { cause?: unknown }).cause;
      continue;
    }
    break;
  }
  return fallback;
}

export async function TestGenerationWorkflow(
  input: TestGenerationWorkflowInput,
): Promise<TestGenerationWorkflowResult> {
  try {
    await controlActs.markGenerationPhase({
      userId: input.userId,
      generationId: input.generationId,
      phase: 'DISCOVERING',
      detail: 'Hydrating Screengraph, Intent, Memory, Personas, and PR context…',
    });

    const context = await controlActs.hydrateAuthoringContext(input);
    if (context.unavailableCode) {
      await controlActs.failGeneration({
        userId: input.userId,
        generationId: input.generationId,
        errorCode: context.unavailableCode,
        detail: 'Target or required journey discovery context is unavailable.',
      });
      return { status: 'FAILED', errorCode: context.unavailableCode };
    }

    const strategy = await controlActs.planAuthoringStrategy({ request: input, context });

    if (strategy.mode !== 'LIVE_EXPLORE') {
      await controlActs.markGenerationPhase({
        userId: input.userId,
        generationId: input.generationId,
        phase: 'PLANNING',
        sourceCount: Math.max(1, context.screengraphSummary.nodes.length || context.memoryFacts.length || 1),
      });
    }

    let exploreResult: DiscoveryExecutionResult | undefined;
    if (strategy.mode === 'LIVE_EXPLORE') {
      const exploreRunId = strategy.exploreRunId ?? `exp_tg_${input.generationId}`;
      const discoveryInput: DiscoveryRunInput = {
        exploreRunId,
        generationId: input.generationId,
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        targetUrl: context.targetUrl,
        surface: input.surface ?? 'web',
        goal: strategy.exploreGoal,
        startRoute: strategy.startRoute,
        mode: 'read-only',
        maxSteps: Math.max(1, Math.min(12, strategy.maxSteps || 8)),
        timeoutMs: 120_000,
        ...(strategy.personaId ? { personaId: strategy.personaId } : {}),
        ...(strategy.personaPrompt ? { personaPrompt: strategy.personaPrompt } : {}),
        ...(strategy.testAccountId ? { testAccountId: strategy.testAccountId } : {}),
        ...(input.dedicatedSoldier ? { dedicatedSoldier: true } : {}),
        ...(strategy.intentConstraints.length > 0 ? { intentConstraints: strategy.intentConstraints } : {}),
        ...(strategy.memoryHints.length > 0 ? { memoryHints: strategy.memoryHints } : {}),
        ...(strategy.knownRoutes.length > 0 ? { knownRoutes: strategy.knownRoutes } : {}),
        ...(strategy.focusRoutes?.length ? { focusRoutes: strategy.focusRoutes } : {}),
        ...(strategy.avoidRoutes?.length ? { avoidRoutes: strategy.avoidRoutes } : {}),
        ...(strategy.targetJourney ? { targetJourney: strategy.targetJourney } : {}),
        ...(strategy.priorFindings?.length ? { priorFindings: strategy.priorFindings } : {}),
        ...(strategy.explorationRound !== undefined ? { explorationRound: strategy.explorationRound } : {}),
        ...(strategy.contextEnriched !== undefined ? { contextEnriched: strategy.contextEnriched } : {}),
        ...(input.prContext
          ? { prContext: input.prContext }
          : context.prShipLaneContext?.prNumber && context.prShipLaneContext.headSha
            ? {
                prContext: {
                  prNumber: context.prShipLaneContext.prNumber,
                  headSha: context.prShipLaneContext.headSha,
                  changedRoutes: context.prShipLaneContext.changedRoutes,
                  ...(context.prShipLaneContext.previewUrl
                    ? { previewUrl: context.prShipLaneContext.previewUrl }
                    : {}),
                },
              }
            : {}),
      };

      exploreResult = await executeChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
        workflowId: `testgen-explore:${input.generationId}`,
        taskQueue: CONTROL_QUEUE,
        workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
        parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
        args: [discoveryInput],
      });

      await controlActs.markGenerationPhase({
        userId: input.userId,
        generationId: input.generationId,
        phase: 'PLANNING',
        sourceCount: Math.max(1, exploreResult?.observedSteps?.length || context.screengraphSummary.nodes.length || context.memoryFacts.length || 1),
      });
    }

    await controlActs.markGenerationPhase({
      userId: input.userId,
      generationId: input.generationId,
      phase: 'VALIDATING',
      generationMode: 'TEMPORAL_GROUNDED_EXPLORE',
    });

    const committed = await controlActs.compileAndCommitGeneratedTest({
      request: input,
      context,
      strategy,
      ...(exploreResult ? { exploreResult } : {}),
      ...(strategy.exploreRunId ? { exploreRunId: strategy.exploreRunId } : {}),
    });

    return committed;
  } catch (error) {
    if (isCancellation(error)) throw error;
    const errorCode = extractTypedErrorCode(error, 'GENERATION_FAILED');
    await controlActs.failGeneration({
      userId: input.userId,
      generationId: input.generationId,
      errorCode,
      detail: error instanceof Error ? error.message.slice(0, 240) : 'Test generation failed.',
    });
    return { status: 'FAILED', errorCode };
  }
}
