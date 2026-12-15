// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

/**
 * Shared Finite State Machine kernel and canonical lifecycle envelopes across
 * UX (UI components), DX (type-safe transitions), and AX (CLI / MCP / Hermes agents).
 */

export interface LifecycleNextAction<A extends string = string> {
  readonly code: A;
  readonly label: string;
  readonly poll_after_ms?: number;
  readonly cli_command?: string;
  readonly mcp_tool?: string;
}

export interface LifecycleEnvelope<
  S extends string = string,
  P extends string = string,
  R extends string = string,
  A extends string = string,
> {
  readonly state: S;
  readonly phase: P;
  readonly version: number;
  readonly reason_code: R | null;
  readonly is_terminal: boolean;
  readonly retryable: boolean;
  readonly updated_at: string;
  readonly lease_expires_at: string | null;
  readonly next_action: LifecycleNextAction<A> | null;
}

export interface StateMachineSpec<S extends string, E extends string> {
  readonly name: string;
  readonly initial: S;
  readonly terminal: readonly S[];
  readonly transitions: Readonly<Record<S, Readonly<Partial<Record<E, S>>>>>;
}

export class InvalidStateTransitionError extends Error {
  readonly machine: string;
  readonly from: string;
  readonly event: string;

  constructor(machine: string, from: string, event: string) {
    super(`Invalid ${machine} transition: ${from} -> [${event}]`);
    this.name = 'InvalidStateTransitionError';
    this.machine = machine;
    this.from = from;
    this.event = event;
  }
}

export interface StateMachine<S extends string, E extends string> {
  readonly name: string;
  readonly initial: S;
  readonly terminal: ReadonlySet<S>;
  canTransition(from: S, event: E): boolean;
  transition(from: S, event: E): S;
  isTerminal(state: S): boolean;
  nextEvents(from: S): readonly E[];
}

export function defineStateMachine<S extends string, E extends string>(
  spec: StateMachineSpec<S, E>,
): StateMachine<S, E> {
  const terminal = new Set<S>(spec.terminal);
  return {
    name: spec.name,
    initial: spec.initial,
    terminal,
    canTransition(from: S, event: E): boolean {
      const table = spec.transitions[from];
      return Boolean(table && Object.hasOwn(table, event) && table[event] !== undefined);
    },
    transition(from: S, event: E): S {
      const next = spec.transitions[from]?.[event];
      if (next === undefined) {
        throw new InvalidStateTransitionError(spec.name, from, event);
      }
      return next;
    },
    isTerminal(state: S): boolean {
      return terminal.has(state);
    },
    nextEvents(from: S): readonly E[] {
      const table = spec.transitions[from];
      return table ? (Object.keys(table) as E[]) : [];
    },
  };
}

export function buildLifecycleEnvelope<
  S extends string,
  P extends string,
  R extends string,
  A extends string,
>(input: {
  readonly state: S;
  readonly phase: P;
  readonly version?: number;
  readonly reasonCode?: R | null;
  readonly isTerminal: boolean;
  readonly retryable: boolean;
  readonly updatedAt: string;
  readonly leaseExpiresAt?: string | null;
  readonly nextAction?: LifecycleNextAction<A> | null;
}): LifecycleEnvelope<S, P, R, A> {
  return {
    state: input.state,
    phase: input.phase,
    version: input.version ?? 1,
    reason_code: input.reasonCode ?? null,
    is_terminal: input.isTerminal,
    retryable: input.retryable,
    updated_at: input.updatedAt,
    lease_expires_at: input.leaseExpiresAt ?? null,
    next_action: input.nextAction ?? null,
  };
}

// --- 1. Canonical Run Execution Lifecycle ---

export type RunExecutionState =
  | 'READY'
  | 'QUEUED'
  | 'PROVISIONING'
  | 'RUNNING'
  | 'PASSED'
  | 'FAILED'
  | 'ERROR'
  | 'CANCELLED';

export type RunExecutionEvent =
  | 'QUEUE'
  | 'ADMIT'
  | 'START_BROWSER'
  | 'PASS'
  | 'FAIL_ASSERTION'
  | 'FAIL_INFRA'
  | 'CANCEL';

