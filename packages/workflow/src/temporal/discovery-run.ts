// DiscoveryRunWorkflow: executes one bounded `e2e explore` (and/or `@testerarmy/scout` API sweep)
// under the strict 4-activity contract (acquireOdrSession -> executeExploreOrScout ->
// persistDiscoveryArtifacts + keepScreengraph + placeOnAppMap -> releaseOdrSession in non-cancellable finally).
import type { BugEvidencePacket } from '@qa-army-platform/contracts/posthog';
import {
  ActivityFailure,
  ApplicationFailure,
  CancellationScope,
  continueAsNew,
  isCancellation,
  log,
  ParentClosePolicy,
  patched,
  proxyActivities,
  startChild,
  WorkflowIdReusePolicy,
  workflowInfo,
} from '@temporalio/workflow';
import {
  INTENT_SYNTHESIS_WORKFLOW_TYPE,
  intentSynthesisWorkflowId,
  type IntentSynthesisTriggerInput,
} from './intent-synthesis.ts';
import { ExploreProgress, type ExploreRecentStep } from './explore-progress.ts';
import {
  CONTROL_QUEUE,
  DISCOVERY_PROGRESS_PATCH,
  DISCOVERY_TURN_LOOP_PATCH,
  type DiscoveryContinuationState,
  ENGINE_FAILURE,
  type ExploreObservationRef,
  type ExploreStepDecision,
  type ExploreTurnResult,
  MIDSCENE_QUEUE,
  type SessionHandle,
  SOLDIER_QUEUE,
  type StepAttemptFailureCode,
  type StepRunnerKind,
  dedicatedSoldierQueue,
} from './shared.ts';

/** Number of turns executed per workflow history segment before rolling over with `continueAsNew`. */
export const DISCOVERY_CONTINUE_AS_NEW_TURNS = 25;
/** How many observed steps cross that boundary: enough for every compiled Test, small enough for a payload. */
const MAX_CARRIED_STEPS = 80;

export type ExploreSafetyMode = 'read-only' | 'guarded';

export interface ExploreReconSeed {
  readonly title?: string | null;
  readonly summary?: string | null;
  readonly routes: readonly string[]; // validated same-origin relative paths (e.g. "/pricing", "/signup"), capped at 25
  readonly sourceCount?: number;
  readonly provider?: 'firecrawl' | 'http-probe' | 'none';
}

export interface ExplorePrContext {
  readonly prNumber: number;
  readonly headSha: string;
  readonly changedRoutes?: readonly string[];
  readonly previewUrl?: string;
}

export interface CompiledTestReplayHint {
  readonly observedUrl?: string;
  readonly stepIndex: number;
  readonly cacheHint: string;
}

export interface CompiledExploreTestStep {
  readonly type: 'act' | 'assert';
  readonly title: string;
  readonly instruction: string;
  readonly replayHint?: CompiledTestReplayHint;
}

export interface CompiledOnboardingTestCandidate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly startRoute: string;
  readonly steps: readonly CompiledExploreTestStep[];
  readonly observedUrls: readonly string[];
}

export interface CompiledExploreReproCandidate {
  readonly findingId: string;
  readonly testId: string;
  readonly severity: 1 | 2 | 3 | 4 | 5;
  readonly kind: 'issue' | 'warning';
  readonly title: string;
  readonly startRoute: string;
  readonly steps: readonly CompiledExploreTestStep[];
}

export interface CompiledExploreAppMap {
  readonly routes: readonly string[];
  readonly redirects: readonly { readonly from: string; readonly to: string }[];
  readonly verifiedFlows: readonly string[];
  readonly updatedAt: string;
}

export interface CompiledOnboardingArtifacts {
  readonly tests: readonly CompiledOnboardingTestCandidate[];
  readonly confirmedReproCandidates: readonly CompiledExploreReproCandidate[];
  readonly appMap: CompiledExploreAppMap;
}

export interface ExploreFindingRecord {
  readonly id: string;
  readonly kind: 'issue' | 'warning';
  readonly severity: 1 | 2 | 3 | 4 | 5;
  readonly title: string;
  readonly expected: string;
  readonly actual: string;
  readonly reproduction: readonly string[];
  readonly path?: string;
  readonly screenshotEvidenceId?: string;
}

export interface DiscoveryTargetJourney {
  readonly id?: string;
  readonly title: string;
  readonly criticality?: 'P0' | 'P1' | 'P2';
  readonly routes?: readonly string[];
  readonly description?: string;
}

