// SPDX-License-Identifier: MIT
// Compact Temporal-safe session & step-level runner contracts shared between
// workflow orchestration (`temporal/*`), session managers (`devices/*`), and step runners (`runs/*`).
//
// IMPORTANT: This file is imported by Temporal workflow bundles via `temporal/shared.ts`.
// Keep ONLY type imports and pure, deterministic functions here — never import `node:*`,
// stores, Playwright, or network clients.
import type { TestStep } from '@qa-army-platform/contracts';
import type { RunJob } from './engine.ts';

/** Maximum serialized byte budget for a SessionHandle stored in Temporal workflow history. */
export const MAX_SESSION_HANDLE_BYTES = 2_048;

/** Maximum serialized byte budget for compact turn-level exploration observations/results. */
export const MAX_EXPLORE_PAYLOAD_BYTES = 16_384;

export type StepRunnerKind = 'e2e' | 'midscene';

export type StepAttemptStatus = 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED';

export type StepAttemptFailureCode =
  | 'ASSERTION_FAILED'
  | 'ASSERTION_INCONCLUSIVE'
  | 'NOT_ACTIONABLE'
  | 'STEP_BUDGET_EXHAUSTED'
  | 'POLICY_DENIED'
  | 'STEP_TIMEOUT';

export type StepLiveActivity = 'observe' | 'model' | 'action' | 'replay';

export interface SessionDeviceInfo {
  readonly provider: string;
  readonly name: string;
  readonly os: string;
  readonly kind: 'real' | 'emulator' | 'simulator' | 'browser';
}

export interface SessionViewport {
  readonly width: number;
  readonly height: number;
}

/**
 * Compact (<2 KB) handle referencing a live browser/device session across per-step activities.
 *
 * Security hygiene: NEVER put raw CDP URLs with embedded tokens, auth headers, cookies, or secrets
 * in `SessionHandle`. `endpointRef` is an opaque lease reference (e.g. `local-chromium:<leaseId>`
 * or `odr:<leaseId>`) resolved inside worker activities via a worker-local lease table or ODR store.
 */
export interface SessionHandle {
  readonly sessionId: string;
  readonly leaseId: string;
  readonly runId: string;
  readonly teamId: string;
  readonly lane: 'real' | 'mock';
  /** Worker-local sticky queue (e.g. `qaarmy-session-<workerId>`) for local Chromium, or `null` for remote ODR sessions. */
  readonly stickyTaskQueue: string | null;
  /** Opaque endpoint reference resolved by worker activities — never a raw tokenized URL or header. */
  readonly endpointRef: string;
  readonly provider: string;
  readonly device: SessionDeviceInfo;
  readonly viewport: SessionViewport;
  /** Epoch milliseconds when host-owned continuous recording started (anchors unified `replayOffsetMs`). */
  readonly recordingStartEpochMs: number;
  /** Validated target origin (`scheme://host[:port]`) for deterministic same-origin guardrails. */
  readonly targetOrigin: string;
}

export interface StepAttemptInput {
  readonly session: SessionHandle;
  readonly job: RunJob;
  /** 1-based step ordinal across the run (project setup steps followed by test steps). */
  readonly stepOrdinal: number;
  readonly stepId: string;
  readonly step: TestStep;
  /** 1 = default `e2e` attempt, 2 = `midscene` specialist escalation on the same live page. */
  readonly attempt: number;
  readonly runner: StepRunnerKind;
  /** Leased Test Account reference, if any (never raw credentials). */
  readonly userRef: string | null;
  /** Optional concise reason for specialist escalation (no secrets). */
  readonly escalationReason?: string;
}

export interface StepJudgedFrom {
  readonly screenshot: boolean;
  readonly dom: boolean;
  readonly degraded: 'PIXEL_TAINTED' | 'MASKING_UNPROVEN' | 'UNSUPPORTED_CAPABILITY' | null;
  readonly logs: null;
}

export type StepActivityType =
  | 'CLICK'
  | 'TYPE'
  | 'WAIT'
  | 'SCROLL'
  | 'NAVIGATE'
  | 'CAPTURE_SCREENSHOT'
  | 'ASSERT';

/** Maximum number of compact substep activities retained per `StepAttemptSummary` for Temporal history safety. */
export const MAX_STEP_ATTEMPT_ACTIVITIES = 20;