export const RUN_EXECUTION_MACHINE = defineStateMachine<RunExecutionState, RunExecutionEvent>({
  name: 'RunExecution',
  initial: 'READY',
  terminal: ['PASSED', 'FAILED', 'ERROR', 'CANCELLED'],
  transitions: {
    READY: { QUEUE: 'QUEUED', ADMIT: 'PROVISIONING', CANCEL: 'CANCELLED', FAIL_INFRA: 'ERROR' },
    QUEUED: { ADMIT: 'PROVISIONING', START_BROWSER: 'RUNNING', CANCEL: 'CANCELLED', FAIL_INFRA: 'ERROR' },
    PROVISIONING: { START_BROWSER: 'RUNNING', PASS: 'PASSED', FAIL_ASSERTION: 'FAILED', FAIL_INFRA: 'ERROR', CANCEL: 'CANCELLED' },
    RUNNING: { PASS: 'PASSED', FAIL_ASSERTION: 'FAILED', FAIL_INFRA: 'ERROR', CANCEL: 'CANCELLED' },
    PASSED: {},
    FAILED: {},
    ERROR: {},
    CANCELLED: {},
  },
});

export type RunEvidencePhase = 'CAPTURING' | 'FINALIZING' | 'READY' | 'PARTIAL' | 'EMPTY';
export type RunReplayPhase = 'NONE' | 'SYNTHESIZING' | 'READY_MP4' | 'READY_WEBM' | 'UNAVAILABLE';

// --- 2. Run Media Stage FSM (UI) ---

export type RunMediaStageStatus =
  | 'waiting_for_session'
  | 'live_stream'
  | 'finalizing_recording'
  | 'loading_video'
  | 'ready_video'
  | 'recording_not_captured'
  | 'media_error';

export type RunMediaStageEvent =
  | 'LIVE_READY'
  | 'TERMINAL_REACHED'
  | 'RETRY_FINALIZE'
  | 'FETCH_VIDEO'
  | 'VIDEO_LOADED'
  | 'NO_RECORDING'
  | 'FAIL'
  | 'RESET';

export const RUN_MEDIA_STAGE_MACHINE = defineStateMachine<RunMediaStageStatus, RunMediaStageEvent>({
  name: 'RunMediaStage',
  initial: 'waiting_for_session',
  terminal: [],
  transitions: {
    waiting_for_session: { LIVE_READY: 'live_stream', TERMINAL_REACHED: 'finalizing_recording', FETCH_VIDEO: 'loading_video', NO_RECORDING: 'recording_not_captured', FAIL: 'media_error', RESET: 'waiting_for_session' },
    live_stream: { TERMINAL_REACHED: 'finalizing_recording', FETCH_VIDEO: 'loading_video', NO_RECORDING: 'recording_not_captured', FAIL: 'media_error', RESET: 'waiting_for_session' },
    finalizing_recording: { RETRY_FINALIZE: 'finalizing_recording', FETCH_VIDEO: 'loading_video', NO_RECORDING: 'recording_not_captured', FAIL: 'media_error', RESET: 'waiting_for_session' },
    loading_video: { VIDEO_LOADED: 'ready_video', RETRY_FINALIZE: 'finalizing_recording', NO_RECORDING: 'recording_not_captured', FAIL: 'media_error', RESET: 'waiting_for_session' },
    ready_video: { FAIL: 'media_error', FETCH_VIDEO: 'loading_video', RESET: 'waiting_for_session' },
    recording_not_captured: { FETCH_VIDEO: 'loading_video', RETRY_FINALIZE: 'finalizing_recording', RESET: 'waiting_for_session' },
    media_error: { FETCH_VIDEO: 'loading_video', RETRY_FINALIZE: 'finalizing_recording', LIVE_READY: 'live_stream', RESET: 'waiting_for_session' },
  },
});

// --- 3. Evidence Resource Tab FSM (UI) ---

export type EvidenceResourceStatus =
  | 'live_unsupported'
  | 'live_streaming'
  | 'awaiting_finalization'
  | 'loading'
  | 'ready'
  | 'not_captured'
  | 'unauthorized'
  | 'error';

export type EvidenceResourceEvent =
  | 'STREAM_DATA'
  | 'FINALIZE'
  | 'RESOLVE'
  | 'EMPTY'
  | 'UNAUTHORIZED'
  | 'FAIL'
  | 'RETRY'
  | 'RESET';

