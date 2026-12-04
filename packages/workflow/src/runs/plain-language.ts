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
import type { TestStep, VerifyEvidence } from '@qa-army-platform/contracts';
import { EngineError, type RunJob } from './engine.ts';

/** The generic test, relative to e2e/mobile. */
export const PLAIN_LANGUAGE_TEST = 'tests/workspace/plain-language.e2e.ts';

export type PlainStepType = 'act' | 'assert' | 'login' | 'screenshot';

export interface PlainStep {
  type: PlainStepType;
  title: string;
  /** One of the project's setup steps: if it fails, the run couldn't set up; the product wasn't tested. */
  setup?: boolean;
  /**
   * A Verify step with an entry in the test's settings.verify: whether it may read the DOM too, and whether it
   * scrolls to the claim's content before it is judged (explore). Without it the step is judged from the screenshot alone.
   */
  evidence?: { dom: boolean; explore?: boolean };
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
}

const RUNNABLE: ReadonlySet<string> = new Set<PlainStepType>(['act', 'assert', 'login', 'screenshot']);

/**
 * The test's enabled steps as plain-language steps; null when it has none. Throws for a step type the
 * generic test can't run. `verify` are the test's settings.verify entries, whose positions are 1-based
 * over the steps as stored, disabled ones counted, as the run page numbers them.
 */
function plainSteps(steps: readonly TestStep[] | undefined, verify: readonly VerifyEvidence[] = []): PlainStep[] {
  const out: PlainStep[] = [];
  for (const [index, step] of (steps ?? []).entries()) {
    if (step.disabled) continue;
    if (!RUNNABLE.has(step.type)) {
      throw new EngineError('STEP_UNSUPPORTED', `A "${step.type}" step can't run as plain language yet (act, assert, login and screenshot can)`, { stage: 'dispatch' });
    }
    const title = (step.title ?? '').trim();
    // A login step needs no words; every other step is its words.
    if (!title && step.type !== 'login') throw new EngineError('STEP_UNSUPPORTED', `A "${step.type}" step has no instruction`, { stage: 'dispatch' });
    const entry = step.type === 'assert' ? verify.find((v) => v.position === index + 1) : undefined;
    const evidence = entry ? { dom: entry.dom === true, ...(entry.explore === true ? { explore: true } : {}) } : undefined;
    out.push({ type: step.type as PlainStepType, title: title || 'Log in with the test user', ...(evidence ? { evidence } : {}) });
  }
  return out;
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
  return { key: job.testId ?? 'command', context, steps };
}
