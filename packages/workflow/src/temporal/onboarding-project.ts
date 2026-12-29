// OnboardingProjectWorkflow: zero-dead-end first-time Project onboarding (`brief === null`).
// Runs a bounded SSRF-safe HTTP probe (no Firecrawl), executes a live DiscoveryRunWorkflow
// (`e2e explore`), commits Starter Tests + Screengraph (`READY`) immediately so the user can
// edit or run without waiting, and then fans out fail-open Intent (`INTENT.md` + Memory + SLA)
// and Starter Persona seeding in parallel before recording contextual next actions.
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
  ExploreReconSeed,
} from './discovery-run.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE } from './shared.ts';

export interface OnboardingProjectWorkflowInput {
  readonly userId: string;
  readonly generationId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly targetUrl: string;
  readonly dedicatedSoldier?: boolean;
}

export interface FastProbeOutput {
  readonly safeTargetUrl: string;
  readonly exploreRunId: string;
  readonly goal: string;
  readonly reconSeed: ExploreReconSeed | null;
  readonly detectedAuthWall: boolean;
  readonly repoIntentExcerpt?: string | null;
  readonly unavailableCode?: string;
}

export interface StarterSuiteCommitResult {
  readonly testId: string;
  readonly routes: readonly string[];
  readonly compiledTestNames: readonly string[];
  readonly screenCount: number;
  readonly moveCount: number;
  readonly detectedAuthWall: boolean;
  readonly findingsSummary?: string;
}

export interface EnrichmentBranchOutcome {
  readonly ok: boolean;
  readonly status: 'READY' | 'SKIPPED' | 'FAILED';
  readonly detail?: string;
}

export interface OnboardingProjectWorkflowResult {
  readonly status: 'READY' | 'FAILED';
  readonly testId?: string;
  readonly errorCode?: string;
  readonly fallbackUsed?: boolean;
}

export interface OnboardingProjectActivities {
  validateAndFastProbe(input: OnboardingProjectWorkflowInput): Promise<FastProbeOutput>;
  compileAndCommitStarterSuite(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly probe: FastProbeOutput;
    readonly exploreResult: DiscoveryExecutionResult;
  }): Promise<StarterSuiteCommitResult>;
  commitDeterministicFallback(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly probe?: FastProbeOutput;
    readonly warningCode: 'DISCOVERY_UNAVAILABLE' | 'PLANNING_UNAVAILABLE';
    readonly reason: string;
    /** The other site the target redirects to, when that is why nothing was explored. */
    readonly redirectedTo?: string;
  }): Promise<StarterSuiteCommitResult>;
  hydrateProjectIntent(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly suite: StarterSuiteCommitResult;
    readonly probe: FastProbeOutput;
  }): Promise<EnrichmentBranchOutcome>;
  seedStarterPersonas(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly suite: StarterSuiteCommitResult;
    readonly probe: FastProbeOutput;
  }): Promise<EnrichmentBranchOutcome>;
  finalizeOnboardingEnrichment(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly suite: StarterSuiteCommitResult;
    readonly probe: FastProbeOutput;
    readonly intentOutcome: EnrichmentBranchOutcome;
    readonly personasOutcome: EnrichmentBranchOutcome;
  }): Promise<void>;
  failOnboardingGeneration(input: {
    readonly userId: string;
    readonly generationId: string;
    readonly errorCode: string;
    readonly detail?: string;
  }): Promise<void>;
}

const probeActs = proxyActivities<
  Pick<
    OnboardingProjectActivities,
    | 'validateAndFastProbe'
    | 'compileAndCommitStarterSuite'
    | 'commitDeterministicFallback'
    | 'failOnboardingGeneration'
  >
>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 2 },
});

const enrichmentActs = proxyActivities<
  Pick<
    OnboardingProjectActivities,
    'hydrateProjectIntent' | 'seedStarterPersonas' | 'finalizeOnboardingEnrichment'
  >
>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 2 },
});

