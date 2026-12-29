// Plain-language runs: a test written as the contract's own steps ("Open a slot game", "The game
// is on screen"), or a one-line command, run by e2e's agent through one generic test in the e2e
// package (PLAIN_LANGUAGE_TEST). No test code, no element ids: the agent reads the screen's
// elements, falls back to a screenshot and taps by point when they aren't enough, and e2e's replay
// cache reruns a passing step with no model calls.
//
// The plan the worker hands that test (QAARMY_PLAN_FILE):
//   key      the API test's id, or "command": the generic test is named after it, so e2e's replay
//            cache keeps one recording per test, and every command shares one
//   context  what this app calls things, from the project's agentInstructions
//   steps    the project's setup steps (from its tests with settings.role "setup"), then the test's
// Each step is one of:
//   act         an instruction for the agent
//   assert      a claim the agent judges against the screen
//   login       the leased TEST user: the model fills the password as a secret (e2e masks it when the field is a
//               secure input), and the test types the one-time passcode, whose field is a plain input
//   screenshot  a screenshot named by its title
// An act whose title is "Relaunch the app" restarts the app: e2e's tools can't reach the app.
// An act whose title is "Swipe up the lobby" (or page, screen; optionally "3 times", at most 20) drags
// the screen exactly, with no model call: the agent's scroll can move a carousel instead of the page.
// An assert whose title starts "Watch:" is judged from a burst of frames, not one settled screenshot
// (e2e/mobile/lib/watch.ts), and its frames land on its row (e2e/watch.ts). One whose settings.verify
// entry has explore scrolls to its content first, then is judged (e2e/mobile/lib/explore.ts).
import { createHash } from 'node:crypto';
import type { TestStep, VerifyEvidence } from '@qa-army-platform/contracts';
import { EngineError, type RunJob, type WebPlanCapturePolicy, type WebPlanStepHandoff } from './engine.ts';

/** The generic test, relative to e2e/mobile. */
export const PLAIN_LANGUAGE_TEST = 'tests/workspace/plain-language.e2e.ts';

export type PlainStepType = 'act' | 'assert' | 'login' | 'screenshot' | 'signup' | 'verify_otp' | 'verify_link' | 'files';

export interface PlainStep {
  type: PlainStepType;
  title: string;
  /** One of the project's setup steps: if it fails, the run couldn't set up; the product wasn't tested. */
  setup?: boolean;
  /**
   * A Verify step with an entry in the test's settings.verify: whether it may read the DOM too, and whether it
   * scrolls to the claim's content before it is judged (explore). Without it the step is judged from the screenshot alone.
   * A step about where a link goes also gets the page's links with their real addresses (links): see verifyEvidence.
   */
  evidence?: { dom: boolean; explore?: boolean; links?: boolean };
}

/** A check about where a link goes: "the link target of …", "… is an email link (mailto)", "the button links to /pricing". */
const LINK_TARGET_CHECK = new RegExp(
  [
    String.raw`\b(?:mailto|href)\b|\btel:`,
    String.raw`\blink(?:s|['’]s)?\s+(?:target|destination|address|url)`,
    String.raw`\b(?:target|destination|address|url)s?\s+of\b.{0,80}\b(?:link|button)`,
    String.raw`\b(?:links?|buttons?|logo|icon)\b.{0,60}\b(?:points?|links?|leads?|goes|go)\s+to\b`,
  ].join('|'),
  'i',
);

/**
 * What a Verify step is judged from. No screenshot shows a link's address, so a check about one always reads the
 * page as well, whatever the test's settings.verify say: judged from the screenshot it could never be decided.
 */
export function verifyEvidence(title: string, entry: Pick<VerifyEvidence, 'dom' | 'explore'> | undefined): PlainStep['evidence'] {
  const links = LINK_TARGET_CHECK.test(title);
  if (!entry && !links) return undefined;
  return { dom: links || entry?.dom === true, ...(entry?.explore === true ? { explore: true } : {}), ...(links ? { links: true } : {}) };
}

/** The generic test writes this beside its report when a setup step failed. */
export const SETUP_FAILED_FILE = 'setup-failed.json';

/** The generic test writes each step's element tree here, with an index of them, under the run's output folder. */
export const SCREENS_DIR = 'screens';
export const SCREENS_INDEX = 'index.json';

export interface PlainLanguagePlan {
  key: string;
  context: string | null;
  steps: PlainStep[];
  projectId?: string;
  capturePolicy?: WebPlanCapturePolicy;
  stepHandoff?: WebPlanStepHandoff;
}

const RUNNABLE: ReadonlySet<string> = new Set<PlainStepType>([
  'act',
  'assert',
  'login',
  'screenshot',
  'signup',
  'verify_otp',
  'verify_link',
  'files',
]);

/**
 * The test's enabled steps as plain-language steps; null when it has none. Throws for a step type the
 * generic test can't run. `verify` are the test's settings.verify entries, whose positions are 1-based
 * over the steps as stored, disabled ones counted, as the run page numbers them.
 */