export interface DiscoveryRunInput {
  readonly exploreRunId: string;
  readonly runId?: string;
  readonly generationId?: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly surface: 'web' | 'android' | 'ios';
  readonly goal: string;
  readonly startRoute?: string;
  readonly mode: ExploreSafetyMode;
  readonly maxSteps: number;
  readonly timeoutMs: number;
  readonly personaId?: string;
  readonly personaPrompt?: string;
  readonly testAccountId?: string;
  readonly openApiSpecUrl?: string;
  readonly dedicatedSoldier?: boolean;
  readonly reconSeed?: ExploreReconSeed;
  readonly intentConstraints?: readonly string[];
  readonly memoryHints?: readonly string[];
  readonly knownRoutes?: readonly string[];
  readonly focusRoutes?: readonly string[];
  readonly avoidRoutes?: readonly string[];
  readonly targetJourney?: DiscoveryTargetJourney;
  readonly priorFindings?: readonly string[];
  readonly explorationRound?: number;
  readonly contextEnriched?: boolean;
  readonly prContext?: ExplorePrContext;
  /** Compact session & progress state carried across `continueAsNew` boundaries every 25 turns. */
  readonly continuation?: DiscoveryContinuationState;
}

export interface DiscoveryLeaseHandle {
  readonly leaseId: string;
  readonly provider: string;
  readonly poolId: string;
}

export interface ObservedExploreStep {
  readonly title: string;
  readonly instruction: string;
  readonly status: string;
  readonly summary?: string;
  readonly observedUrl?: string;
  /** Where the step began, when that is known. */
  readonly fromUrl?: string;
  /** false: the page was the same afterwards, so the step is no part of a journey. */
  readonly changed?: boolean;
  readonly substeps?: readonly Record<string, unknown>[];
}

export interface DiscoveryExecutionResult {
  readonly ended: 'finished' | 'step-limit' | 'time' | 'stuck' | 'aborted';
  readonly summary: string;
  readonly stepsCompleted: number;
  readonly findings: readonly ExploreFindingRecord[];
  readonly bugCandidates?: readonly BugEvidencePacket[];
  readonly scoutCoveragePercent?: number;
  readonly screensPlaced: number;
  readonly newScreens: number;
  readonly unboxTraceEvidenceId?: string;
  readonly observedSteps?: readonly ObservedExploreStep[];
  readonly visitedRoutes?: readonly string[];
  readonly compiledTests?: readonly CompiledOnboardingTestCandidate[];
  readonly appMap?: CompiledExploreAppMap;
  /** The address explored, when the site redirected the given one between its "www." and bare forms or to https. */
  readonly settledTargetUrl?: string;
  /** The other site the target redirects to. It was not explored. */
  readonly redirectedTo?: string;
}

export interface ObserveScreenInput {
  readonly exploreRunId: string;
  readonly runId?: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly session: SessionHandle;
  readonly turn: number;
  readonly targetOrigin: string;
}

export interface DecideNextExploreStepInput {
  readonly run: DiscoveryRunInput;
  readonly session: SessionHandle;
  readonly observation: ExploreObservationRef;
  readonly visitedRoutes: readonly string[];
  readonly turnsCompleted: number;
  readonly blockedOriginCount: number;
  /** Why the last step did not pass, whether it FAILED or was BLOCKED. */
  readonly lastFailureCode?: StepAttemptFailureCode;
  /** The last few turns, oldest first, and whether each changed the page. */
  readonly recentSteps?: readonly ExploreRecentStep[];
  /** Known routes nobody has opened yet. */
  readonly unvisitedRoutes?: readonly string[];
  readonly findingsArtifactKey?: string;
}

export interface ExecuteExploreStepInput {
  readonly run: DiscoveryRunInput;
  readonly session: SessionHandle;
  readonly turn: number;
  readonly stepId: string;
  readonly runner: StepRunnerKind;
  readonly title: string;
  readonly instruction: string;
  readonly targetRoute?: string;
  readonly policyDenied?: boolean;
  readonly policyCode?: 'CROSS_ORIGIN_DRIFT';
  readonly policyReason?: string;
  readonly findingsArtifactKey?: string;
}