export interface StepAttemptActivity {
  readonly kind: 'action' | 'assertion';
  readonly type: StepActivityType;
  readonly command: string;
  readonly summary: string;
  readonly status: 'PASSED' | 'FAILED' | 'SKIPPED' | 'ERROR';
  readonly source?: StepSubstepSource;
  readonly tag?: string;
  readonly code?: string;
  readonly tookMs?: number;
  readonly tokens?: { readonly input: number; readonly output: number };
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly screenDiff?: string;
  readonly liveActivity?: StepLiveActivity;
  readonly reasoning?: string;
  readonly reason?: string;
  readonly decision?: 'allowed' | 'denied';
  readonly expectation?: string;
  readonly actualSummary?: string;
  readonly judgedFrom?: StepJudgedFrom;
  readonly replayOffsetMs?: number;
}

export interface StepAttemptSummary {
  readonly stepId: string;
  readonly stepOrdinal: number;
  readonly attempt: number;
  readonly runner: StepRunnerKind;
  readonly status: StepAttemptStatus;
  readonly failureCode?: StepAttemptFailureCode;
  readonly reason?: string;
  readonly observedUrl?: string;
  readonly durationMs: number;
  readonly modelCalls: number;
  readonly replayStartOffsetMs: number;
  readonly replayEndOffsetMs: number;
  readonly screenshotKey?: string;
  readonly activities?: readonly StepAttemptActivity[];
}

export type StepSubstepSource =
  | 'midscene'
  | 'model'
  | 'engine'
  | 'observation'
  | 'poll'
  | 'policy'
  | 'schema'
  | 'navigation'
  | 'tool-proposal'
  | 'other'
  | 'cache'
  | 'report'
  | 'check'
  | 'attempt';

export interface StepSubstepFacts {
  readonly source: StepSubstepSource;
  readonly tag?: string;
  readonly code?: string;
  readonly tookMs?: number;
  readonly tokens?: { readonly input: number; readonly output: number };
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly screenDiff?: string;
  readonly liveActivity?: StepLiveActivity;
  readonly reasoning?: string;
  readonly decision?: 'allowed' | 'denied';
}

/**
 * Compact `run-event.v2` event emitted by step runners (`E2eStepRunner`, `MidsceneStepRunner`)
 * so `Transcript.svelte` projects `TranscriptStep` -> `TranscriptAttempt` -> streamed `SubstepFacts`.
 */
export interface StepRunEventV2 {
  readonly schemaVersion: 'run-event.v2';
  readonly eventId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly elapsedMs: number;
  readonly replayOffsetMs: number | null;
  readonly kind: 'step.state' | 'action' | 'assertion';
  readonly type: string;
  readonly phase: 'STARTED' | 'COMPLETED' | null;
  readonly outcome: 'PASSED' | 'FAILED' | 'BLOCKED' | 'ERROR' | 'SKIPPED' | null;
  readonly correlation: {
    readonly stepId: string;
    readonly actionId: string | null;
    readonly assertionId: string | null;
  };
  readonly safePayload: Readonly<Record<string, unknown>>;
  readonly substepFacts?: StepSubstepFacts;
}

export interface StepRunnerContext {
  readonly signal?: AbortSignal;
  /** The most this step may take once the runner is up. Past it the step is BLOCKED with STEP_TIMEOUT and the session goes on. */
  readonly timeoutMs?: number;
  /** false: don't also judge a last act's goal on screen (an exploration turn is not the end of a Test). */
  readonly checkGoal?: boolean;
  readonly onProgress?: (line: string) => void;
  readonly onEvent?: (event: StepRunEventV2) => void | Promise<void>;
}

/** Unified per-step execution seam implemented by `E2eStepRunner` and `MidsceneStepRunner`. */
export interface StepRunnerPort {
  readonly runner: StepRunnerKind;
  runStep(input: StepAttemptInput, context?: StepRunnerContext): Promise<StepAttemptSummary>;
}

/** Worker-local resolved CDP connection details (NEVER serialized into Temporal history). */
export interface ResolvedSessionEndpoint {
  readonly cdpEndpoint: string;
  readonly vercelBypassSecret?: string;
  readonly extraHTTPHeaders?: Readonly<Record<string, string>>;
}

export interface SessionEndpointResolver {
  resolveEndpoint(endpointRef: string): Promise<ResolvedSessionEndpoint> | ResolvedSessionEndpoint;
}