function plainSteps(steps: readonly TestStep[] | undefined, verify: readonly VerifyEvidence[] = []): PlainStep[] {
  const out: PlainStep[] = [];
  for (const [index, step] of (steps ?? []).entries()) {
    if (step.disabled) continue;
    const stepType = String(step.type).toLowerCase();
    if (!RUNNABLE.has(stepType)) {
      throw new EngineError('STEP_UNSUPPORTED', `A "${step.type}" step can't run as plain language yet (act, assert, login, screenshot, signup, verify_otp, verify_link and files can)`, { stage: 'dispatch' });
    }
    const title = (step.title ?? '').trim();
    // A login step needs no words; every other step is its words.
    if (!title && stepType !== 'login') throw new EngineError('STEP_UNSUPPORTED', `A "${step.type}" step has no instruction`, { stage: 'dispatch' });
    const entry = stepType === 'assert' ? verify.find((v) => v.position === index + 1) : undefined;
    const evidence = stepType === 'assert' ? verifyEvidence(title, entry) : undefined;
    out.push({ type: stepType as PlainStepType, title: title || 'Log in with the test user', ...(evidence ? { evidence } : {}) });
  }
  return out;
}

/** Each plan step's index in the Test's own steps, disabled ones counted; undefined for the Project's setup steps. */
export function testStepsOfPlan(plan: Pick<PlainLanguagePlan, 'steps'>, job: Pick<RunJob, 'steps'>): Array<number | undefined> {
  const enabled = (job.steps ?? []).flatMap((step, index) => (step.disabled ? [] : [index]));
  const setup = plan.steps.filter((step) => step.setup).length;
  return plan.steps.map((_, index) => (index < setup ? undefined : enabled[index - setup]));
}

export function computeSkippedPrefixHash(handoff: Pick<WebPlanStepHandoff, 'sourceTestId' | 'sourceTestVersion' | 'includedStepOrdinalEnd' | 'authContinuation'>): string {
  const skipOrdinals = [...(handoff.authContinuation?.skipPrefixStepOrdinals ?? [])].sort((a, b) => a - b);
  const payload = JSON.stringify({
    sourceTestId: handoff.sourceTestId,
    sourceTestVersion: handoff.sourceTestVersion,
    includedStepOrdinalEnd: handoff.includedStepOrdinalEnd,
    strategy: handoff.authContinuation?.strategy ?? null,
    requiredOrigin: handoff.authContinuation?.requiredOrigin ?? null,
    skipOrdinals,
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 12);
}

/** Whether the job is a plain-language run: no e2e binding, and at least one step to run. */
export function isPlainLanguage(job: RunJob): boolean {
  return !job.e2e && (job.steps ?? []).some((s) => !s.disabled);
}

/** The plan for the generic test: the project's setup steps, then the test's own. */
export function plainLanguagePlan(job: RunJob): PlainLanguagePlan {
  const steps = [...plainSteps(job.setup).map((s) => ({ ...s, setup: true })), ...plainSteps(job.steps, job.verify)];
  if (steps.length === 0) throw new EngineError('E2E_BINDING_MISSING', 'This test has no settings.e2e and no steps, so there is nothing to run', { stage: 'dispatch' });
  const context = job.agentContext?.trim() || null;
  const baseKey = job.testId ?? 'command';
  if (!job.stepHandoff) {
    return {
      key: baseKey,
      context,
      steps,
      ...(job.capturePolicy ? { capturePolicy: job.capturePolicy } : {}),
    };
  }
  const handoffMode =
    job.stepHandoff.handoffMode ??
    (job.stepHandoff.authContinuation
      ? 'AUTH_CONTINUATION'
      : job.stepHandoff.allowExistingStateReuse
        ? 'REUSED_EXISTING_STATE'
        : 'EXECUTED_SOURCE_PREFIX');
  const skippedPrefixHash = job.stepHandoff.skippedPrefixHash ?? computeSkippedPrefixHash(job.stepHandoff);
  const capturePolicy = job.capturePolicy ?? job.stepHandoff.capturePolicy ?? job.stepHandoff.authContinuation?.capturePolicy;
  const stepHandoff: WebPlanStepHandoff = {
    ...job.stepHandoff,
    handoffMode,
    skippedPrefixHash,
    ...(capturePolicy ? { capturePolicy } : {}),
  };
  const modeCode =
    handoffMode === 'AUTH_CONTINUATION'
      ? 'ac'
      : handoffMode === 'REUSED_EXISTING_STATE'
        ? 'rs'
        : handoffMode === 'EXECUTED_SOURCE_PREFIX'
          ? 'ep'
          : 'sh';
  const safeBase =
    baseKey
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .replace(/^[^A-Za-z0-9]+/, '')
      .slice(0, 48) || 'cmd';
  const safeHash = skippedPrefixHash.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || '0';
  return {
    key: `${safeBase}__${modeCode}__${safeHash}`,
    context,
    steps,
    ...(capturePolicy ? { capturePolicy } : {}),
    stepHandoff,
  };
}
