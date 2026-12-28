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
  log,
  ParentClosePolicy,
  patched,
  proxyActivities,
  sleep,
  startChild,
  WorkflowIdReusePolicy,
} from '@temporalio/workflow';
import { addExploreRoutesSignal } from './discovery-run.ts';
import { explorePlan } from './explore-progress.ts';
import type { FirstRunActivities, FirstRunJourney } from './first-run.ts';
import type {
  DiscoveryExecutionResult,
  DiscoveryRunInput,
  DiscoveryRunWorkflow,
  ExploreReconSeed,
} from './discovery-run.ts';
import { CONTROL_QUEUE, DISCOVERY_RUN_WORKFLOW_TYPE, FIRST_RUN_PATCH } from './shared.ts';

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
  /** The site's own map was still being read when the probe returned. */
  readonly reconPending?: boolean;
}

export interface StarterSuiteCommitResult {
  readonly testId: string;
  readonly routes: readonly string[];
  readonly compiledTestNames: readonly string[];
  readonly screenCount: number;
  readonly moveCount: number;
  readonly detectedAuthWall: boolean;
  readonly findingsSummary?: string;
  /** Every Test that was saved, the most important first. */
  readonly tests?: readonly { readonly testId: string; readonly name: string }[];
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
    /** What to save instead of the explored paths, when there are any. */
    readonly journeys?: readonly FirstRunJourney[];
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

const firstRunActs = proxyActivities<FirstRunActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '45 seconds',
  retry: { maximumAttempts: 3 },
});

/** The exploration before the first Runs. It ends with the turn during which this passes. */
const FIRST_EXPLORE_MS = 35_000;
/** How often the first Runs are looked at, and when to stop waiting for them. */
const FIRST_RUNS = { lookEvery: '2 seconds', giveUpAfterMs: 10 * 60_000 } as const;

/** Runs the first Tests and keeps the assessment up to date. Never fails the onboarding, which has its Tests already. */
async function runFirstTests(
  request: OnboardingProjectWorkflowInput,
  probe: FastProbeOutput,
  suite: StarterSuiteCommitResult,
  explored: DiscoveryExecutionResult | null,
): Promise<void> {
  const until = Date.now() + FIRST_RUNS.giveUpAfterMs;
  try {
    let state = await firstRunActs.startFirstRun({ request, probe, suite, ...(explored?.signInRoute ? { signInRoute: explored.signInRoute } : {}), ...(explored?.blocked ? { blocked: explored.blocked } : {}) });
    for (let last = false; !state.done && !last; ) {
      await sleep(FIRST_RUNS.lookEvery);
      last = Date.now() >= until;
      state = await firstRunActs.advanceFirstRun({ request, state, last });
    }
  } catch (error) {
    if (isCancellation(error)) throw error;
    log.warn('the first Runs could not be followed to their end', { generationId: request.generationId, error: String(error).slice(0, 200) });
  }
}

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

  const firstRun = patched(FIRST_RUN_PATCH);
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
      // There is no earlier knowledge of a new Project to look up.
      ...(firstRun ? { ...explorePlan(probe.reconSeed?.routes ?? []), timeoutMs: FIRST_EXPLORE_MS, contextEnriched: true } : {}),
    };
    const childOptions = {
      workflowId: `onboarding-explore:${input.generationId}`,
      taskQueue: CONTROL_QUEUE,
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
      parentClosePolicy: ParentClosePolicy.REQUEST_CANCEL,
      args: [discoveryInput] as [DiscoveryRunInput],
    };
    if (firstRun) {
      const exploring = await startChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, childOptions);
      if (probe.reconPending) {
        // The exploration began without the site's own map. It gets the map's routes when they are there.
        const early = probe;
        void firstRunActs.finishRecon({ request: input, probe: early })
          .then(async (late) => {
            if (!late) return;
            probe = { ...probe, reconSeed: late };
            await exploring.signal(addExploreRoutesSignal, late.routes);
          })
          // It may be over by then.
          .catch(() => {});
      }
      exploreResult = await exploring.result();
    } else {
      exploreResult = await executeChild<typeof DiscoveryRunWorkflow>(DISCOVERY_RUN_WORKFLOW_TYPE, childOptions);
    }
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
    let journeys: readonly FirstRunJourney[] = [];
    if (firstRun) {
      ({ journeys } = await firstRunActs.planFirstRunJourneys({ request: input, probe, exploreResult }).catch((error: unknown) => {
        if (isCancellation(error)) throw error;
        return { journeys: [] };
      }));
    }
    try {
      suite = await probeActs.compileAndCommitStarterSuite({
        request: input,
        probe,
        exploreResult,
        ...(journeys.length > 0 ? { journeys } : {}),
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
  const running = firstRun ? runFirstTests(input, probe, suite, exploreResult) : undefined;
  // Its cancellation is reported where it is awaited, below.
  running?.catch(() => {});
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

  await running;
  return {
    status: 'READY',
    testId: suite.testId,
    fallbackUsed,
  };
}
