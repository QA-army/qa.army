import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EVIDENCE_RESOURCE_MACHINE,
  InvalidStateTransitionError,
  ODR_SESSION_LEASE_MACHINE,
  ONBOARDING_GENERATION_MACHINE,
  PROJECT_BUG_MACHINE,
  RUN_EXECUTION_MACHINE,
  RUN_MEDIA_STAGE_MACHINE,
  VERIFIED_FIX_MACHINE,
  buildLifecycleEnvelope,
} from '../dist/state-machines.js';

test('RUN_EXECUTION_MACHINE enforces valid lifecycle transitions and terminal boundaries', () => {
  assert.equal(RUN_EXECUTION_MACHINE.transition('READY', 'QUEUE'), 'QUEUED');
  assert.equal(RUN_EXECUTION_MACHINE.transition('QUEUED', 'ADMIT'), 'PROVISIONING');
  assert.equal(RUN_EXECUTION_MACHINE.transition('PROVISIONING', 'START_BROWSER'), 'RUNNING');
  assert.equal(RUN_EXECUTION_MACHINE.transition('RUNNING', 'FAIL_ASSERTION'), 'FAILED');
  assert.equal(RUN_EXECUTION_MACHINE.isTerminal('FAILED'), true);
  assert.equal(RUN_EXECUTION_MACHINE.isTerminal('RUNNING'), false);
  assert.throws(
    () => RUN_EXECUTION_MACHINE.transition('FAILED', 'PASS'),
    InvalidStateTransitionError,
  );
});

test('ONBOARDING_GENERATION_MACHINE, VERIFIED_FIX_MACHINE, and PROJECT_BUG_MACHINE reject invalid jumps', () => {
  assert.equal(ONBOARDING_GENERATION_MACHINE.transition('QUEUED', 'START_DISCOVERY'), 'DISCOVERING');
  assert.equal(ONBOARDING_GENERATION_MACHINE.transition('DISCOVERING', 'COMMIT'), 'READY');
  assert.throws(() => ONBOARDING_GENERATION_MACHINE.transition('READY', 'FAIL'), InvalidStateTransitionError);

  assert.equal(VERIFIED_FIX_MACHINE.transition('VERIFYING', 'PASS_VERIFY'), 'VERIFIED');
  assert.equal(VERIFIED_FIX_MACHINE.transition('VERIFIED', 'OPEN_DRAFT'), 'DRAFT_OPENED');
  assert.equal(PROJECT_BUG_MACHINE.transition('FIXING', 'ABORT_FIX'), 'OPEN');
  assert.equal(PROJECT_BUG_MACHINE.transition('FIXING', 'OPEN_DRAFT_PR'), 'DRAFT_PR');
});

test('RUN_MEDIA_STAGE_MACHINE, EVIDENCE_RESOURCE_MACHINE, and ODR_SESSION_LEASE_MACHINE transition deterministically', () => {
  assert.equal(RUN_MEDIA_STAGE_MACHINE.transition('waiting_for_session', 'TERMINAL_REACHED'), 'finalizing_recording');
  assert.equal(RUN_MEDIA_STAGE_MACHINE.transition('finalizing_recording', 'FETCH_VIDEO'), 'loading_video');
  assert.equal(RUN_MEDIA_STAGE_MACHINE.transition('loading_video', 'VIDEO_LOADED'), 'ready_video');

  assert.equal(EVIDENCE_RESOURCE_MACHINE.transition('awaiting_finalization', 'EMPTY'), 'not_captured');
  assert.equal(EVIDENCE_RESOURCE_MACHINE.transition('not_captured', 'RETRY'), 'loading');

  assert.equal(ODR_SESSION_LEASE_MACHINE.transition('READY', 'RELEASE'), 'RELEASING');
  assert.equal(ODR_SESSION_LEASE_MACHINE.transition('RELEASING', 'VERIFY_CLOSED'), 'VERIFIED_CLOSED');
});

test('buildLifecycleEnvelope produces machine-readable AX metadata', () => {
  const env = buildLifecycleEnvelope({
    state: 'QUEUED',
    phase: 'WAITING_CAPACITY',
    version: 2,
    reasonCode: 'WORKSPACE_CONCURRENCY_FULL',
    isTerminal: false,
    retryable: true,
    updatedAt: '2026-12-15T10:00:00.000Z',
    nextAction: {
      code: 'POLL_AFTER_MS',
      label: 'Waiting for available concurrent slot',
      poll_after_ms: 2000,
      cli_command: 'qa run get run_123 --wait',
    },
  });
  assert.equal(env.state, 'QUEUED');
  assert.equal(env.next_action?.poll_after_ms, 2000);
});