export interface CompileDiscoveryArtifactsInput {
  readonly exploreRunId: string;
  readonly runId?: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly startRoute?: string;
  readonly goal?: string;
  readonly personaId?: string;
  readonly session: SessionHandle;
  readonly ended: DiscoveryExecutionResult['ended'];
  readonly turnsCompleted: number;
  readonly visitedRoutes: readonly string[];
  readonly blockedOriginCount: number;
  readonly findingsArtifactKey?: string;
  readonly observedSteps: readonly ObservedExploreStep[];
  /** The site's own links, for Tests when the exploration itself reached nothing. */
  readonly reconSeed?: ExploreReconSeed | null;
  readonly summary?: string;
}

export interface DiscoveryActivities {
  enrichExploreContext?(input: DiscoveryRunInput): Promise<DiscoveryRunInput>;
  acquireExploreSession(input: DiscoveryRunInput): Promise<DiscoveryLeaseHandle>;
  executeExploreOrScout(input: { run: DiscoveryRunInput; lease: DiscoveryLeaseHandle }): Promise<DiscoveryExecutionResult>;
  persistDiscoveryArtifacts(input: {
    exploreRunId: string;
    workspaceId: string;
    projectId: string;
    startRoute?: string;
    goal?: string;
    personaId?: string;
    result: DiscoveryExecutionResult;
  }): Promise<void>;
  releaseExploreSession(input: {
    exploreRunId: string;
    workspaceId: string;
    lease: DiscoveryLeaseHandle;
    session?: SessionHandle;
    outcome: 'ok' | 'failed' | 'cancelled';
  }): Promise<void>;
  /** Wave 3 turn-level discovery activities (web surface behind `DISCOVERY_TURN_LOOP_PATCH`). */
  acquireExploreSessionHandle?(input: DiscoveryRunInput): Promise<SessionHandle>;
  observeScreenActivity?(input: ObserveScreenInput): Promise<ExploreObservationRef>;
  decideNextExploreStepActivity?(input: DecideNextExploreStepInput): Promise<ExploreStepDecision>;
  executeExploreStepActivity?(input: ExecuteExploreStepInput): Promise<ExploreTurnResult>;
  compileAndPersistDiscoveryArtifacts?(input: CompileDiscoveryArtifactsInput): Promise<DiscoveryExecutionResult>;
}