export const EVIDENCE_RESOURCE_MACHINE = defineStateMachine<EvidenceResourceStatus, EvidenceResourceEvent>({
  name: 'EvidenceResource',
  initial: 'awaiting_finalization',
  terminal: [],
  transitions: {
    live_unsupported: { STREAM_DATA: 'live_streaming', FINALIZE: 'loading', UNAUTHORIZED: 'unauthorized', RESET: 'awaiting_finalization' },
    live_streaming: { STREAM_DATA: 'live_streaming', FINALIZE: 'loading', UNAUTHORIZED: 'unauthorized', FAIL: 'error', RESET: 'awaiting_finalization' },
    awaiting_finalization: { STREAM_DATA: 'live_streaming', FINALIZE: 'loading', RESOLVE: 'ready', EMPTY: 'not_captured', UNAUTHORIZED: 'unauthorized', FAIL: 'error', RESET: 'awaiting_finalization' },
    loading: { RESOLVE: 'ready', EMPTY: 'not_captured', UNAUTHORIZED: 'unauthorized', FAIL: 'error', RESET: 'awaiting_finalization' },
    ready: { STREAM_DATA: 'live_streaming', RETRY: 'loading', RESOLVE: 'ready', UNAUTHORIZED: 'unauthorized', FAIL: 'error', RESET: 'awaiting_finalization' },
    not_captured: { RETRY: 'loading', RESOLVE: 'ready', UNAUTHORIZED: 'unauthorized', RESET: 'awaiting_finalization' },
    unauthorized: { RETRY: 'loading', RESET: 'awaiting_finalization' },
    error: { RETRY: 'loading', RESOLVE: 'ready', EMPTY: 'not_captured', UNAUTHORIZED: 'unauthorized', RESET: 'awaiting_finalization' },
  },
});

// --- 4. Onboarding & Test Generation FSM ---

export type OnboardingGenerationState =
  | 'QUEUED'
  | 'DISCOVERING'
  | 'EXPLORING_TARGET'
  | 'PLANNING'
  | 'VALIDATING'
  | 'READY'
  | 'FAILED';

export type OnboardingGenerationEvent =
  | 'START_DISCOVERY'
  | 'START_EXPLORE'
  | 'START_PLANNING'
  | 'START_VALIDATION'
  | 'COMMIT'
  | 'FAIL';

export const ONBOARDING_GENERATION_MACHINE = defineStateMachine<OnboardingGenerationState, OnboardingGenerationEvent>({
  name: 'OnboardingGeneration',
  initial: 'QUEUED',
  terminal: ['READY', 'FAILED'],
  transitions: {
    QUEUED: { START_DISCOVERY: 'DISCOVERING', START_PLANNING: 'PLANNING', COMMIT: 'READY', FAIL: 'FAILED' },
    DISCOVERING: { START_EXPLORE: 'EXPLORING_TARGET', START_PLANNING: 'PLANNING', COMMIT: 'READY', FAIL: 'FAILED' },
    EXPLORING_TARGET: { START_PLANNING: 'PLANNING', COMMIT: 'READY', FAIL: 'FAILED' },
    PLANNING: { START_VALIDATION: 'VALIDATING', COMMIT: 'READY', FAIL: 'FAILED' },
    VALIDATING: { COMMIT: 'READY', FAIL: 'FAILED' },
    READY: {},
    FAILED: {},
  },
});

// --- 5. Verified Fix & Project Bug FSMs ---

export type VerifiedFixState =
  | 'REQUESTED'
  | 'CLAIMED'
  | 'PATCH_PROPOSED'
  | 'PUSHED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'DRAFT_OPENED'
  | 'REJECTED'
  | 'PATCH_INVALID'
  | 'UNVERIFIED'
  | 'CANCELLED'
  | 'EXPIRED';

export type VerifiedFixEvent =
  | 'CLAIM'
  | 'PROPOSE_PATCH'
  | 'PUSH_BRANCH'
  | 'START_VERIFY'
  | 'PASS_VERIFY'
  | 'OPEN_DRAFT'
  | 'REJECT_PATCH'
  | 'INVALIDATE_PATCH'
  | 'FAIL_VERIFY'
  | 'CANCEL'
  | 'EXPIRE';

