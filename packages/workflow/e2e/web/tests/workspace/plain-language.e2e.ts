// The Web counterpart of the reference's generic test (e2e/mobile/tests/workspace/plain-language.e2e.ts):
// it runs whatever plain-language steps the API's run carries on the Web target. The worker writes the
// plan (QAARMY_PLAN_FILE; lib/agent.ts) and runs this file on the run's target, as on e2e/mobile.
//
//   act         agent.act, as on e2e/mobile
//   assert      judged on the screenshot alone, or with the DOM too when the step asks for it
//               (evidence.dom, from the test's settings.verify), once the screen settles (settled() below).
//               The judge's frame is written beside the report (lib/judged.ts), so a check's picture is
//               the frame it was judged on
//   login       the agent too, with the leased Test Account (QAARMY_USER_*), as on e2e/mobile: the model
//               fills the password as a secret (secrets.get('qaarmy-user-password'), declared in
//               e2e.config.ts): it sees only the name, e2e types the value, masks it in screenshots when
//               the field is a password input, and redacts it from reports and traces
//               (https://e2e.com/docs/authentication). After it, the login's outcome is checked as on
//               e2e/mobile. The Web lane's signal for "signed in" is generic (the login screen is gone):
//               the reference's account button belongs to its own app. A one-time passcode is not on the
//               Web lane yet (the reference types it with a phone-only helper)
//   screenshot  a named screenshot
// Not on Web in this lane (each throws, so the run ends ERROR, never a pass): one-time passcodes,
// "Watch: …" bursts, explore, relaunch and lobby swipes, which the reference implements with phone-only helpers.
//
// Every other step is followed by a screenshot named "<n>-<words>", exactly as on e2e/mobile, so the
// reference engine (backend runs/e2e/device-engine.ts plainLanguageRows) puts it on that step's row.
// After the last step, when it is an act, its goal is checked as on e2e/mobile, so e2e's replay cache
// keeps the recording only once a check passes.
//
// A setup step that fails is noted in SETUP_FAILED_FILE beside the report, as on e2e/mobile: the worker
// then reports a setup failure, retried and Grey, never a product failure.
import { test } from '@e2e-dev/web';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secrets, type VisionMode } from 'e2e';
import { parseRelativeNavigationStep, type PlainStep, readPlan, SETUP_FAILED_FILE, visionFor } from '../../lib/agent.ts';

const plan = readPlan();

type Fixtures = Parameters<Parameters<typeof test>[2]>[0];

/** What the automatic check judges: the login's known outcome, or the last act's goal (e2e/mobile's outcome()). */
function outcome(step: PlainStep): string {
  if (step.type === 'login') return 'A user is logged in: no login or passcode screen is showing.';
  return `This goal is achieved and shows on screen: ${step.title}`;
}

/**
 * A claim holds once the screen settles: waitFor judges again each time the screen changes, for up to
 * 45 s, and a final assert turns its timeout into the verdict (e2e/mobile's settled(), unchanged).
 */
async function settled(agent: Fixtures['agent'], condition: string, vision: VisionMode): Promise<void> {
  try {
    await agent.waitFor(condition, { timeout: Number(process.env.QAARMY_SETTLE_MS ?? 45_000), vision });
  } catch (err) {
    if ((err as { code?: string }).code !== 'STEP_TIMEOUT') throw err;
    await agent.assert(condition, { vision });
  }
}

const WATCH = /^\s*watch\b[^:]*:/i;

/**
 * e2e 0.25.0 (@e2e-dev/web 0.17.0): when waitFor's last round starts a few ms before its deadline, the
 * screenshot gets no time and vision 'only' throws POLICY_DENIED ("pixel evidence is unavailable"), not
 * STEP_TIMEOUT (an upstream e2e issue is drafted). That one case gets what settled() gives a
 * timeout: one final assert, with a fresh capture. Nothing is reclassified: if pixels really are
 * unavailable, that assert is POLICY_DENIED too and the Step stays ERROR. Remove once e2e reports the
 * deadline as STEP_TIMEOUT.
 */
async function settledOnWeb(agent: Fixtures['agent'], condition: string, vision: VisionMode): Promise<void> {
  try {
    await settled(agent, condition, vision);
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (vision !== 'only' || e.code !== 'POLICY_DENIED' || !/pixel evidence is unavailable/.test(e.message ?? '')) throw err;
    console.error(`qaarmy: waitFor lost its screenshot at the deadline (${e.message?.slice(0, 120)}); asserting once more`);
    await agent.assert(condition, { vision });
  }
}

async function runStep(step: PlainStep, { app, agent }: Pick<Fixtures, 'app' | 'agent'>, label: string): Promise<void> {
  switch (step.type) {
    case 'act': {
      const relativePath = parseRelativeNavigationStep(step.title);
      if (relativePath) {
        await app.open(relativePath);
        return;
      }
      await agent.act(step.title);
      return;
    }
    case 'assert':
      if (WATCH.test(step.title) || step.evidence?.explore) throw new Error(`"${step.title.slice(0, 80)}" needs a phone-only helper (watch or explore), not on the Web lane`);
      await settledOnWeb(agent, step.title, visionFor(step));
      return;
    case 'screenshot':
      await app.screenshot(step.title || label);
      return;
    case 'login': {
      const email = process.env.QAARMY_USER_EMAIL;
      const password = process.env.QAARMY_USER_PASSWORD; // only for the guard below: the model gets the secret, not this value
      const otp = process.env.QAARMY_USER_OTP;
      if (!email || !password) throw new Error('A login step needs the leased user (QAARMY_USER_EMAIL and QAARMY_USER_PASSWORD)');
      if (otp) throw new Error('A login with a one-time passcode is not on the Web lane yet');
      // Spread 15-25 concurrent shared-account SRP sign-in handshakes across a short jitter window
      // so bursty Cognito USER_SRP_AUTH challenges do not all collide in the same millisecond.
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 3500)));
      // Every login sub-step starts "Log in", so the run page folds them into one row (device-engine.ts).
      // The password is a secret param: the model sees its name, e2e fills it into the password field.
      // Return as soon as the form is submitted so settledOnWeb() below waits up to 45s for post-submit redirect.
      await agent.act(
        'Log in: on the login screen (open it first if not already visible), enter the email {email} and enter the password {password} (continuing after email if it is a two-step form), then submit the sign-in form once. Do not wait in a loop if the button says "Signing in…": finish as soon as the sign-in form has been submitted or the login screen is gone.',
        { params: { email, password: secrets.get('qaarmy-user-password') } },
      );
      return;
    }
  }
}

if (plan) {
  test(`plain-language ${plan.key}`, { tags: ['workspace', 'plain-language', 'web'], timeout: Number(process.env.QAARMY_JOURNEY_TIMEOUT_MS ?? 900_000) }, async ({ app, agent }) => {
    await app.open();
    for (const [i, step] of plan.steps.entries()) {
      // The screenshot after the step is named after it: "3-open-pricing".
      const words = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || step.type;
      const label = `${i + 1}-${words}`;
      try {
        await runStep(step, { app, agent }, label);
        const last = i === plan.steps.length - 1;
        if (step.type === 'login' || (last && step.type === 'act')) await settledOnWeb(agent, outcome(step), true);
      } catch (err) {
        if (step.setup && process.env.E2E_OUTPUT) {
          writeFileSync(join(process.env.E2E_OUTPUT, SETUP_FAILED_FILE), JSON.stringify({ step: i + 1, title: step.title, message: (err as Error).message }));
        }
        throw err;
      }
      if (step.type !== 'screenshot') await app.screenshot(label);
    }
  });
}
