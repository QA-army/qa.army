// StepCombinationWorkflow: durable Temporal workflow on CONTROL_QUEUE for combining 2+ saved Tests
// (e.g. Sign-up + Settings) with auth-prefix deduplication, `journey-composition.v1` +
// `step-handoff-mapping.v1` provenance, and deterministic fallback when DecisionModel is absent.
// Workflow sandbox rules: no Node built-ins, no I/O, no clocks; activities are imported as types only.
import { ApplicationFailure, proxyActivities } from '@temporalio/workflow';
import type { WebPlanAuthContinuation, WebPlanCapturePolicy, WebPlanPlainStep } from '../runs/engine.ts';
import { CONTROL_QUEUE } from './shared.ts';

export const STEP_COMBINATION_WORKFLOW_TYPE = 'StepCombinationWorkflow';

export interface StepCombinationStepSnapshot {
  readonly id: string;
  readonly position: number;
  readonly type: string;
  readonly instruction: string;
  readonly enabled: boolean;
  readonly testAccountId?: string | null;
  readonly accountId?: string | null;
  readonly verification?: unknown;
  readonly onboarding?: unknown;
}

export interface StepCombinationTestSnapshot {
  readonly testId: string;
  readonly name: string;
  readonly version: number;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly requiredAccountRole?: string | null;
  readonly steps: readonly StepCombinationStepSnapshot[];
}

export interface StepCombinationWorkflowInput {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly actorUserId?: string;
  readonly testIds: readonly string[];
  /** Optional preloaded test snapshots for offline OSS or unit runs without DB lookup. */
  readonly tests?: readonly StepCombinationTestSnapshot[];
  readonly combinedName?: string;
  readonly goal?: string;
  readonly requiredAccountRole?: string | null;
  readonly requiredAccountId?: string | null;
  readonly sessionVerifyUrl?: string;
  readonly expectedAuthenticatedSelector?: string;
  readonly previewOnly?: boolean;
}

export interface StepOverlapAnalysis {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetOrigin: string;
  readonly orderedTests: readonly StepCombinationTestSnapshot[];
  readonly sharedAuthPrefix: {
    readonly sourceTestId: string;
    readonly sourceTestName: string;
    readonly sourceTestVersion: number;
    readonly authKind: 'SIGNUP_WITH_VERIFICATION' | 'LOGIN' | 'NONE';
    readonly prefixSteps: readonly StepCombinationStepSnapshot[];
    readonly prefixStepIds: readonly string[];
    readonly includedStepOrdinalEnd: number;
    readonly omittedStepIds: readonly string[];
    readonly requiredAccountId: string | null;
    readonly requiredAccountRole: string | null;
    readonly capturePolicy: WebPlanCapturePolicy;
    readonly deduplicatedFollowingTestIds: readonly string[];
    readonly overlapStepIdsByTestId: Readonly<Record<string, readonly string[]>>;
  };
  readonly requiresDecisionModel: boolean;
  readonly ambiguityReason?: string;
}

export interface CombinedStepDraft {
  readonly position: number;
  readonly sourceTestId: string;
  readonly sourceTestVersion: number;
  readonly sourceStepId: string;
  readonly type: string;
  readonly instruction: string;
  readonly enabled: boolean;
  readonly testAccountId: string | null;
  readonly verification?: unknown;
  readonly onboarding?: unknown;
  readonly role: 'AUTH_PREFIX' | 'CONSUMER_BODY';
  readonly skipWhenSignedIn: boolean;
}

export interface StepCombinationSynthesis {
  readonly plannedBy: 'decision-model' | 'deterministic';
  readonly rationale: string;
  readonly combinedName: string;
  readonly goal: string;
  readonly steps: readonly CombinedStepDraft[];
  readonly authContinuation: WebPlanAuthContinuation;
  readonly capturePolicy: WebPlanCapturePolicy;
  readonly skippedPrefixHash: string;
  readonly journeyComposition: {
    readonly schema_version: 'journey-composition.v1';
    readonly goal: string;
    readonly sources: readonly {
      readonly fragment_id: string;
      readonly test_id: string;
      readonly test_version: number;
      readonly step_id: string;
      readonly primitive: string;
      readonly content_sha256: string;
    }[];
    readonly steps: readonly {
      readonly position: number;
      readonly source_fragment_ids: readonly string[];
      readonly inferred_connection: string | null;
    }[];
    readonly bindings: readonly never[];
    readonly binding_checks: readonly never[];
    readonly unresolved_prerequisites: readonly string[];
  };
  readonly handoffMappingDraft: Readonly<Record<string, unknown>>;
}