export interface FinalizedSessionArtifacts {
  readonly sessionId: string;
  readonly leaseId: string;
  readonly videoKey?: string;
  readonly webmKey?: string;
  readonly consoleKey?: string;
  readonly networkKey?: string;
  /** How many console and network records the session kept, and why saving them failed when it did. */
  readonly logs?: { readonly console: number; readonly network: number; readonly error?: string };
  readonly recordingStartEpochMs: number;
  readonly durationMs: number;
  readonly closureVerified: boolean;
}

/** Compact (<16 KB) observation artifact reference returned by `observeScreenActivity`. */
export interface ExploreObservationRef {
  readonly turn: number;
  readonly observedUrl: string;
  readonly observedOrigin: string;
  readonly routePath: string;
  readonly sameOrigin: boolean;
  readonly pageTitle?: string;
  readonly httpStatus?: number;
  readonly screenshotKey?: string;
  readonly domSummaryKey?: string;
  readonly interactiveSummary?: string;
  readonly hasCanvasOrWebGL?: boolean;
  readonly consoleErrorCount?: number;
  readonly networkErrorCount?: number;
  readonly replayOffsetMs: number;
  readonly capturedAt: string;
}

/** Decision returned by `decideNextExploreStepActivity` on `CONTROL_QUEUE`. */
export interface ExploreStepDecision {
  readonly action: 'step' | 'stop';
  readonly runner?: StepRunnerKind;
  readonly title?: string;
  readonly instruction?: string;
  readonly targetRoute?: string;
  readonly reason?: string;
  readonly stopReason?: 'finished' | 'step-limit' | 'time' | 'stuck' | 'policy';
}

/** Compact (<16 KB) result returned by `executeExploreStepActivity`. */
export interface ExploreTurnResult {
  readonly turn: number;
  readonly stepId: string;
  readonly runner: StepRunnerKind;
  readonly title: string;
  readonly instruction: string;
  readonly status: StepAttemptStatus;
  readonly failureCode?: StepAttemptFailureCode;
  readonly observedUrl?: string;
  readonly routePath?: string;
  readonly sameOrigin: boolean;
  readonly summary?: string;
  readonly durationMs: number;
  readonly modelCalls: number;
  readonly replayStartOffsetMs: number;
  readonly replayEndOffsetMs: number;
  readonly screenshotKey?: string;
  readonly findingsAdded?: number;
  readonly policyDenied?: boolean;
}

/** State carried across Temporal `continueAsNew` boundaries in `DiscoveryRunWorkflow`. */
export interface DiscoveryContinuationState {
  readonly session: SessionHandle;
  readonly visitedRoutes: readonly string[];
  readonly turnsCompleted: number;
  readonly findingsArtifactKey?: string;
  readonly blockedOriginCount?: number;
  readonly startedAtEpochMs: number;
  readonly observedSteps?: readonly {
    readonly title: string;
    readonly instruction: string;
    readonly status: string;
    readonly summary?: string;
    readonly observedUrl?: string;
    readonly substeps?: readonly Record<string, unknown>[];
  }[];
  readonly lastFailureCode?: StepAttemptFailureCode;
}

const ENDPOINT_REF_PATTERN = /^[a-z0-9][a-z0-9._-]{1,32}:[A-Za-z0-9._-]{1,128}$/;
const FORBIDDEN_ENDPOINT_SECRET_RE = /(?:wss?:\/\/|https?:\/\/|[?&](?:token|api[_-]?key|auth|secret|key)=|authorization|bearer\s+)/i;

/** Maximum serialized byte budget for a `SessionHandle` stored in Temporal workflow history. */
export const MAX_ACTIVITY_SUMMARY_CHARS = 200;
export const MAX_ACTIVITY_REASONING_CHARS = 240;
export const MAX_ACTIVITY_SCREEN_DIFF_CHARS = 160;

export function truncateActivityText(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
}

/**
 * Merges a `StepAttemptActivity` update into a bounded per-attempt map (max `MAX_STEP_ATTEMPT_ACTIVITIES`
 * entries). At the cap the oldest activity after the first makes room, so the record of a long step ends with what
 * it did last. Never drops an assertion activity.
 */
