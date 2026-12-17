// DiscoveryRunWorkflow: executes one bounded `e2e explore` (and/or `@testerarmy/scout` API sweep)
// under the strict 4-activity contract (acquireOdrSession -> executeExploreOrScout ->
// persistDiscoveryArtifacts + keepScreengraph + placeOnAppMap -> releaseOdrSession in non-cancellable finally).
import type { BugEvidencePacket } from '@qa-army-platform/contracts/posthog';
import { CancellationScope, isCancellation, ParentClosePolicy, patched, proxyActivities, startChild, WorkflowIdReusePolicy } from '@temporalio/workflow';
import {
  INTENT_SYNTHESIS_WORKFLOW_TYPE,
  intentSynthesisWorkflowId,
  type IntentSynthesisTriggerInput,
} from './intent-synthesis.ts';
import { CONTROL_QUEUE, SOLDIER_QUEUE, dedicatedSoldierQueue } from './shared.ts';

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
  readonly prContext?: ExplorePrContext;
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
  readonly compiledTests?: readonly CompiledOnboardingTestCandidate[];
  readonly appMap?: CompiledExploreAppMap;
}

export interface DiscoveryActivities {
  acquireExploreSession(input: DiscoveryRunInput): Promise<DiscoveryLeaseHandle>;
  executeExploreOrScout(input: { run: DiscoveryRunInput; lease: DiscoveryLeaseHandle }): Promise<DiscoveryExecutionResult>;
  persistDiscoveryArtifacts(input: {
    exploreRunId: string;
    workspaceId: string;
    projectId: string;
    result: DiscoveryExecutionResult;
  }): Promise<void>;
  releaseExploreSession(input: {
    exploreRunId: string;
    workspaceId: string;
    lease: DiscoveryLeaseHandle;
    outcome: 'ok' | 'failed' | 'cancelled';
  }): Promise<void>;
}

export async function DiscoveryRunWorkflow(input: DiscoveryRunInput): Promise<DiscoveryExecutionResult> {
  const runnerQueue = input.dedicatedSoldier ? dedicatedSoldierQueue(input.workspaceId) : SOLDIER_QUEUE;

  const controlActs = proxyActivities<Pick<DiscoveryActivities, 'persistDiscoveryArtifacts'>>({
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

  let lease: DiscoveryLeaseHandle | undefined;
  let releaseOutcome: 'ok' | 'failed' | 'cancelled' = 'ok';

  try {
    lease = await soldierActs.acquireExploreSession(input);
    const result = await soldierActs.executeExploreOrScout({ run: input, lease });
    await controlActs.persistDiscoveryArtifacts({
      exploreRunId: input.exploreRunId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      result,
    });
    if (patched('intent-synthesis-trigger-v1')) {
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