export interface PersistedCombinedTestResult {
  readonly status: 'COMBINED' | 'PREVIEW' | 'BLOCKED';
  readonly combinedTestId?: string;
  readonly mappingId?: string;
  readonly memoryReceiptId?: string;
  readonly synthesis: StepCombinationSynthesis;
  readonly blockedReason?: string;
}

export interface StepCombinationActivities {
  analyzeTestStepOverlap(input: StepCombinationWorkflowInput): Promise<StepOverlapAnalysis>;
  synthesizeCombinedSteps(input: {
    readonly request: StepCombinationWorkflowInput;
    readonly analysis: StepOverlapAnalysis;
  }): Promise<StepCombinationSynthesis>;
  persistCombinedTestAndHandoff(input: {
    readonly request: StepCombinationWorkflowInput;
    readonly analysis: StepOverlapAnalysis;
    readonly synthesis: StepCombinationSynthesis;
  }): Promise<PersistedCombinedTestResult>;
}

const controlActs = proxyActivities<StepCombinationActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '2 minutes',
  retry: { maximumAttempts: 3 },
});

const AUTH_ACT_RE =
  /\b(?:sign\s*up|signup|register|create\s+(?:an?\s+)?account|log\s*in|login|sign\s*in|signin|authenticate|verify\s+(?:email|otp|code|link)|open\s+(?:the\s+)?(?:login|sign[- ]?in|sign[- ]?up))\b/i;
const AUTH_ASSERT_RE =
  /\b(?:signed\s*in|logged\s*in|authenticated|account\s+(?:created|verified)|email\s+verified|dashboard\s+(?:is\s+)?visible|welcome)\b/i;
const CAPTURE_RANK: Readonly<Record<WebPlanCapturePolicy, number>> = {
  STANDARD: 0,
  SANITIZED_FULL_CHROME: 1,
  ENTIRE_ATTEMPT_NO_VIDEO: 2,
};

function maxCapture(a: WebPlanCapturePolicy, b: WebPlanCapturePolicy): WebPlanCapturePolicy {
  return CAPTURE_RANK[a] >= CAPTURE_RANK[b] ? a : b;
}