export function recordBoundedStepActivity(
  map: Map<string, StepAttemptActivity>,
  key: string,
  next: StepAttemptActivity,
  maxEntries: number = MAX_STEP_ATTEMPT_ACTIVITIES,
): void {
  const normalized: StepAttemptActivity = {
    ...next,
    summary: truncateActivityText(next.summary, MAX_ACTIVITY_SUMMARY_CHARS) ?? next.command,
    ...(next.reasoning !== undefined ? { reasoning: truncateActivityText(next.reasoning, MAX_ACTIVITY_REASONING_CHARS) } : {}),
    ...(next.reason !== undefined ? { reason: truncateActivityText(next.reason, MAX_ACTIVITY_SUMMARY_CHARS) } : {}),
    ...(next.screenDiff !== undefined ? { screenDiff: truncateActivityText(next.screenDiff, MAX_ACTIVITY_SCREEN_DIFF_CHARS) } : {}),
    ...(next.expectation !== undefined ? { expectation: truncateActivityText(next.expectation, MAX_ACTIVITY_SUMMARY_CHARS) } : {}),
    ...(next.actualSummary !== undefined ? { actualSummary: truncateActivityText(next.actualSummary, MAX_ACTIVITY_SUMMARY_CHARS) } : {}),
  };
  const existing = map.get(key);
  if (existing) {
    map.set(key, {
      ...existing,
      ...normalized,
      summary: normalized.summary || existing.summary,
      tokens: normalized.tokens ?? existing.tokens,
      cacheReadTokens: normalized.cacheReadTokens ?? existing.cacheReadTokens,
      cacheWriteTokens: normalized.cacheWriteTokens ?? existing.cacheWriteTokens,
      tookMs: normalized.tookMs ?? existing.tookMs,
      screenDiff: normalized.screenDiff ?? existing.screenDiff,
      reasoning: normalized.reasoning ?? existing.reasoning,
      reason: normalized.reason ?? existing.reason,
      code: normalized.code ?? existing.code,
      decision: normalized.decision ?? existing.decision,
      liveActivity: normalized.liveActivity ?? existing.liveActivity,
      expectation: normalized.expectation ?? existing.expectation,
      actualSummary: normalized.actualSummary ?? existing.actualSummary,
      judgedFrom: normalized.judgedFrom ?? existing.judgedFrom,
      replayOffsetMs: existing.replayOffsetMs ?? normalized.replayOffsetMs,
    });
    return;
  }
  if (map.size >= maxEntries) {
    const removable = [...map].filter(([, activity]) => activity.kind !== 'assertion').map(([candidate]) => candidate);
    const opening = map.keys().next().value;
    const oldest = removable.find((candidate) => candidate !== opening) ?? (normalized.kind === 'assertion' ? removable[0] : undefined);
    if (oldest === undefined) return;
    map.delete(oldest);
  }
  map.set(key, normalized);
}

/** Computes a non-negative replay offset in ms anchored to the session's recording start epoch. */
export function replayOffsetFrom(recordingStartEpochMs: number, nowEpochMs: number = Date.now()): number {
  if (!Number.isFinite(recordingStartEpochMs) || !Number.isFinite(nowEpochMs)) return 0;
  return Math.max(0, Math.round(nowEpochMs - recordingStartEpochMs));
}

/**
 * Validates that a `SessionHandle` contains no raw CDP URLs, tokens, or oversized fields before
 * returning it into Temporal workflow history.
 */
export function assertSafeSessionHandle(handle: SessionHandle): SessionHandle {
  if (!ENDPOINT_REF_PATTERN.test(handle.endpointRef) || FORBIDDEN_ENDPOINT_SECRET_RE.test(handle.endpointRef)) {
    throw new Error(`SessionHandle.endpointRef must be an opaque "<provider>:<leaseId>" reference without URLs or secrets (got "${handle.endpointRef.slice(0, 48)}")`);
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(handle.targetOrigin);
  } catch {
    throw new Error(`SessionHandle.targetOrigin must be a valid origin (got "${handle.targetOrigin.slice(0, 64)}")`);
  }
  if ((parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') || parsedOrigin.origin !== handle.targetOrigin || parsedOrigin.username || parsedOrigin.password) {
    throw new Error(`SessionHandle.targetOrigin must be a bare http(s) origin without credentials or path (got "${handle.targetOrigin.slice(0, 64)}")`);
  }
  const { targetOrigin: _origin, ...rest } = handle;
  if (FORBIDDEN_ENDPOINT_SECRET_RE.test(JSON.stringify(rest))) {
    throw new Error('SessionHandle payload must not contain raw CDP endpoints, tokens, or auth headers');
  }
  const serialized = JSON.stringify(handle);
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > MAX_SESSION_HANDLE_BYTES) {
    throw new Error(`SessionHandle exceeds ${MAX_SESSION_HANDLE_BYTES} byte Temporal history budget (${byteLength} bytes)`);
  }
  return handle;
}