/** Pure origin normalizer (`scheme://host[:port]`, lowercase) safe inside the Temporal workflow sandbox. */
export function normalizeOrigin(urlOrOrigin: string | null | undefined): string {
  if (!urlOrOrigin) return '';
  const match = /^(https?:\/\/[^/?#]+)/i.exec(urlOrOrigin.trim());
  if (!match) return '';
  return match[1]!.toLowerCase().replace(/:80$/, '').replace(/:443$/, '');
}

/** Pure relative route path normalizer (only accepts same-origin relative paths starting with `/`). */
export function normalizeSafeRelativeRoute(routePath: string | null | undefined): string | null {
  if (!routePath) return null;
  const trimmed = routePath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  const pathOnly = trimmed.split(/[?#]/, 1)[0] ?? '/';
  return pathOnly.length > 1 ? pathOnly.replace(/\/+$/, '') : '/';
}

/**
 * Deterministic same-origin guardrail (Wave 3): returns true ONLY when the observation reports
 * `sameOrigin === true` AND its `observedOrigin` (and `observedUrl`, if present) match `targetOrigin`
 * exactly. Prevents cross-subdomain drift (e.g. `https://example.com` -> `https://app.example.com/confirm`)
 * from ever polluting `visitedRoutes` or `compiledTests`.
 */
export function isSameOriginObservation(
  observation: Pick<ExploreObservationRef, 'sameOrigin' | 'observedOrigin' | 'observedUrl'>,
  targetOrigin: string,
): boolean {
  const normalizedTarget = normalizeOrigin(targetOrigin);
  if (!normalizedTarget) return false;
  if (!observation.sameOrigin) return false;
  const obsOrigin = normalizeOrigin(observation.observedOrigin);
  if (!obsOrigin || obsOrigin !== normalizedTarget) return false;
  if (observation.observedUrl) {
    const urlOrigin = normalizeOrigin(observation.observedUrl);
    if (urlOrigin && urlOrigin !== normalizedTarget) return false;
  }
  return true;
}

function isTurnLoopUnavailableError(error: unknown): boolean {
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof ApplicationFailure) {
    const attached = cause.type === ENGINE_FAILURE ? (cause.details?.[0] as { code?: string } | undefined) : undefined;
    if (attached?.code === 'DISCOVERY_TURN_LOOP_UNAVAILABLE' || attached?.code === 'STEP_SESSION_UNAVAILABLE') {
      return true;
    }
    if (/Activity function\s+acquireExploreSessionHandle\s+is not registered/i.test(cause.message)) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /Activity function\s+acquireExploreSessionHandle\s+is not registered/i.test(message);
}

function mapStopReasonToEnded(
  stopReason: ExploreStepDecision['stopReason'],
): DiscoveryExecutionResult['ended'] {
  switch (stopReason) {
    case 'step-limit':
      return 'step-limit';
    case 'time':
      return 'time';
    case 'stuck':
      return 'stuck';
    case 'policy':
      return 'aborted';
    default:
      return 'finished';
  }
}

async function maybeTriggerIntentSynthesis(
  input: DiscoveryRunInput,
  result: DiscoveryExecutionResult,
): Promise<void> {
  if (!patched('intent-synthesis-trigger-v1')) return;
  const synthInput: IntentSynthesisTriggerInput = {
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    trigger: 'DISCOVERY_COMPLETED',
    sourceRef: {
      exploreRunId: input.exploreRunId,
      screensPlaced: result.screensPlaced,
      newScreens: result.newScreens,
    },
  };
  try {
    await startChild(INTENT_SYNTHESIS_WORKFLOW_TYPE, {
      workflowId: intentSynthesisWorkflowId(input.projectId),
      taskQueue: CONTROL_QUEUE,
      args: [synthInput],
      parentClosePolicy: ParentClosePolicy.ABANDON,
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
    });
  } catch (err) {
    if (isCancellation(err)) throw err;
    // Fail open: synthesis is debounced/deduplicated per project and must never break discovery.
  }
}

async function runWebDiscoveryTurnLoop(
  effectiveInput: DiscoveryRunInput,
  runnerQueue: string,
): Promise<{ readonly kind: 'fallback-monolithic' } | { readonly kind: 'completed'; readonly result: DiscoveryExecutionResult }> {
  const acquireActs = proxyActivities<{
    acquireExploreSessionHandle(input: DiscoveryRunInput): Promise<SessionHandle>;
  }>({
    taskQueue: runnerQueue,
    startToCloseTimeout: '2 minutes',
    heartbeatTimeout: '30 seconds',
    retry: { maximumAttempts: 1 },
  });

  const decideActs = proxyActivities<{
    decideNextExploreStepActivity(input: DecideNextExploreStepInput): Promise<ExploreStepDecision>;
  }>({
    taskQueue: CONTROL_QUEUE,
    startToCloseTimeout: '45 seconds',
    retry: { maximumAttempts: 3 },
  });

  const compileActs = proxyActivities<{
    compileAndPersistDiscoveryArtifacts(input: CompileDiscoveryArtifactsInput): Promise<DiscoveryExecutionResult>;
  }>({
    taskQueue: CONTROL_QUEUE,
    startToCloseTimeout: '2 minutes',
    retry: { maximumAttempts: 3 },
  });

  const observeProxyFor = (taskQueue: string) =>
    proxyActivities<{
      observeScreenActivity(input: ObserveScreenInput): Promise<ExploreObservationRef>;
    }>({
      taskQueue,
      startToCloseTimeout: '30 seconds',
      heartbeatTimeout: '15 seconds',
      retry: { maximumAttempts: 1 },
    });

  const executeProxyFor = (taskQueue: string) =>
    proxyActivities<{
      executeExploreStepActivity(input: ExecuteExploreStepInput): Promise<ExploreTurnResult>;
    }>({
      taskQueue,
      startToCloseTimeout: '90 seconds',
      heartbeatTimeout: '20 seconds',
      retry: { maximumAttempts: 1 },
    });

  const releaseProxyFor = (taskQueue: string) =>
    proxyActivities<Pick<DiscoveryActivities, 'releaseExploreSession'>>({
      taskQueue,
      ...(taskQueue !== runnerQueue ? { scheduleToStartTimeout: '30 seconds' } : {}),
      startToCloseTimeout: '4 minutes',
      heartbeatTimeout: '45 seconds',
      retry: { maximumAttempts: 1 },
    });

  // Explorations already running when this shipped keep making the choices their history records.
  const holdsProgress = patched(DISCOVERY_PROGRESS_PATCH);

  let session: SessionHandle | undefined = effectiveInput.continuation?.session;
  if (!session) {
    try {
      session = await acquireActs.acquireExploreSessionHandle(effectiveInput);
    } catch (err) {
      if (isCancellation(err)) throw err;
      if (isTurnLoopUnavailableError(err)) {
        return { kind: 'fallback-monolithic' };
      }
      throw err;
    }
  }

  const targetOrigin = normalizeOrigin(session.targetOrigin || effectiveInput.targetUrl);
  // The session names the origin the first page landed on. From here on that is the target, for every activity.
  const givenTargetUrl = effectiveInput.targetUrl;
  if (targetOrigin && targetOrigin !== normalizeOrigin(givenTargetUrl)) {
    effectiveInput = { ...effectiveInput, targetUrl: targetOrigin + givenTargetUrl.replace(/^https?:\/\/[^/?#]+/i, '') };
  }
  const settledTargetUrl = effectiveInput.targetUrl === givenTargetUrl ? effectiveInput.continuation?.settledTargetUrl : effectiveInput.targetUrl;
  const startRoute = normalizeSafeRelativeRoute(effectiveInput.startRoute) ?? '/';
  const maxSteps = Math.max(1, Math.floor(effectiveInput.maxSteps || 1));
  const timeoutMs = Math.max(1_000, Math.floor(effectiveInput.timeoutMs || 15 * 60_000));
  const startedAtEpochMs = effectiveInput.continuation?.startedAtEpochMs ?? Date.now();
  const visitedRoutes = new Set<string>(
    (effectiveInput.continuation?.visitedRoutes ?? [])
      .map((route) => normalizeSafeRelativeRoute(route))
      .filter((route): route is string => route !== null),
  );

  let turnsCompleted = effectiveInput.continuation?.turnsCompleted ?? 0;
  let blockedOriginCount = effectiveInput.continuation?.blockedOriginCount ?? 0;
  const findingsArtifactKey =
    effectiveInput.continuation?.findingsArtifactKey ?? `explore/${effectiveInput.exploreRunId}/findings.json`;
  let lastFailureCode: StepAttemptFailureCode | undefined = effectiveInput.continuation?.lastFailureCode;
  const progress = new ExploreProgress(effectiveInput.continuation?.progress);
  let turnsInThisExecution = 0;
  let ended: DiscoveryExecutionResult['ended'] = 'finished';
  let stopSummary = '';
  let releaseOutcome: 'ok' | 'failed' | 'cancelled' = 'ok';
  let continuingAsNew = false;
  const observedSteps: ObservedExploreStep[] = [...(effectiveInput.continuation?.observedSteps ?? [])];
  let lastStepObserved = false;
  /** Where the site led on the turn before, when that was another site. */
  let driftedTo: string | undefined;
  let redirectedTo: string | undefined;

  const sessionQueue = session.stickyTaskQueue ?? runnerQueue;
  const heldSessionHandle = session;
  const continuationState = (): DiscoveryContinuationState => ({
    session: heldSessionHandle,
    visitedRoutes: [...visitedRoutes],
    turnsCompleted,
    ...(findingsArtifactKey ? { findingsArtifactKey } : {}),
    blockedOriginCount,
    startedAtEpochMs,
    ...(lastFailureCode ? { lastFailureCode } : {}),
    progress: progress.state(),
    observedSteps: observedSteps.slice(-MAX_CARRIED_STEPS),
    ...(settledTargetUrl ? { settledTargetUrl } : {}),
  });

  try {
    while (turnsCompleted < maxSteps) {
      if (Date.now() - startedAtEpochMs >= timeoutMs) {
        ended = 'time';
        stopSummary = `Discovery reached timeout budget (${timeoutMs} ms).`;
        break;
      }

      const turn = turnsCompleted + 1;
      const stepId = `explore-turn-${turn}`;

      // 1. Observe current live screen (compact <16 KB ExploreObservationRef).
      const obs = await observeProxyFor(sessionQueue).observeScreenActivity({
        exploreRunId: effectiveInput.exploreRunId,
        ...(effectiveInput.runId ? { runId: effectiveInput.runId } : {}),
        workspaceId: effectiveInput.workspaceId,
        projectId: effectiveInput.projectId,
        session,
        turn,
        targetOrigin,
      });

      const onTarget = isSameOriginObservation(obs, targetOrigin);
      const changed = progress.observe(obs, !onTarget);
      if (changed !== undefined && lastStepObserved) observedSteps.push({ ...observedSteps.pop()!, changed });
      lastStepObserved = false;

      // 2. Deterministic same-origin guardrail: reject cross-origin drift (e.g. example.com -> app.example.com/confirm).
      if (!onTarget) {
        blockedOriginCount += 1;
        // Going back to the start page led to the same other site again, and would every time.
        if (holdsProgress && obs.observedOrigin && obs.observedOrigin === driftedTo) {
          redirectedTo = obs.observedOrigin;
          ended = 'aborted';
          stopSummary = `${targetOrigin}${startRoute} redirects to ${redirectedTo}, which is outside this address, so it was not explored.`;
          break;
        }
        driftedTo = obs.observedOrigin;
        const policyReason = `Blocked cross-origin drift to ${obs.observedUrl || obs.observedOrigin} (allowed origin: ${targetOrigin})`;
        log.warn('discovery cross-origin drift blocked', {
          turn,
          observedOrigin: obs.observedOrigin,
          targetOrigin,
          blockedOriginCount,
        });
        await executeProxyFor(sessionQueue).executeExploreStepActivity({
          run: effectiveInput,
          session,
          turn,
          stepId,
          runner: 'e2e',
          title: 'Return to target origin (cross-origin drift blocked)',
          instruction: `Navigate back to ${targetOrigin}${startRoute}`,
          targetRoute: startRoute,
          policyDenied: true,
          policyCode: 'CROSS_ORIGIN_DRIFT',
          policyReason,
          ...(findingsArtifactKey ? { findingsArtifactKey } : {}),
        });
        lastFailureCode = 'POLICY_DENIED';
        turnsCompleted += 1;
        turnsInThisExecution += 1;

        if (
          turnsCompleted < maxSteps &&
          (turnsInThisExecution >= DISCOVERY_CONTINUE_AS_NEW_TURNS || workflowInfo().continueAsNewSuggested)
        ) {
          continuingAsNew = true;
          return {
            kind: 'completed',
            result: await continueAsNew<typeof DiscoveryRunWorkflow>({
              ...effectiveInput,
              contextEnriched: true,
              continuation: continuationState(),
            }),
          };
        }
        continue;
      }

      driftedTo = undefined;

      // Only same-origin relative routes may enter visitedRoutes.
      const safeObsRoute = normalizeSafeRelativeRoute(obs.routePath);
      if (safeObsRoute) visitedRoutes.add(safeObsRoute);

      // 3. Decide next exploration step on CONTROL_QUEUE (fast/cost-disciplined planner).
      const planned = await decideActs.decideNextExploreStepActivity({
        run: effectiveInput,
        session,
        observation: obs,
        visitedRoutes: [...visitedRoutes],
        turnsCompleted,
        blockedOriginCount,
        ...(lastFailureCode ? { lastFailureCode } : {}),
        ...(progress.recentSteps.length > 0 ? { recentSteps: progress.recentSteps } : {}),
        unvisitedRoutes: progress.unvisitedRoutes(effectiveInput, visitedRoutes).slice(0, 25),
        ...(findingsArtifactKey ? { findingsArtifactKey } : {}),
      });
      const runnerFor = (d: ExploreStepDecision): StepRunnerKind =>
        d.runner ?? (obs.hasCanvasOrWebGL || lastFailureCode === 'NOT_ACTIONABLE' ? 'midscene' : 'e2e');
      const decision = holdsProgress ? progress.redirect(planned, runnerFor(planned), obs, effectiveInput, visitedRoutes) : planned;
      if (decision !== planned) log.info('exploration step replaced', { turn, planned: planned.instruction, reason: decision.reason });

      if (decision.action === 'stop') {
        ended = mapStopReasonToEnded(decision.stopReason);
        stopSummary = decision.reason ?? 'Exploration planner completed.';
        break;
      }

      // 4. Execute single exploration step on live SessionHandle (e2e or Midscene specialist).
      const chosenRunner = runnerFor(decision);
      const stepQueue = session.stickyTaskQueue ?? (chosenRunner === 'midscene' ? MIDSCENE_QUEUE : runnerQueue);
      const stepTitle = decision.title?.trim() || `Explore turn ${turn}`;
      const stepInstruction = decision.instruction?.trim() || stepTitle;

      const turnResult = await executeProxyFor(stepQueue).executeExploreStepActivity({
        run: effectiveInput,
        session,
        turn,
        stepId,
        runner: chosenRunner,
        title: stepTitle,
        instruction: stepInstruction,
        ...(decision.targetRoute ? { targetRoute: decision.targetRoute } : {}),
        ...(findingsArtifactKey ? { findingsArtifactKey } : {}),
      });

      const stepStayedSameOrigin =
        turnResult.sameOrigin === true &&
        (!turnResult.observedUrl || normalizeOrigin(turnResult.observedUrl) === targetOrigin);

      if (stepStayedSameOrigin && !turnResult.policyDenied) {
        const safeStepRoute = normalizeSafeRelativeRoute(turnResult.routePath);
        if (safeStepRoute) visitedRoutes.add(safeStepRoute);
        observedSteps.push({
          title: turnResult.title,
          instruction: turnResult.instruction,
          status: turnResult.status,
          ...(turnResult.summary ? { summary: turnResult.summary } : {}),
          ...(turnResult.observedUrl ? { observedUrl: turnResult.observedUrl } : {}),
          ...(obs.observedUrl ? { fromUrl: obs.observedUrl } : {}),
        });
        lastStepObserved = true;
      } else if (!stepStayedSameOrigin) {
        blockedOriginCount += 1;
      }

      lastFailureCode = turnResult.status === 'BLOCKED' || turnResult.status === 'FAILED' ? turnResult.failureCode : undefined;
      progress.record(
        {
          turn,
          instruction: stepInstruction,
          runner: chosenRunner,
          status: turnResult.status,
          ...(turnResult.failureCode ? { failureCode: turnResult.failureCode } : {}),
          ...(decision.targetRoute ? { targetRoute: decision.targetRoute } : {}),
          ...(turnResult.routePath ? { endRoute: turnResult.routePath } : {}),
          ...(turnResult.summary ? { summary: turnResult.summary } : {}),
        },
        obs,
      );
      turnsCompleted += 1;
      turnsInThisExecution += 1;

      // 5. Roll over workflow history every 25 turns WITHOUT tearing down the live browser session.
      if (
        turnsCompleted < maxSteps &&
        (turnsInThisExecution >= DISCOVERY_CONTINUE_AS_NEW_TURNS || workflowInfo().continueAsNewSuggested)
      ) {
        continuingAsNew = true;
        return {
          kind: 'completed',
          result: await continueAsNew<typeof DiscoveryRunWorkflow>({
            ...effectiveInput,
            contextEnriched: true,
            continuation: continuationState(),
          }),
        };
      }
    }

    if (turnsCompleted >= maxSteps && ended === 'finished' && !stopSummary) {
      ended = 'step-limit';
    }

    const compiled = await compileActs.compileAndPersistDiscoveryArtifacts({
      exploreRunId: effectiveInput.exploreRunId,
      ...(effectiveInput.runId ? { runId: effectiveInput.runId } : {}),
      workspaceId: effectiveInput.workspaceId,
      projectId: effectiveInput.projectId,
      targetUrl: effectiveInput.targetUrl,
      ...(effectiveInput.startRoute ? { startRoute: effectiveInput.startRoute } : {}),
      ...(effectiveInput.goal ? { goal: effectiveInput.goal } : {}),
      ...(effectiveInput.personaId ? { personaId: effectiveInput.personaId } : {}),
      session,
      ended,
      turnsCompleted,
      visitedRoutes: [...visitedRoutes],
      blockedOriginCount,
      ...(findingsArtifactKey ? { findingsArtifactKey } : {}),
      observedSteps,
      ...(effectiveInput.reconSeed ? { reconSeed: effectiveInput.reconSeed } : {}),
      ...(stopSummary ? { summary: stopSummary } : {}),
    });
    const result: DiscoveryExecutionResult = {
      ...compiled,
      ...(settledTargetUrl ? { settledTargetUrl } : {}),
      ...(redirectedTo ? { redirectedTo } : {}),
    };

    await maybeTriggerIntentSynthesis(effectiveInput, result);
    return { kind: 'completed', result };
  } catch (err) {
    releaseOutcome = isCancellation(err) ? 'cancelled' : 'failed';
    throw err;
  } finally {
    if (session && !continuingAsNew) {
      const heldSession = session;
      const lease: DiscoveryLeaseHandle = {
        leaseId: heldSession.leaseId,
        provider: heldSession.provider,
        poolId: heldSession.stickyTaskQueue ?? runnerQueue,
      };
      await CancellationScope.nonCancellable(async () => {
        try {
          await releaseProxyFor(sessionQueue).releaseExploreSession({
            exploreRunId: effectiveInput.exploreRunId,
            workspaceId: effectiveInput.workspaceId,
            lease,
            session: heldSession,
            outcome: releaseOutcome,
          });
        } catch (releaseErr) {
          if (isCancellation(releaseErr)) throw releaseErr;
          if (sessionQueue !== runnerQueue) {
            await releaseProxyFor(runnerQueue).releaseExploreSession({
              exploreRunId: effectiveInput.exploreRunId,
              workspaceId: effectiveInput.workspaceId,
              lease,
              session: heldSession,
              outcome: releaseOutcome,
            });
          } else {
            throw releaseErr;
          }
        }
      }).catch((releaseErr: unknown) => {
        // The host frees a browser it still holds when it stops. A finished exploration keeps its result.
        if (!holdsProgress || isCancellation(releaseErr) || releaseOutcome !== 'ok') throw releaseErr;
        log.warn('discovery session release failed after a finished exploration', { sessionId: heldSession.sessionId, error: String(releaseErr) });
      });
    }
  }
}

export async function DiscoveryRunWorkflow(input: DiscoveryRunInput): Promise<DiscoveryExecutionResult> {
  const runnerQueue = input.dedicatedSoldier ? dedicatedSoldierQueue(input.workspaceId) : SOLDIER_QUEUE;

  const controlActs = proxyActivities<{
    enrichExploreContext(input: DiscoveryRunInput): Promise<DiscoveryRunInput>;
    persistDiscoveryArtifacts: DiscoveryActivities['persistDiscoveryArtifacts'];
  }>({
    taskQueue: CONTROL_QUEUE,
    startToCloseTimeout: '2 minutes',
    retry: { maximumAttempts: 3 },
  });

  const soldierActs = proxyActivities<
    Pick<DiscoveryActivities, 'acquireExploreSession' | 'executeExploreOrScout' | 'releaseExploreSession'>
  >({
    taskQueue: runnerQueue,
    startToCloseTimeout: '20 minutes',
    heartbeatTimeout: '45 seconds',
    retry: { maximumAttempts: 1 },
  });

  let effectiveInput = input;
  if (patched('explore-context-loop-v1') && !input.contextEnriched) {
    try {
      const enriched = await controlActs.enrichExploreContext(input);
      if (enriched) effectiveInput = enriched;
    } catch (err) {
      if (isCancellation(err)) throw err;
      // Fail open: keep original input if enrichment is unavailable.
    }
  }

  if (effectiveInput.surface === 'web' && patched(DISCOVERY_TURN_LOOP_PATCH)) {
    const turnLoop = await runWebDiscoveryTurnLoop(effectiveInput, runnerQueue);
    if (turnLoop.kind === 'completed') {
      return turnLoop.result;
    }
  }

  let lease: DiscoveryLeaseHandle | undefined;
  let releaseOutcome: 'ok' | 'failed' | 'cancelled' = 'ok';

  try {
    lease = await soldierActs.acquireExploreSession(effectiveInput);
    const result = await soldierActs.executeExploreOrScout({ run: effectiveInput, lease });
    await controlActs.persistDiscoveryArtifacts({
      exploreRunId: effectiveInput.exploreRunId,
      workspaceId: effectiveInput.workspaceId,
      projectId: effectiveInput.projectId,
      ...(effectiveInput.startRoute ? { startRoute: effectiveInput.startRoute } : {}),
      ...(effectiveInput.goal ? { goal: effectiveInput.goal } : {}),
      ...(effectiveInput.personaId ? { personaId: effectiveInput.personaId } : {}),
      result,
    });
    await maybeTriggerIntentSynthesis(input, result);
    return result;
  } catch (err) {
    releaseOutcome = isCancellation(err) ? 'cancelled' : 'failed';
    throw err;
  } finally {
    if (lease) {
      const heldLease = lease;
      await CancellationScope.nonCancellable(async () => {
        await soldierActs.releaseExploreSession({
          exploreRunId: input.exploreRunId,
          workspaceId: input.workspaceId,
          lease: heldLease,
          outcome: releaseOutcome,
        });
      });
    }
  }
}