function extractFatalTargetCode(error: unknown): string | null {
  let cursor: unknown = error;
  for (let depth = 0; depth < 6 && cursor; depth++) {
    if (
      cursor instanceof ApplicationFailure &&
      (cursor.type === 'UNSAFE_TARGET' ||
        cursor.type === 'UNSUPPORTED_TARGET' ||
        cursor.type === 'UNSAFE_DISCOVERY_RESULT' ||
        cursor.type === 'UNAUTHORIZED')
    ) {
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
  return null;
}

export async function OnboardingProjectWorkflow(
  input: OnboardingProjectWorkflowInput,
): Promise<OnboardingProjectWorkflowResult> {
  let probe: FastProbeOutput;
  try {
    probe = await probeActs.validateAndFastProbe(input);
  } catch (error) {
    if (isCancellation(error)) throw error;
    const fatalCode = extractFatalTargetCode(error) ?? 'GENERATION_FAILED';
    await probeActs.failOnboardingGeneration({
      userId: input.userId,
      generationId: input.generationId,
      errorCode: fatalCode,
      detail: error instanceof Error ? error.message.slice(0, 240) : 'Onboarding probe failed.',
    });
    return { status: 'FAILED', errorCode: fatalCode };
  }

  if (probe.unavailableCode) {
    await probeActs.failOnboardingGeneration({
      userId: input.userId,
      generationId: input.generationId,
      errorCode: probe.unavailableCode,
      detail: 'Target cannot be onboarded safely.',
    });
    return { status: 'FAILED', errorCode: probe.unavailableCode };
  }

  let exploreResult: DiscoveryExecutionResult | null = null;
  let fallbackReason = 'Live exploration did not return observed browser steps.';
  try {
    const discoveryInput: DiscoveryRunInput = {
      exploreRunId: probe.exploreRunId,
      generationId: input.generationId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      targetUrl: probe.safeTargetUrl,
      surface: 'web',
      goal: probe.goal,
      mode: 'read-only',
      maxSteps: 10,
      timeoutMs: 180_000,
      ...(input.dedicatedSoldier ? { dedicatedSoldier: true } : {}),
      ...(probe.reconSeed ? { reconSeed: probe.reconSeed } : {}),
    };
    exploreResult = await executeChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, {
      workflowId: `onboarding-explore:${input.generationId}`,
      taskQueue: CONTROL_QUEUE,
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
      parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
      args: [discoveryInput],
    });
    // The site redirected to its own "www." or https form: Tests, Memory and Personas belong to that address.
    if (exploreResult.settledTargetUrl) probe = { ...probe, safeTargetUrl: exploreResult.settledTargetUrl };
    if (exploreResult.redirectedTo) fallbackReason = exploreResult.summary;
  } catch (error) {
    if (isCancellation(error)) throw error;
    const fatalCode = extractFatalTargetCode(error);
    if (fatalCode) {
      await probeActs.failOnboardingGeneration({
        userId: input.userId,
        generationId: input.generationId,
        errorCode: fatalCode,
        detail: error instanceof Error ? error.message.slice(0, 240) : 'Unsafe discovery target.',
      });
      return { status: 'FAILED', errorCode: fatalCode };
    }
    fallbackReason = error instanceof Error ? error.message.slice(0, 240) : fallbackReason;
  }

  // Early READY checkpoint: commit Starter Tests + Screengraph (or deterministic fallback)
  // immediately so the user can Edit or Run right away.
  let suite: StarterSuiteCommitResult;
  let fallbackUsed = false;
  if (exploreResult?.observedSteps?.length) {
    try {
      suite = await probeActs.compileAndCommitStarterSuite({
        request: input,
        probe,
        exploreResult,
      });
    } catch (error) {
      if (isCancellation(error)) throw error;
      fallbackUsed = true;
      suite = await probeActs.commitDeterministicFallback({
        request: input,
        probe,
        warningCode: 'PLANNING_UNAVAILABLE',
        reason: error instanceof Error ? error.message.slice(0, 240) : 'Starter suite compilation failed.',
      });
    }
  } else {
    fallbackUsed = true;
    suite = await probeActs.commitDeterministicFallback({
      request: input,
      probe,
      warningCode: 'DISCOVERY_UNAVAILABLE',
      reason: fallbackReason,
      ...(exploreResult?.redirectedTo ? { redirectedTo: exploreResult.redirectedTo } : {}),
    });
  }

  // Post-READY parallel fail-open enrichment: Intent (INTENT.md + Memory + SLA) & Starter Personas.
  const [intentSettled, personasSettled] = await Promise.allSettled([
    enrichmentActs.hydrateProjectIntent({ request: input, suite, probe }),
    enrichmentActs.seedStarterPersonas({ request: input, suite, probe }),
  ]);

  if (intentSettled.status === 'rejected' && isCancellation(intentSettled.reason)) {
    throw intentSettled.reason;
  }
  if (personasSettled.status === 'rejected' && isCancellation(personasSettled.reason)) {
    throw personasSettled.reason;
  }

  const intentOutcome: EnrichmentBranchOutcome =
    intentSettled.status === 'fulfilled'
      ? intentSettled.value
      : {
          ok: false,
          status: 'FAILED',
          detail: intentSettled.reason instanceof Error ? intentSettled.reason.message.slice(0, 200) : 'Intent hydration failed',
        };

  const personasOutcome: EnrichmentBranchOutcome =
    personasSettled.status === 'fulfilled'
      ? personasSettled.value
      : {
          ok: false,
          status: 'FAILED',
          detail: personasSettled.reason instanceof Error ? personasSettled.reason.message.slice(0, 200) : 'Persona seeding failed',
        };

  try {
    await enrichmentActs.finalizeOnboardingEnrichment({
      request: input,
      suite,
      probe,
      intentOutcome,
      personasOutcome,
    });
  } catch (error) {
    if (isCancellation(error)) throw error;
    // Retry once with explicit terminal FAILED sub-states so enrichment.status never stays stuck at RUNNING.
    const detail = error instanceof Error ? error.message.slice(0, 200) : 'Enrichment finalization failed';
    try {
      await enrichmentActs.finalizeOnboardingEnrichment({
        request: input,
        suite,
        probe,
        intentOutcome: { ok: false, status: 'FAILED', detail },
        personasOutcome: { ok: false, status: 'FAILED', detail },
      });
    } catch (fallbackErr) {
      if (isCancellation(fallbackErr)) throw fallbackErr;
    }
  }

  return {
    status: 'READY',
    testId: suite.testId,
    fallbackUsed,
  };
}