export const VERIFIED_FIX_MACHINE = defineStateMachine<VerifiedFixState, VerifiedFixEvent>({
  name: 'VerifiedFixJob',
  initial: 'REQUESTED',
  terminal: ['DRAFT_OPENED', 'REJECTED', 'PATCH_INVALID', 'UNVERIFIED', 'CANCELLED', 'EXPIRED'],
  transitions: {
    REQUESTED: { CLAIM: 'CLAIMED', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED', REJECT_PATCH: 'REJECTED' },
    CLAIMED: { PROPOSE_PATCH: 'PATCH_PROPOSED', CLAIM: 'CLAIMED', REJECT_PATCH: 'REJECTED', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED' },
    PATCH_PROPOSED: { PUSH_BRANCH: 'PUSHED', INVALIDATE_PATCH: 'PATCH_INVALID', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED' },
    PUSHED: { START_VERIFY: 'VERIFYING', PASS_VERIFY: 'VERIFIED', FAIL_VERIFY: 'UNVERIFIED', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED' },
    VERIFYING: { PASS_VERIFY: 'VERIFIED', FAIL_VERIFY: 'UNVERIFIED', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED' },
    VERIFIED: { OPEN_DRAFT: 'DRAFT_OPENED', CANCEL: 'CANCELLED', EXPIRE: 'EXPIRED' },
    DRAFT_OPENED: {},
    REJECTED: {},
    PATCH_INVALID: {},
    UNVERIFIED: {},
    CANCELLED: {},
    EXPIRED: {},
  },
});

export type ProjectBugStateGroup = 'TRIAGE' | 'OPEN' | 'FIXING' | 'DRAFT_PR' | 'RESOLVED' | 'IGNORED';
export type ProjectBugEvent = 'ACCEPT' | 'START_FIX' | 'OPEN_DRAFT_PR' | 'REOPEN' | 'ABORT_FIX' | 'RESOLVE' | 'IGNORE' | 'REGRESS';

export const PROJECT_BUG_MACHINE = defineStateMachine<ProjectBugStateGroup, ProjectBugEvent>({
  name: 'ProjectBug',
  initial: 'TRIAGE',
  terminal: [],
  transitions: {
    TRIAGE: { ACCEPT: 'OPEN', START_FIX: 'FIXING', IGNORE: 'IGNORED', RESOLVE: 'RESOLVED' },
    OPEN: { START_FIX: 'FIXING', IGNORE: 'IGNORED', RESOLVE: 'RESOLVED' },
    FIXING: { OPEN_DRAFT_PR: 'DRAFT_PR', ABORT_FIX: 'OPEN', RESOLVE: 'RESOLVED', IGNORE: 'IGNORED' },
    DRAFT_PR: { RESOLVE: 'RESOLVED', REOPEN: 'OPEN', START_FIX: 'FIXING' },
    RESOLVED: { REGRESS: 'OPEN', REOPEN: 'OPEN' },
    IGNORED: { REOPEN: 'OPEN', REGRESS: 'OPEN' },
  },
});

// --- 6. ODR Device Session Lease FSM ---

export type OdrSessionState =
  | 'RESERVING'
  | 'ALLOCATING'
  | 'LAUNCHING'
  | 'READY'
  | 'RELEASING'
  | 'VERIFIED_CLOSED'
  | 'CLOSURE_UNVERIFIED';

export type OdrSessionEvent = 'ALLOCATE' | 'LAUNCH' | 'BECOME_READY' | 'RELEASE' | 'VERIFY_CLOSED' | 'FAIL_CLOSURE';

export const ODR_SESSION_LEASE_MACHINE = defineStateMachine<OdrSessionState, OdrSessionEvent>({
  name: 'OdrSessionLease',
  initial: 'RESERVING',
  terminal: ['VERIFIED_CLOSED', 'CLOSURE_UNVERIFIED'],
  transitions: {
    RESERVING: { ALLOCATE: 'ALLOCATING', RELEASE: 'RELEASING', FAIL_CLOSURE: 'CLOSURE_UNVERIFIED' },
    ALLOCATING: { LAUNCH: 'LAUNCHING', BECOME_READY: 'READY', RELEASE: 'RELEASING', FAIL_CLOSURE: 'CLOSURE_UNVERIFIED' },
    LAUNCHING: { BECOME_READY: 'READY', RELEASE: 'RELEASING', FAIL_CLOSURE: 'CLOSURE_UNVERIFIED' },
    READY: { RELEASE: 'RELEASING', FAIL_CLOSURE: 'CLOSURE_UNVERIFIED' },
    RELEASING: { VERIFY_CLOSED: 'VERIFIED_CLOSED', FAIL_CLOSURE: 'CLOSURE_UNVERIFIED' },
    VERIFIED_CLOSED: {},
    CLOSURE_UNVERIFIED: {},
  },
});