function stableHexDigest(input: string, length: number): string {
  // Deterministic FNV-1a multi-lane digest (pure JS, Temporal sandbox safe).
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  let out = '';
  let state = (BigInt(h1) << 32n) | BigInt(h2);
  while (out.length < length) {
    state = (state * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    out += state.toString(16).padStart(16, '0');
  }
  return out.slice(0, length);
}

function parseTargetOrigin(targetUrl: string): string {
  try {
    return new URL(targetUrl).origin;
  } catch {
    return targetUrl.trim().replace(/\/+$/, '');
  }
}

function accountIdOf(step: StepCombinationStepSnapshot): string | null {
  const id = step.testAccountId ?? step.accountId ?? null;
  return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
}

function isAuthStep(step: StepCombinationStepSnapshot): boolean {
  const t = step.type.toUpperCase();
  if (t === 'SIGNUP' || t === 'VERIFY_OTP' || t === 'VERIFY_LINK' || t === 'LOGIN') {
    return true;
  }
  if (t === 'ACT' && AUTH_ACT_RE.test(step.instruction)) {
    return true;
  }
  return false;
}

function isAuthPrefixEndAssert(step: StepCombinationStepSnapshot): boolean {
  return step.type.toUpperCase() === 'ASSERT' && AUTH_ASSERT_RE.test(step.instruction);
}

function leadingAuthPrefix(steps: readonly StepCombinationStepSnapshot[]): StepCombinationStepSnapshot[] {
  const enabled = [...steps].filter((s) => s.enabled).sort((a, b) => a.position - b.position);
  const prefix: StepCombinationStepSnapshot[] = [];
  for (const step of enabled) {
    if (isAuthStep(step)) {
      prefix.push(step);
      continue;
    }
    if (prefix.length > 0 && isAuthPrefixEndAssert(step)) {
      prefix.push(step);
      // Stop right after the post-auth verification assertion.
      break;
    }
    break;
  }
  return prefix;
}

function stepCapturePolicy(steps: readonly StepCombinationStepSnapshot[]): WebPlanCapturePolicy {
  let policy: WebPlanCapturePolicy = 'STANDARD';
  for (const step of steps) {
    if (!step.enabled) continue;
    const t = step.type.toUpperCase();
    if (t === 'VERIFY_LINK') {
      policy = maxCapture(policy, 'ENTIRE_ATTEMPT_NO_VIDEO');
    } else if (t === 'SIGNUP' || t === 'VERIFY_OTP' || (t === 'LOGIN' && Boolean(accountIdOf(step)))) {
      policy = maxCapture(policy, 'SANITIZED_FULL_CHROME');
    } else if (t === 'LOGIN') {
      policy = maxCapture(policy, 'SANITIZED_FULL_CHROME');
    }
  }
  return policy;
}

function toPlainStep(step: StepCombinationStepSnapshot): WebPlanPlainStep {
  const t = step.type.toLowerCase();
  const normalizedType = (
    t === 'act' || t === 'assert' || t === 'login' || t === 'screenshot' || t === 'signup' || t === 'verify_otp' || t === 'verify_link'
      ? t
      : 'act'
  ) as WebPlanPlainStep['type'];
  return {
    type: normalizedType,
    title: step.instruction.trim() || (normalizedType === 'login' ? 'Log in with the test user' : normalizedType),
  };
}

/** Deterministic overlap and auth-prefix analyzer (Temporal sandbox safe). */
export function analyzeStepOverlapDeterministic(input: StepCombinationWorkflowInput): StepOverlapAnalysis {
  const orderedTests = input.tests
    ? input.testIds.map((id) => input.tests!.find((t) => t.testId === id)).filter((t): t is StepCombinationTestSnapshot => Boolean(t))
    : [];
  const testsToAnalyze = orderedTests.length >= 2 ? orderedTests : (input.tests ?? []);
  if (testsToAnalyze.length < 2) {
    throw ApplicationFailure.nonRetryable(
      'StepCombinationWorkflow requires at least 2 authorized Tests to analyze overlap.',
      'INVALID_COMBINATION_INPUT',
    );
  }

  const targetOrigin = parseTargetOrigin(input.targetUrl);
  let capturePolicy: WebPlanCapturePolicy = 'STANDARD';
  const distinctAccounts = new Set<string>();
  for (const t of testsToAnalyze) {
    capturePolicy = maxCapture(capturePolicy, stepCapturePolicy(t.steps));
    for (const s of t.steps) {
      if (!s.enabled) continue;
      const acct = accountIdOf(s);
      if (acct) distinctAccounts.add(acct);
    }
  }
  if (input.requiredAccountId) distinctAccounts.add(input.requiredAccountId);

  const prefixesByTest = testsToAnalyze.map((test) => ({
    test,
    prefix: leadingAuthPrefix(test.steps),
  }));

  // Prefer the test that establishes auth (SIGNUP_WITH_VERIFICATION > LOGIN > head test).
  const signupEntry = prefixesByTest.find((entry) =>
    entry.prefix.some((s) => ['SIGNUP', 'VERIFY_OTP', 'VERIFY_LINK'].includes(s.type.toUpperCase())),
  );
  const loginEntry = prefixesByTest.find((entry) =>
    entry.prefix.some((s) => s.type.toUpperCase() === 'LOGIN' || AUTH_ACT_RE.test(s.instruction)),
  );
  const primary = signupEntry ?? loginEntry ?? prefixesByTest[0]!;
  const ordered = [primary.test, ...testsToAnalyze.filter((t) => t.testId !== primary.test.testId)];

  const authKind: StepOverlapAnalysis['sharedAuthPrefix']['authKind'] = signupEntry
    ? 'SIGNUP_WITH_VERIFICATION'
    : loginEntry
      ? 'LOGIN'
      : 'NONE';

  const overlapStepIdsByTestId: Record<string, string[]> = {};
  const deduplicatedFollowingTestIds: string[] = [];
  if (primary.prefix.length > 0) {
    for (const entry of prefixesByTest) {
      if (entry.test.testId === primary.test.testId) continue;
      if (entry.prefix.length > 0) {
        overlapStepIdsByTestId[entry.test.testId] = entry.prefix.map((s) => s.id);
        deduplicatedFollowingTestIds.push(entry.test.testId);
      }
    }
  }

  const primaryEnabled = [...primary.test.steps].filter((s) => s.enabled).sort((a, b) => a.position - b.position);
  const prefixStepIds = primary.prefix.map((s) => s.id);
  const includedStepOrdinalEnd = primary.prefix.length;
  const omittedStepIds = primaryEnabled.slice(includedStepOrdinalEnd).map((s) => s.id);

  const requiredAccountId =
    input.requiredAccountId ??
    [...distinctAccounts][0] ??
    null;
  const requiredAccountRole =
    input.requiredAccountRole ??
    ordered.map((t) => t.requiredAccountRole).find((r) => Boolean(r)) ??
    null;

  const hasConflictingAccounts = distinctAccounts.size > 1;
  return {
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    targetOrigin,
    orderedTests: ordered,
    sharedAuthPrefix: {
      sourceTestId: primary.test.testId,
      sourceTestName: primary.test.name,
      sourceTestVersion: primary.test.version,
      authKind,
      prefixSteps: primary.prefix,
      prefixStepIds,
      includedStepOrdinalEnd,
      omittedStepIds,
      requiredAccountId,
      requiredAccountRole,
      capturePolicy,
      deduplicatedFollowingTestIds,
      overlapStepIdsByTestId,
    },
    requiresDecisionModel: hasConflictingAccounts || authKind === 'NONE',
    ...(hasConflictingAccounts
      ? { ambiguityReason: `Multiple distinct Test Accounts referenced (${[...distinctAccounts].join(', ')}).` }
      : {}),
  };
}

/** Deterministic combined-step & auth-continuation synthesizer (Temporal sandbox safe). */
export function synthesizeCombinedStepsDeterministic(input: {
  readonly request: StepCombinationWorkflowInput;
  readonly analysis: StepOverlapAnalysis;
  readonly plannedBy?: 'decision-model' | 'deterministic';
  readonly rationale?: string;
}): StepCombinationSynthesis {
  const { request, analysis } = input;
  const { sharedAuthPrefix, orderedTests } = analysis;
  const combinedSteps: CombinedStepDraft[] = [];

  const prefixSet = new Set(sharedAuthPrefix.prefixStepIds);

  // 1. Emit the shared auth prefix at most once at the head.
  for (const step of sharedAuthPrefix.prefixSteps) {
    combinedSteps.push({
      position: combinedSteps.length,
      sourceTestId: sharedAuthPrefix.sourceTestId,
      sourceTestVersion: sharedAuthPrefix.sourceTestVersion,
      sourceStepId: step.id,
      type: step.type.toUpperCase(),
      instruction: step.instruction,
      enabled: step.enabled,
      testAccountId: accountIdOf(step),
      ...(step.verification !== undefined ? { verification: step.verification } : {}),
      ...(step.onboarding !== undefined ? { onboarding: step.onboarding } : {}),
      role: 'AUTH_PREFIX',
      skipWhenSignedIn: true,
    });
  }

  // 2. Emit remaining non-overlapping steps from each test in order.
  for (const test of orderedTests) {
    const overlapped = new Set(sharedAuthPrefix.overlapStepIdsByTestId[test.testId] ?? []);
    const orderedSteps = [...test.steps].filter((s) => s.enabled).sort((a, b) => a.position - b.position);
    for (const step of orderedSteps) {
      if (test.testId === sharedAuthPrefix.sourceTestId && prefixSet.has(step.id)) continue;
      if (overlapped.has(step.id)) continue;
      combinedSteps.push({
        position: combinedSteps.length,
        sourceTestId: test.testId,
        sourceTestVersion: test.version,
        sourceStepId: step.id,
        type: step.type.toUpperCase(),
        instruction: step.instruction,
        enabled: step.enabled,
        testAccountId: accountIdOf(step),
        ...(step.verification !== undefined ? { verification: step.verification } : {}),
        ...(step.onboarding !== undefined ? { onboarding: step.onboarding } : {}),
        role: 'CONSUMER_BODY',
        skipWhenSignedIn: false,
      });
    }
  }

  const skipPrefixStepOrdinals = combinedSteps
    .filter((s) => s.role === 'AUTH_PREFIX')
    .map((s) => s.position + 1);

  const authPrefixPlainSteps = sharedAuthPrefix.prefixSteps.map(toPlainStep);
  const authContinuation: WebPlanAuthContinuation = {
    strategy: 'REUSE_SESSION_IF_SIGNED_IN',
    requiredOrigin: analysis.targetOrigin,
    requiredAccountId: sharedAuthPrefix.requiredAccountId,
    requiredAccountRole: sharedAuthPrefix.requiredAccountRole,
    skipPrefixStepOrdinals,
    ...(authPrefixPlainSteps.length > 0 ? { authPrefixSteps: authPrefixPlainSteps } : {}),
    ...(request.sessionVerifyUrl ? { sessionVerifyUrl: request.sessionVerifyUrl } : {}),
    ...(request.expectedAuthenticatedSelector ? { expectedAuthenticatedSelector: request.expectedAuthenticatedSelector } : {}),
    capturePolicy: sharedAuthPrefix.capturePolicy,
  };

  const skippedPrefixHash = stableHexDigest(
    JSON.stringify({
      sourceTestId: sharedAuthPrefix.sourceTestId,
      sourceTestVersion: sharedAuthPrefix.sourceTestVersion,
      requiredOrigin: analysis.targetOrigin,
      skipPrefixStepOrdinals,
    }),
    12,
  );

  const combinedName =
    request.combinedName?.trim() ||
    orderedTests.map((t) => t.name).join(' + ').slice(0, 120);
  const goal =
    request.goal?.trim() ||
    `Combined auth-continuing journey for ${orderedTests.map((t) => t.name).join(' -> ')}`;

  const seenSourceSteps = new Set<string>();
  const sources: StepCombinationSynthesis['journeyComposition']['sources'][number][] = [];
  const fragmentIdByKey = new Map<string, string>();
  for (const step of combinedSteps) {
    const key = `${step.sourceTestId}:${step.sourceStepId}`;
    if (seenSourceSteps.has(key)) continue;
    seenSourceSteps.add(key);
    const fragmentId = `frg_${stableHexDigest(`frag:${key}:${step.sourceTestVersion}`, 32)}`;
    fragmentIdByKey.set(key, fragmentId);
    sources.push({
      fragment_id: fragmentId,
      test_id: step.sourceTestId,
      test_version: step.sourceTestVersion,
      step_id: step.sourceStepId,
      primitive: step.type,
      content_sha256: stableHexDigest(`${step.type}:${step.instruction}`, 64),
    });
  }

  const journeyComposition: StepCombinationSynthesis['journeyComposition'] = {
    schema_version: 'journey-composition.v1',
    goal,
    sources,
    steps: combinedSteps.map((step) => {
      const fragId = fragmentIdByKey.get(`${step.sourceTestId}:${step.sourceStepId}`);
      return {
        position: step.position,
        source_fragment_ids: fragId ? [fragId] : [],
        inferred_connection:
          step.role === 'AUTH_PREFIX'
            ? `Shared auth prefix from ${sharedAuthPrefix.sourceTestName}`
            : `Auth-continued step from ${step.sourceTestId}`,
      };
    }),
    bindings: [],
    binding_checks: [],
    unresolved_prerequisites: [],
  };

  const consumerTest = orderedTests[orderedTests.length - 1]!;
  const consumerEnabled = [...consumerTest.steps].filter((s) => s.enabled).sort((a, b) => a.position - b.position);
  const consumerOverlapped = new Set(sharedAuthPrefix.overlapStepIdsByTestId[consumerTest.testId] ?? []);
  const consumerSkipPrefixStepOrdinals =
    consumerTest.testId === sharedAuthPrefix.sourceTestId
      ? sharedAuthPrefix.prefixSteps.map((_, idx) => idx + 1)
      : consumerEnabled
          .map((s, idx) => (consumerOverlapped.has(s.id) ? idx + 1 : -1))
          .filter((ord) => ord > 0);
  const mappingAuthContinuation: WebPlanAuthContinuation = {
    ...authContinuation,
    skipPrefixStepOrdinals: consumerSkipPrefixStepOrdinals,
  };
  const handoffMappingDraft = {
    schemaVersion: 'step-handoff-mapping.v1',
    workspaceId: analysis.workspaceId,
    projectId: analysis.projectId,
    consumerTestId: consumerTest.testId,
    consumerTestVersion: consumerTest.version,
    prerequisiteSummary: `Continue signed-in session from "${sharedAuthPrefix.sourceTestName}" into "${consumerTest.name}".`,
    sourceTestId: sharedAuthPrefix.sourceTestId,
    sourceTestName: sharedAuthPrefix.sourceTestName,
    sourceTestVersion: sharedAuthPrefix.sourceTestVersion,
    includedStepIds: sharedAuthPrefix.prefixStepIds,
    includedStepOrdinalEnd: sharedAuthPrefix.includedStepOrdinalEnd,
    omittedStepIds: sharedAuthPrefix.omittedStepIds,
    terminalAssertStepId: sharedAuthPrefix.prefixStepIds.at(-1) ?? '',
    requiredAccountRole: sharedAuthPrefix.requiredAccountRole,
    allowExistingStateReuse: true,
    capturePolicy: sharedAuthPrefix.capturePolicy,
    authContinuation: mappingAuthContinuation,
    outputs: [
      {
        name: 'verifiedOrigin',
        type: 'url_path',
        redactionClass: 'PUBLIC_IDENTIFIER',
        extractHint: 'Verified session origin after auth continuation check',
      },
    ],
    cleanupStrategy: { kind: 'NONE', reverseOrder: true },
    provenance: {
      plannedBy: input.plannedBy === 'decision-model' ? 'hermes' : 'deterministic',
      hermesCalls: input.plannedBy === 'decision-model' ? 1 : 0,
    },
  };

  return {
    plannedBy: input.plannedBy ?? 'deterministic',
    rationale:
      input.rationale ??
      `Deduplicated ${sharedAuthPrefix.deduplicatedFollowingTestIds.length} overlapping auth prefix(es) and preserved single-execution auth continuation (${sharedAuthPrefix.capturePolicy}).`,
    combinedName,
    goal,
    steps: combinedSteps,
    authContinuation,
    capturePolicy: sharedAuthPrefix.capturePolicy,
    skippedPrefixHash,
    journeyComposition,
    handoffMappingDraft,
  };
}

/** Local/OSS deterministic StepCombinationActivities factory for worker registration & offline tests. */
export function createLocalStepCombinationActivities(options?: {
  persist?: (input: {
    readonly request: StepCombinationWorkflowInput;
    readonly analysis: StepOverlapAnalysis;
    readonly synthesis: StepCombinationSynthesis;
  }) => Promise<PersistedCombinedTestResult>;
}): StepCombinationActivities {
  return {
    async analyzeTestStepOverlap(input) {
      return analyzeStepOverlapDeterministic(input);
    },
    async synthesizeCombinedSteps(input) {
      return synthesizeCombinedStepsDeterministic(input);
    },
    async persistCombinedTestAndHandoff(input) {
      if (options?.persist) {
        return options.persist(input);
      }
      const mappingId = `shm_${stableHexDigest(
        `${input.request.workspaceId}:${input.request.projectId}:${input.request.testIds.join(',')}`,
        32,
      )}`;
      return {
        status: input.request.previewOnly ? 'PREVIEW' : 'COMBINED',
        mappingId,
        synthesis: input.synthesis,
      };
    },
  };
}

export async function StepCombinationWorkflow(
  input: StepCombinationWorkflowInput,
): Promise<PersistedCombinedTestResult> {
  const testCount = Math.max(input.testIds.length, input.tests?.length ?? 0);
  if (testCount < 2) {
    throw ApplicationFailure.nonRetryable(
      'StepCombinationWorkflow requires at least 2 Tests to combine.',
      'INVALID_COMBINATION_INPUT',
    );
  }

  const analysis = await controlActs.analyzeTestStepOverlap(input);
  if (analysis.ambiguityReason) {
    return {
      status: 'BLOCKED',
      blockedReason: analysis.ambiguityReason,
      synthesis: synthesizeCombinedStepsDeterministic({ request: input, analysis }),
    };
  }

  const synthesis = await controlActs.synthesizeCombinedSteps({ request: input, analysis });
  return await controlActs.persistCombinedTestAndHandoff({
    request: input,
    analysis,
    synthesis,
  });
}
