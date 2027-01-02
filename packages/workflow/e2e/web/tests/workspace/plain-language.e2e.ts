// The Web counterpart of the reference's generic test (e2e/mobile/tests/workspace/plain-language.e2e.ts):
// it runs whatever plain-language steps the API's run carries on the Web target. The worker writes the
// plan (QAARMY_PLAN_FILE; lib/agent.ts) and runs this file on the run's target, as on e2e/mobile.
//
//   act         agent.act, as on e2e/mobile
//   assert      judged on the screenshot alone, or with the DOM too when the step asks for it
//               (evidence.dom, from the test's settings.verify), once the screen settles (settled() below).
//               A check about where a link goes also gets the page's links and their addresses (evidence.links)
//               The judge's frame is written beside the report (lib/judged.ts), so a check's picture is
//               the frame it was judged on
//               A check the judge did not pass from its one screen gets a second look, at the screens the Run
//               passed through since the last check and the whole current page (lib/second-look.ts)
//   login       the agent too, with the leased Test Account (QAARMY_USER_*), as on e2e/mobile: the model
//               fills the password as a secret (secrets.get('qaarmy-user-password'), declared in
//               e2e.config.ts): it sees only the name, e2e types the value, masks it in screenshots when
//               the field is a password input, and redacts it from reports and traces
//               (https://e2e.com/docs/authentication), and only on a site the account may sign in to
//               (lib/sign-in-scope.ts). After it, the login's outcome is checked as on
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
import { chmodSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, secrets, type VisionMode } from 'e2e';
import { ConfigurationError } from '@e2e-dev/core/engine';
import { classifyStepComplexity, navigationTarget, parseRelativeNavigationStep, type PlainStep, readPlan, secondLookModel, SETUP_FAILED_FILE, visionFor } from '../../lib/agent.ts';
import { isFieldCheck, readFields } from '../../lib/field-values.ts';
import { readLinkParams } from '../../lib/link-targets.ts';
import { endWhereTheSiteLeads, usesOnlyAControl } from '../../lib/click-only.ts';
import { attachLiveFrameCapture, getActiveWebSurface } from '../../lib/live-frame-capture.ts';
import { createE2ePerfMemorySensor, NOOP_STEP_SENSOR } from '../../lib/perf-memory-sensor.ts';
import { writeSettledCheck } from '../../lib/judged.ts';
import { assertSignInEntered, mailedCodeSecret, stopAtRefusal } from '../../lib/sign-in-scope.ts';
import { fromMail, hasOwnInbox, openMailedLink, SIGN_UP_LIMITS, signUp } from '../../lib/sign-up.ts';
import { type DecidedOn, earlyLook, isAnswer, livePage, pageSays, pictureNow, ScreenTrail, secondLook } from '../../lib/second-look.ts';
import { WaitGate } from '../../lib/wait-gate.ts';
import {
  continuationTokenFor,
  intentIdFor,
  resolveHandoffText,
  resolveHandoffUrlTemplate,
  upsertLedgerSnapshot,
  validateHandoffOutputValues,
  verifySessionIdentityMatches,
  type SessionIdentitySnapshot,
  type VerifiedHandoffContext,
} from '../../lib/handoff-fixture.ts';

const plan = readPlan();

type Fixtures = Parameters<Parameters<typeof test>[2]>[0];

/** What the automatic check judges: the login's known outcome, or the last act's goal (e2e/mobile's outcome()). */
function outcome(step: PlainStep): string {
  if (step.type === 'login') return 'A user is logged in: no login or passcode screen is showing.';
  return `This goal is achieved and shows on screen: ${step.title}`;
}

/**
 * A claim holds once the screen settles: waitFor judges again each time the screen changes, for up to
 * 45 s, and a final assert turns its timeout into the verdict (e2e/mobile's settled()). On a slow page the
 * deadline can land inside a screen read, which e2e reports as ACTION_FAILED "operation timed out" instead
 * of STEP_TIMEOUT. That is the same ending, so it gets the same final assert.
 */
function isWaitTimeout(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === 'STEP_TIMEOUT' || (e?.code === 'ACTION_FAILED' && /^\s*operation timed out\.?\s*$/i.test(e.message ?? ''));
}

/** What the runner reads from the live page for the judge: where its links go, and what its form fields hold. */
async function pageFacts(check: string, links: boolean) {
  const [targets, fields] = await Promise.all([links ? readLinkParams(check) : undefined, readFields(check)]);
  const params = { ...targets, ...fields?.params };
  return { params: Object.keys(params).length > 0 ? params : undefined, key: JSON.stringify([targets ?? null, fields?.key ?? null]) };
}

/** A look down the page while a wait is on, which can pass the check through the gate of that wait. */
type EarlyLook = (wait: { gate: WaitGate; until: number; signal: AbortSignal }) => Promise<DecidedOn | null>;

async function settled(agent: Fixtures['agent'], condition: string, vision: VisionMode, links = false, early?: EarlyLook): Promise<DecidedOn> {
  const until = Date.now() + Number(process.env.QAARMY_SETTLE_MS ?? 45_000);
  const over = new AbortController();
  const gate = early && WaitGate.open(pictureNow);
  const wait = async (): Promise<void> => {
    if (isFieldCheck(condition)) return await waitOnFields(agent, condition, vision, links, until, gate);
    const { params, key } = await pageFacts(condition, links);
    await agent.waitFor(condition, { timeout: Math.max(1_000, until - Date.now()), vision, ...(params ? { params } : {}) });
    // The page may have changed its links since: a pass on where they went before does not count.
    if (!params || (await pageFacts(condition, links)).key === key) return;
    await (until - Date.now() > 1_000 ? wait() : finalAssert(agent, condition, vision, links));
  };
  const look = gate ? early({ gate, until, signal: over.signal }).catch(() => null) : null;
  // Its answer when it passed the check; otherwise it is ended, with the page back where it was.
  const answer = async () => {
    gate?.close();
    const passed = gate ? (await gate.passed()) !== null : false;
    if (!passed) over.abort();
    const on = await look;
    return passed ? (on ?? {}) : null;
  };
  try {
    await wait().catch(async (err) => {
      // No picture can be taken at the moment a page gives way to the next. That is no reason to stop waiting for it.
      if (!isPixelUnavailablePolicyDenied(err) || until - Date.now() < 15_000) throw err;
      await wait();
    });
  } catch (err) {
    const on = await answer();
    if (on) return on;
    if (!isWaitTimeout(err)) throw err;
    await finalAssert(agent, condition, vision, links);
  }
  return (await answer()) ?? {};
}

/** How often a wait on fields looks at the page, how soon it asks its judge again about a new screen, how many times it asks, and how long one answer may take. */
const FIELD_WAIT = { lookMs: 300, screenMs: 3_000, asks: 12, judgeMs: 30_000 };

/**
 * waitFor for a check about form fields. waitFor reads its parameters once, so its judge would go on hearing what the
 * fields held when the wait began. Here each judgment gets the fields as they are, and is asked for again as soon as a
 * field that the check is about changes, or, as in waitFor, when the screen has changed. A pass counts only while the
 * fields still hold what the judge was told.
 */
async function waitOnFields(agent: Fixtures['agent'], condition: string, vision: VisionMode, links: boolean, until: number, gate: WaitGate | undefined): Promise<void> {
  const screenNow = async () => {
    const page = livePage();
    const [says, picture] = await Promise.all([page ? pageSays(page) : null, pictureNow()]);
    return { text: JSON.stringify(says), picture };
  };
  type Screen = Awaited<ReturnType<typeof screenNow>>;
  // A picture that could not be taken says nothing.
  const sameScreen = (a: Screen, b: Screen) => a.text === b.text && (!a.picture || !b.picture || Buffer.compare(a.picture, b.picture) === 0);
  for (let asked = 1; ; asked++) {
    const [facts, screen] = await Promise.all([pageFacts(condition, links), screenNow()]);
    const askedAt = Date.now();
    let said: unknown = null;
    try {
      // An answer that is not there when the wait ends is a wait that ran out.
      const timeout = Math.max(1_000, Math.min(FIELD_WAIT.judgeMs, until - askedAt));
      await agent.assert(condition, { vision, timeout, ...(facts.params ? { params: facts.params } : {}) });
    } catch (err) {
      if (!isAnswer(err) && !isWaitTimeout(err)) throw err;
      said = err;
    }
    for (;;) {
      const sameFacts = (await pageFacts(condition, links)).key === facts.key;
      if (said === null && sameFacts) return;
      const over = Date.now() >= until;
      // The judge has just said so of the page as it is.
      if (over && sameFacts && (said as { code?: string } | null)?.code === 'ASSERTION_FAILED' && sameScreen(await screenNow(), screen)) throw said;
      if (over) return await finalAssert(agent, condition, vision, links);
      if (asked < FIELD_WAIT.asks) {
        if (!sameFacts) gate?.changed();
        if (!sameFacts || isWaitTimeout(said)) break;
        if (Date.now() - askedAt >= FIELD_WAIT.screenMs && !sameScreen(await screenNow(), screen)) break;
      }
      await new Promise((resolve) => setTimeout(resolve, FIELD_WAIT.lookMs));
    }
  }
}

/** The verdict on a settled screen. If the low-cost judge cannot decide, the primary model judges it once. */
async function finalAssert(agent: Fixtures['agent'], condition: string, vision: VisionMode, links = false): Promise<void> {
  // Read again: the page may have changed its links or fields since the wait began.
  const { params } = await pageFacts(condition, links);
  const options = { vision, ...(params ? { params } : {}) };
  try {
    await agent.assert(condition, options);
  } catch (err) {
    if ((err as { code?: string }).code !== 'ASSERTION_INCONCLUSIVE') throw err;
    await agent.assert(condition, { ...options, agent: 'arbiter' });
  }
}

const WATCH = /^\s*watch\b[^:]*:/i;

/**
 * e2e 0.25.0+ (@e2e-dev/web): when waitFor's last round starts near its deadline or a heavy WebGL/animated
 * page misses the hardcoded 10s screenshot timeout, vision 'only' throws POLICY_DENIED ("pixel evidence is
 * unavailable"). Keep strict vision 'only' semantics (never silently downgrade to tree-only), but wait for
 * load/fonts and retry agent.assert up to 2 times with backoff before failing as POLICY_DENIED.
 */
async function waitForPageReadyForPixels(): Promise<void> {
  const page = getActiveWebSurface()?.page() as
    | {
        waitForLoadState?: (state: 'load', opts?: { timeout?: number }) => Promise<void>;
        evaluate?: <T>(fn: () => T | Promise<T>) => Promise<T>;
      }
    | undefined;
  if (!page) return;
  if (typeof page.waitForLoadState === 'function') {
    await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
  }
  if (typeof page.evaluate === 'function') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        page
          .evaluate(() => (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready)
          .catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 3_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function isPixelUnavailablePolicyDenied(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === 'POLICY_DENIED' && /pixel evidence is unavailable/.test(e?.message ?? '');
}

/** The screens since the last check. Sign-in and sign-up steps leave none: their screens carry credentials. */
const trail = new ScreenTrail();
const NO_TRAIL = new Set<PlainStep['type']>(['login', 'signup', 'verify_otp', 'verify_link']);

/** What one step may take before the worker gives up on it, and the time kept back to report the answer. */
const STEP_LIMIT_MS = Number(process.env.QAARMY_STEP_TIMEOUT_MS ?? 90_000);
const REPORT_MS = 5_000;
const LOOK_MS = { least: 10_000, most: 30_000 };

/**
 * One check, settled. What the judge passes from the screen is passed. What it did not pass gets a second look
 * before it counts: most such answers are about something the judge was never shown. One "fails" stands as it
 * is: the judge was given the page's own text or link addresses too, and a screenshot can't answer those.
 */
async function checkOnWeb(agent: Fixtures['agent'], check: string, vision: VisionMode, startedAt: number, links = false): Promise<DecidedOn> {
  const from = new Date().toISOString();
  const outDir = process.env.E2E_OUTPUT ?? '.e2e';
  const note = (verdict: 'holds' | 'fails' | 'inconclusive', reason: string | null, on: DecidedOn) =>
    writeSettledCheck(outDir, { from, to: new Date().toISOString(), check, verdict, reason, decidedOn: on.decidedOn ?? null });
  try {
    const on = await judgeOnWeb(agent, check, vision, startedAt, links, outDir);
    note('holds', null, on);
    return on;
  } catch (err) {
    if (isAnswer(err)) note((err as { code?: string }).code === 'ASSERTION_FAILED' ? 'fails' : 'inconclusive', (err as Error).message, err as DecidedOn);
    throw err;
  } finally {
    trail.checked();
  }
}

async function judgeOnWeb(agent: Fixtures['agent'], check: string, vision: VisionMode, startedAt: number, links: boolean, outDir: string): Promise<DecidedOn> {
  const checkedAt = Date.now();
  // Where a "fails" from the first judge stands, below, no early look may pass the check either.
  const early: EarlyLook | undefined = links || vision !== 'only' ? undefined : async (wait) => await earlyLook({ ...secondLookModel(process.env, plan), check, outDir, checkedAt, fields: () => readFields(check), ...wait });
  try {
    return await settledOnWeb(agent, check, vision, links, early);
  } catch (answer) {
    const failed = (answer as { code?: string }).code === 'ASSERTION_FAILED';
    const budgetMs = Math.min(LOOK_MS.most, startedAt + STEP_LIMIT_MS - REPORT_MS - Date.now());
    if (!isAnswer(answer) || (failed && (links || vision !== 'only')) || budgetMs < LOOK_MS.least) throw answer;
    return await secondLook({ ...secondLookModel(process.env, plan), check, answer, ...(links ? { links: await readLinkParams(check) } : {}), fields: (await readFields(check))?.params, trail, outDir, waitedMs: Date.now() - checkedAt, budgetMs });
  }
}

async function settledOnWeb(agent: Fixtures['agent'], condition: string, vision: VisionMode, links: boolean, early: EarlyLook | undefined): Promise<DecidedOn> {
  try {
    return await settled(agent, condition, vision, links, early);
  } catch (err) {
    if (vision !== 'only' || !isPixelUnavailablePolicyDenied(err)) throw err;
    const rawBaseDelay = Number(process.env.QAARMY_PIXEL_RETRY_DELAY_MS ?? 2_500);
    const baseDelay = Number.isFinite(rawBaseDelay) && rawBaseDelay >= 0 ? rawBaseDelay : 2_500;
    const delays = [baseDelay, baseDelay * 2];
    let lastErr: unknown = err;
    for (let attempt = 0; attempt < delays.length; attempt++) {
      const delayMs = delays[attempt]!;
      const msg = (lastErr as { message?: string }).message?.slice(0, 120) ?? '';
      console.error(
        `qaarmy: pixel evidence unavailable (${msg}); waiting for load/fonts + ${delayMs}ms before retry ${attempt + 1}/${delays.length}`,
      );
      await waitForPageReadyForPixels();
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      try {
        await finalAssert(agent, condition, vision, links);
        return {};
      } catch (retryErr) {
        if (!isPixelUnavailablePolicyDenied(retryErr)) throw retryErr;
        lastErr = retryErr;
      }
    }
    throw lastErr;
  }
}

async function resolveCurrentPageUrl(browser: unknown): Promise<string | undefined> {
  try {
    const surfacePage = getActiveWebSurface()?.page();
    if (surfacePage && typeof (surfacePage as { url?: unknown }).url === 'function') {
      const value = (surfacePage as { url: () => string }).url();
      if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value;
    }
  } catch {
    // Fall back to browser.url().
  }
  const observed = await safeObservedUrl(browser);
  return observed && /^https?:\/\//i.test(observed) ? observed : undefined;
}

function normalizeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.origin}${parsed.pathname || '/'}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

async function runStep(step: PlainStep, fixtures: Pick<Fixtures, 'app' | 'agent' | 'browser'>, label: string, startedAt = Date.now(), timeoutMs?: number): Promise<DecidedOn> {
  if (step.type === 'assert' && !step.selector) {
    if (WATCH.test(step.title) || step.evidence?.explore) throw new Error(`"${step.title.slice(0, 80)}" needs a phone-only helper (watch or explore), not on the Web lane`);
    return await checkOnWeb(fixtures.agent, step.title, visionFor(step), startedAt, step.evidence?.links);
  }
  if (NO_TRAIL.has(step.type)) trail.clear();
  else if (step.type === 'act') await trail.start(step.title);
  try {
    await doStep(step, fixtures, label, timeoutMs);
  } finally {
    await trail.stop();
    assertSignInEntered();
  }
  return {};
}

async function doStep(step: PlainStep, { app, agent, browser }: Pick<Fixtures, 'app' | 'agent' | 'browser'>, label: string, timeoutMs?: number): Promise<void> {
  switch (step.type) {
    case 'act': {
      const currentUrl = await resolveCurrentPageUrl(browser);
      let baseOrigin: string | undefined;
      const envTarget = process.env.QAARMY_TARGET_URL?.trim();
      if (envTarget) {
        try {
          const parsed = new URL(envTarget);
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') baseOrigin = parsed.origin;
        } catch {
          // Ignore invalid env target URL.
        }
      }
      if (!baseOrigin && currentUrl) {
        try {
          baseOrigin = new URL(currentUrl).origin;
        } catch {
          // Ignore invalid current URL.
        }
      }
      const destination = navigationTarget(step.title, baseOrigin);
      if (destination) {
        if (currentUrl && baseOrigin) {
          const normalizedCurrent = normalizeHttpUrl(currentUrl);
          const normalizedDest = normalizeHttpUrl(new URL(destination, baseOrigin).href);
          if (normalizedCurrent && normalizedDest && normalizedCurrent === normalizedDest) {
            return;
          }
        }
        await app.open(destination);
        return;
      }
      if (step.selector) {
        await browser.locator(step.selector).tap();
        return;
      }
      const clickOnly = usesOnlyAControl(step.title) ? endWhereTheSiteLeads(() => resolveCurrentPageUrl(browser)) : undefined;
      try {
        await agent.act(step.title, {
          ...(classifyStepComplexity(step) === 'simple' ? { agent: 'fast' } : {}),
          ...(timeoutMs ? { timeout: timeoutMs } : {}),
          ...clickOnly?.options,
        });
      } catch (error) {
        const broken = clickOnly?.broken();
        throw broken ? new Error(broken) : error;
      }
      return;
    }
    case 'assert':
      // Without a selector it is judged: checkOnWeb().
      await expect(browser.locator(step.selector!)).toBeVisible();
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
        { params: { email, password: secrets.get('qaarmy-user-password') }, ...stopAtRefusal },
      );
      return;
    }
    case 'signup': {
      if (step.selector) {
        await browser.locator(step.selector).tap();
        return;
      }
      const email = process.env.QAARMY_USER_EMAIL;
      const password = process.env.QAARMY_USER_PASSWORD;
      if (email && password && hasOwnInbox()) {
        await signUp((hooks) => agent.act(`${step.title} using email {email} and password {password}.${SIGN_UP_LIMITS}`, {
          params: { email, password: secrets.get('qaarmy-user-password') },
          ...hooks,
        }));
      } else if (email && password) {
        await agent.act(`${step.title} using email {email} and password {password}.`, {
          params: { email, password: secrets.get('qaarmy-user-password') },
          ...stopAtRefusal,
        });
      } else {
        await agent.act(step.title);
      }
      return;
    }
    case 'verify_otp': {
      if (step.selector && !hasOwnInbox()) {
        await browser.locator(step.selector).tap();
        return;
      }
      if (hasOwnInbox()) {
        process.env.QAARMY_USER_OTP = await fromMail('code');
        await mailedCodeSecret();
      }
      const otp = process.env.QAARMY_USER_OTP;
      if (otp) {
        await agent.act(`${step.title} using passcode {otp}.`, {
          // e2e keeps no value under 6 characters as a secret. A shorter code is good for this one throwaway user.
          params: { otp: hasOwnInbox() && otp.length < 6 ? otp : secrets.get('qaarmy-user-otp') },
          ...stopAtRefusal,
        });
      } else {
        await agent.act(step.title);
      }
      return;
    }
    case 'verify_link': {
      if (step.selector && !hasOwnInbox()) {
        await browser.locator(step.selector).tap();
        return;
      }
      if (hasOwnInbox()) await openMailedLink(await fromMail('link'));
      else await agent.act(step.title);
      return;
    }
    case 'files': {
      if (step.selector) {
        await browser.locator(step.selector).setInputFiles(buildSandboxedUploadPayload(step.title));
        return;
      }
      const sample = resolveUploadSampleName(step.title);
      await agent.act(
        `Upload a file to complete this step: "${step.title}". Use the upload tool on the matching file input or upload button (use ${sample} when no project file is named).`,
        { ...(timeoutMs ? { timeout: timeoutMs } : {}) },
      );
      return;
    }
  }
}

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAOklEQVR42mO45+NAEnLruUMSYhi1YNSCUQtGLRi1YEhYELAlhST04YQNSWjUglELRi0YtWDUgiFhAQCR4HRb8WkrnwAAAABJRU5ErkJggg==';
const SAMPLE_JPEG_BYTES = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
  0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
  0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0xff, 0xc4, 0x00, 0x14,
  0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0x00, 0xff, 0xd9,
]);
const SAMPLE_PDF_TEXT =
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n';

function resolveUploadSampleName(instruction: string): string {
  const lower = instruction.toLowerCase();
  if (/\bempty\b/.test(lower)) return 'sample:empty.txt';
  if (/\.csv\b|\bcsv\b|\bspreadsheet\b/.test(lower)) return 'sample:table.csv';
  if (/\.pdf\b|\bpdf\b|\bdocument\b|\breceipt\b|\binvoice\b/.test(lower)) return 'sample:document.pdf';
  if (/\.jpe?g\b|\bjpe?g\b/.test(lower)) return 'sample:photo.jpg';
  if (/\.png\b|\bpng\b|\bimage\b|\bphoto\b|\bpicture\b|\bavatar\b|\blogo\b/.test(lower)) return 'sample:photo.png';
  return 'sample:notes.txt';
}

function buildSandboxedUploadPayload(instruction: string): { name: string; mimeType: string; buffer: Buffer } {
  const lower = instruction.toLowerCase();
  if (/\.csv\b|\bcsv\b|\bspreadsheet\b/.test(lower)) {
    return { name: 'sample.csv', mimeType: 'text/csv', buffer: Buffer.from('name,value\nsample,1\n', 'utf8') };
  }
  if (/\.json\b|\bjson\b/.test(lower)) {
    return { name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from('{"sample":true}\n', 'utf8') };
  }
  if (/\.pdf\b|\bpdf\b|\bdocument\b|\breceipt\b|\binvoice\b/.test(lower)) {
    return { name: 'sample.pdf', mimeType: 'application/pdf', buffer: Buffer.from(SAMPLE_PDF_TEXT, 'utf8') };
  }
  if (/\.jpe?g\b|\bjpe?g\b/.test(lower)) {
    return { name: 'sample.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(SAMPLE_JPEG_BYTES) };
  }
  if (/\.png\b|\bpng\b|\bimage\b|\bphoto\b|\bpicture\b|\bavatar\b|\blogo\b/.test(lower)) {
    return { name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64') };
  }
  return { name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('QA.army sample upload fixture\n', 'utf8') };
}

function maybePlaywrightContext(browser: unknown): Parameters<typeof createE2ePerfMemorySensor>[0] {
  const fn = (browser as { context?: unknown } | null | undefined)?.context;
  return typeof fn === 'function' ? (fn.call(browser) as Parameters<typeof createE2ePerfMemorySensor>[0]) : undefined;
}

async function safeObservedUrl(browser: unknown): Promise<string | undefined> {
  const fn = (browser as { url?: unknown } | null | undefined)?.url;
  if (typeof fn !== 'function') return undefined;
  try {
    const value = await fn.call(browser);
    return value === undefined || value === null ? undefined : String(value);
  } catch {
    return undefined;
  }
}

async function attachRunCapture(
  browser: Fixtures['browser'],
  projectId?: string,
  options?: { readonly sensorOnly?: boolean; readonly existingSensor?: Awaited<ReturnType<typeof createE2ePerfMemorySensor>> },
) {
  const activeSurface = getActiveWebSurface();
  const playwrightContext = maybePlaywrightContext(browser) ?? (() => {
    try {
      return activeSurface?.context();
    } catch {
      return undefined;
    }
  })();
  const resolvePlaywrightPage = () => {
    try {
      const surfacePage = activeSurface?.page();
      if (surfacePage) return surfacePage;
    } catch {
      // Fall through to browser/context fallback.
    }
    if (typeof (browser as { on?: unknown } | null | undefined)?.on === 'function') {
      return browser as unknown as Parameters<typeof attachLiveFrameCapture>[1];
    }
    if (typeof (browser as { screenshot?: unknown } | null | undefined)?.screenshot === 'function') {
      return browser as unknown as Parameters<typeof attachLiveFrameCapture>[1];
    }
    return playwrightContext?.pages?.().find((p) => !p.isClosed?.());
  };
  const sensor = options?.existingSensor ?? await createE2ePerfMemorySensor(playwrightContext, resolvePlaywrightPage(), projectId);
  const liveFrames = options?.sensorOnly
    ? { stop: async () => {} }
    : await attachLiveFrameCapture(
        playwrightContext,
        () => resolvePlaywrightPage() as never,
        { outputDir: process.env.E2E_OUTPUT },
      );
  return { liveFrames, sensor, resolvePlaywrightPage };
}

async function executePlanSteps(
  steps: PlainStep[],
  { app, agent, browser }: Pick<Fixtures, 'app' | 'agent' | 'browser'>,
  planInfo: { projectId?: string; continueOnAssertionFailure?: boolean },
  preattached?: Awaited<ReturnType<typeof attachRunCapture>>,
): Promise<void> {
  const { liveFrames, sensor, resolvePlaywrightPage } = preattached ?? await attachRunCapture(browser, planInfo.projectId);
  const continueOnAssert = planInfo.continueOnAssertionFailure === true;
  const softFailures: string[] = [];
  // Kept only while every soft failure is a check that ended without a verdict: one real failure outweighs them.
  let undecided: unknown;
  try {
    for (const [i, step] of steps.entries()) {
      // The screenshot after the step is named after it: "3-open-pricing".
      const words = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || step.type;
      const label = `${i + 1}-${words}`;
      const isDirectBrowserStep =
        step.type === 'screenshot'
        || Boolean(step.selector && (step.type === 'act' || step.type === 'assert'))
        || (step.type === 'act' && Boolean(navigationTarget(step.title, process.env.QAARMY_TARGET_URL?.trim() || undefined)));
      const isLlmOrchestrated = !isDirectBrowserStep;
      const begin = await sensor.beginStep();
      let actionWindow: unknown;
      let stepStatus: 'passed' | 'failed' | 'error' = 'passed';
      let stepObserved = 'Completed';
      const startedAt = Date.now();
      try {
        await runStep(step, { app, agent, browser }, label, startedAt);
        if (isDirectBrowserStep) {
          actionWindow = await sensor.endActionWindow?.();
        }
        const last =
          process.env.QAARMY_STEP_SLICE === '1'
            ? process.env.QAARMY_STEP_IS_LAST === '1'
            : i === steps.length - 1;
        if (step.type === 'login' || (last && step.type === 'act' && !step.selector)) {
          await checkOnWeb(agent, outcome(step), true, startedAt);
        }
      } catch (err) {
        const message = (err as Error).message;
        if (step.setup && process.env.E2E_OUTPUT && !(err instanceof ConfigurationError)) {
          writeFileSync(join(process.env.E2E_OUTPUT, SETUP_FAILED_FILE), JSON.stringify({ step: i + 1, title: step.title, message }));
        }
        const isAssertion = step.type === 'assert' && !step.setup;
        stepStatus = isAssertion ? 'failed' : 'error';
        stepObserved = message;
        await sensor.endStep(begin, {
          stepSequence: i + 1,
          stepLabel: step.title,
          status: stepStatus,
          observed: stepObserved,
          observedUrl: sensor === NOOP_STEP_SENSOR ? undefined : await safeObservedUrl(resolvePlaywrightPage()),
          screenshotEvidenceId: label,
          ...(actionWindow ? { actionWindow } : {}),
          isLlmOrchestrated,
        });
        if (isAssertion && continueOnAssert) {
          const evaluated = (err as { code?: string }).code === 'ASSERTION_FAILED';
          undecided = !evaluated && (softFailures.length === 0 || undecided) ? (undecided ?? err) : undefined;
          softFailures.push(`Step ${i + 1} (${step.title}): ${message}`);
          await app.screenshot(label);
          continue;
        }
        throw err;
      }
      await sensor.endStep(begin, {
        stepSequence: i + 1,
        stepLabel: step.title,
        status: stepStatus,
        observed: stepObserved,
        observedUrl: sensor === NOOP_STEP_SENSOR ? undefined : await safeObservedUrl(resolvePlaywrightPage()),
        screenshotEvidenceId: label,
        ...(actionWindow ? { actionWindow } : {}),
        isLlmOrchestrated,
      });
      if (step.type !== 'screenshot') await app.screenshot(label);
    }
    if (undecided) throw undecided;
    if (softFailures.length > 0) {
      throw new Error(`Soft assertion failures (${softFailures.length}): ${softFailures.join('; ')}`);
    }
  } finally {
    await liveFrames.stop().catch(() => {});
    sensor.flushToOutputDir();
  }
}

if (plan && plan.stepHandoff) {
  const sh = plan.stepHandoff;
  const handoffTest = test.extend<{ handoff: VerifiedHandoffContext }>({
    handoff: async ({ app, agent, browser, request }, use) => {
      const creationIntentId = intentIdFor(sh.runId, sh.attemptNo, sh.mappingId);
      const activeSurface = getActiveWebSurface();
      const resolvePage = () => {
        try {
          return activeSurface?.page();
        } catch {
          return undefined;
        }
      };
      const resolveContext = () => {
        const fromBrowser = maybePlaywrightContext(browser) as { clearCookies?: () => Promise<void> } | undefined;
        if (fromBrowser) return fromBrowser;
        try {
          return activeSurface?.context();
        } catch {
          return undefined;
        }
      };

      // Mode C: Session-identity-verified auth continuation (never treats "URL != /login" alone as signed-in).
      let resolvedAuthContinuation: VerifiedHandoffContext['authContinuation'] | undefined;
      if (sh.authContinuation) {
        const ac = sh.authContinuation;
        await app.open();
        const page = resolvePage() as {
          url?: () => string;
          evaluate?: <T, Arg>(fn: (arg: Arg) => Promise<T> | T, arg: Arg) => Promise<T>;
        } | undefined;
        const currentUrl = (typeof page?.url === 'function' ? page.url() : undefined)
          ?? (await safeObservedUrl(browser))
          ?? process.env.QAARMY_TARGET_URL
          ?? '';

        let apiSnapshot: { authenticated?: boolean; signedIn?: boolean; origin?: string | null; accountId?: string | null; userId?: string | null; role?: string | null; userHint?: string | null } | null = null;
        if (ac.sessionVerifyUrl && typeof page?.evaluate === 'function') {
          apiSnapshot = await page.evaluate(async (verifyPath: string) => {
            try {
              const res = await fetch(verifyPath, { credentials: 'include' });
              if (!res.ok) return { authenticated: false };
              const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
              if (!data) return { authenticated: false };
              return {
                authenticated: data.authenticated === true || data.signedIn === true,
                origin: typeof data.origin === 'string' ? data.origin : window.location.origin,
                accountId: typeof data.accountId === 'string' ? data.accountId : (typeof data.userId === 'string' ? data.userId : null),
                role: typeof data.role === 'string' ? data.role : null,
                userHint: typeof data.userHint === 'string' ? data.userHint : null,
              };
            } catch {
              return { authenticated: false };
            }
          }, ac.sessionVerifyUrl).catch(() => ({ authenticated: false }));
        }

        let hasExpectedSelector = false;
        if (ac.expectedAuthenticatedSelector) {
          hasExpectedSelector = await browser.locator(ac.expectedAuthenticatedSelector).isVisible().catch(() => false);
        }

        const snapshot: SessionIdentitySnapshot = {
          currentUrl,
          authenticated: Boolean(apiSnapshot?.authenticated || apiSnapshot?.signedIn || (!ac.sessionVerifyUrl && hasExpectedSelector)),
          origin: apiSnapshot?.origin ?? null,
          accountId: apiSnapshot?.accountId ?? null,
          role: apiSnapshot?.role ?? null,
          userHint: apiSnapshot?.userHint ?? null,
          hasExpectedSelector,
        };
        const identityMatch = verifySessionIdentityMatches({
          requiredOrigin: ac.requiredOrigin,
          requiredAccountId: ac.requiredAccountId,
          requiredAccountRole: ac.requiredAccountRole,
          requiredUserHint: ac.requiredUserHint,
          requiresIdentityCheck: Boolean(ac.sessionVerifyUrl || ac.expectedAuthenticatedSelector),
          snapshot,
        });

        if (ac.strategy === 'REUSE_SESSION_IF_SIGNED_IN' && identityMatch.matches) {
          resolvedAuthContinuation = {
            strategy: ac.strategy,
            status: 'REUSED_EXISTING_AUTH_STATE',
            verifiedOrigin: ac.requiredOrigin,
            verifiedAccountId: ac.requiredAccountId ?? null,
            verifiedAccountRole: ac.requiredAccountRole ?? null,
            skippedPrefixStepOrdinals: ac.skipPrefixStepOrdinals,
            resetBeforeAuthPrefix: false,
          };
        } else {
          // Signed out or identity mismatch: reset cookies/storage cleanly before executing auth prefix once.
          const needsReset = Boolean(snapshot.authenticated) || (snapshot.origin !== null && snapshot.origin !== ac.requiredOrigin);
          if (needsReset) {
            const ctx = resolveContext() as { clearCookies?: () => Promise<void> } | undefined;
            if (typeof ctx?.clearCookies === 'function') {
              await ctx.clearCookies();
            }
            if (typeof page?.evaluate === 'function') {
              await page.evaluate(() => {
                try {
                  localStorage.clear();
                  sessionStorage.clear();
                } catch {
                  // Ignore storage access errors on opaque origins.
                }
              }).catch(() => {});
            }
            await app.open();
          }

          if (ac.authPrefixSteps && ac.authPrefixSteps.length > 0) {
            await test.step(`Used ${sh.sourceTestName} auth prefix`, async () => {
              for (const [idx, step] of ac.authPrefixSteps!.entries()) {
                const words = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || step.type;
                await runStep(step, { app, agent, browser }, `auth-prefix-${idx + 1}-${words}`);
              }
            });
          }

          resolvedAuthContinuation = {
            strategy: ac.strategy,
            status: 'EXECUTED_AUTH_PREFIX',
            verifiedOrigin: ac.requiredOrigin,
            verifiedAccountId: ac.requiredAccountId ?? null,
            verifiedAccountRole: ac.requiredAccountRole ?? null,
            skippedPrefixStepOrdinals: ac.skipPrefixStepOrdinals,
            resetBeforeAuthPrefix: needsReset,
          };
        }

        // Pure auth-continuation handoff without entity creation/probe: preserve cookies/storage in same context.
        if (!sh.existingStateProbe && sh.sourceSteps.length === 0) {
          const authOutputs = validateHandoffOutputValues({
            authState: resolvedAuthContinuation.status,
            verifiedOrigin: resolvedAuthContinuation.verifiedOrigin,
            ...(resolvedAuthContinuation.verifiedAccountId ? { accountId: resolvedAuthContinuation.verifiedAccountId } : {}),
            ...(resolvedAuthContinuation.verifiedAccountRole ? { accountRole: resolvedAuthContinuation.verifiedAccountRole } : {}),
          });
          const continuationToken = continuationTokenFor(creationIntentId, resolvedAuthContinuation.verifiedOrigin);
          const ledgerMode = resolvedAuthContinuation.status === 'REUSED_EXISTING_AUTH_STATE'
            ? 'REUSED_EXISTING_STATE'
            : 'EXECUTED_SOURCE_PREFIX';
          upsertLedgerSnapshot(sh.ledgerFile, {
            runId: sh.runId,
            attemptNo: sh.attemptNo,
            mappingId: sh.mappingId,
            mode: ledgerMode,
            creationIntentId,
            provisionalEntityId: null,
            ownershipConfirmedAt: null,
            verifiedOutputs: authOutputs,
            continuationToken,
            continuationDispatchedCount: 1,
            cleanupOwnerRunId: sh.runId,
            cleanupStatus: 'NOT_NEEDED',
            authContinuationStatus: resolvedAuthContinuation.status,
            resetBeforeAuthPrefix: resolvedAuthContinuation.resetBeforeAuthPrefix,
            updatedAt: new Date().toISOString(),
          });
          await use({
            mode: ledgerMode,
            outputs: authOutputs,
            creationIntentId,
            continuationToken,
            cleanupOwnerRunId: sh.runId,
            authContinuation: resolvedAuthContinuation,
          });
          return;
        }
      }

      // Mode A: verify whether compatible state already exists on the current target before mutating anything.
      if (sh.allowExistingStateReuse && sh.existingStateProbe) {
        const probeRes = await request.get(sh.existingStateProbe.url, { headers: sh.existingStateProbe.headers });
        if (probeRes.status === 200) {
          const probeJson = await probeRes.json<{ projectId?: string; id?: string; workspaceId?: string }>().catch(() => null);
          const existingProjectId = probeJson?.projectId ?? probeJson?.id;
          const existingWorkspaceId = probeJson?.workspaceId;
          const workspaceMatches = !sh.expectedWorkspaceId || existingWorkspaceId === sh.expectedWorkspaceId;
          if (existingProjectId && existingWorkspaceId && workspaceMatches) {
            const outputs = validateHandoffOutputValues({ projectId: existingProjectId, workspaceId: existingWorkspaceId });
            const continuationToken = continuationTokenFor(creationIntentId, existingProjectId);
            await test.step(`Verified existing state from ${sh.sourceTestName}`, async () => {
              const confirmRes = sh.verifyReadback
                ? await request.get(resolveHandoffUrlTemplate(sh.verifyReadback.urlTemplate, outputs), {
                    headers: sh.verifyReadback.headers,
                  })
                : null;
              if (confirmRes && confirmRes.status !== 200) {
                throw new Error(`Existing state verification failed with status ${confirmRes.status}`);
              }
            });
            upsertLedgerSnapshot(sh.ledgerFile, {
              runId: sh.runId,
              attemptNo: sh.attemptNo,
              mappingId: sh.mappingId,
              mode: 'REUSED_EXISTING_STATE',
              creationIntentId,
              provisionalEntityId: null,
              ownershipConfirmedAt: null,
              verifiedOutputs: outputs,
              continuationToken,
              continuationDispatchedCount: 1,
              cleanupOwnerRunId: sh.runId,
              cleanupStatus: 'NOT_NEEDED',
              updatedAt: new Date().toISOString(),
            });
            await use({
              mode: 'REUSED_EXISTING_STATE',
              outputs,
              creationIntentId,
              continuationToken,
              cleanupOwnerRunId: sh.runId,
              ...(resolvedAuthContinuation ? { authContinuation: resolvedAuthContinuation } : {}),
            });
            return;
          }
        }
      }

      // Mode B: persist creation intent BEFORE running prefix mutations, execute Steps 1..k, verify, yield, and clean up.
      const createdAt = new Date().toISOString();
      upsertLedgerSnapshot(sh.ledgerFile, {
        runId: sh.runId,
        attemptNo: sh.attemptNo,
        mappingId: sh.mappingId,
        mode: 'EXECUTED_SOURCE_PREFIX',
        creationIntentId,
        provisionalEntityType: 'project',
        provisionalEntityId: null,
        ownershipConfirmedAt: null,
        verifiedOutputs: null,
        continuationToken: null,
        continuationDispatchedCount: 0,
        cleanupOwnerRunId: sh.runId,
        cleanupStatus: 'PENDING',
        createdAt,
        updatedAt: createdAt,
      });

      let outputs: Record<string, string> = {};
      let continuationToken = '';

      outputs = await test.step<Record<string, string>>(
        `Used ${sh.sourceTestName}, Steps 1–${sh.includedStepOrdinalEnd}`,
        async () => {
          await app.open();
          for (const [i, step] of sh.sourceSteps.entries()) {
            const words = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || step.type;
            const label = `setup-${i + 1}-${words}`;
            await runStep(step, { app, agent, browser }, label);
          }

          const domNode = browser.locator('[data-project-id]');
          await expect(domNode).toBeVisible();
          const projectId = await domNode.getAttribute('data-project-id');
          if (!projectId) throw new Error('Source prefix completed without observable data-project-id');

          let workspaceId = await domNode.getAttribute('data-workspace-id');
          if (sh.verifyReadback) {
            const readback = await request.get(resolveHandoffUrlTemplate(sh.verifyReadback.urlTemplate, { projectId }), {
              headers: sh.verifyReadback.headers,
            });
            if (readback.status !== 200) {
              throw new Error(`Verified readback failed with status ${readback.status}`);
            }
            const body = await readback.json<{ id?: string; projectId?: string; workspaceId?: string }>();
            if ((body.id ?? body.projectId) !== projectId) {
              throw new Error(`Readback Project ID mismatch: expected ${projectId}, got ${JSON.stringify(body)}`);
            }
            if (sh.expectedWorkspaceId && body.workspaceId !== sh.expectedWorkspaceId) {
              throw new Error(`Readback Workspace mismatch: expected ${sh.expectedWorkspaceId}, got ${body.workspaceId}`);
            }
            workspaceId = body.workspaceId ?? workspaceId;
          } else if (sh.expectedWorkspaceId && workspaceId !== sh.expectedWorkspaceId) {
            throw new Error(`DOM Workspace mismatch: expected ${sh.expectedWorkspaceId}, got ${workspaceId}`);
          }

          return validateHandoffOutputValues({
            projectId,
            ...(workspaceId ? { workspaceId } : {}),
          });
        },
      );

      continuationToken = continuationTokenFor(creationIntentId, outputs.projectId!);
      upsertLedgerSnapshot(sh.ledgerFile, {
        runId: sh.runId,
        attemptNo: sh.attemptNo,
        mappingId: sh.mappingId,
        mode: 'EXECUTED_SOURCE_PREFIX',
        creationIntentId,
        provisionalEntityType: 'project',
        provisionalEntityId: outputs.projectId!,
        ownershipConfirmedAt: new Date().toISOString(),
        verifiedOutputs: outputs,
        continuationToken,
        continuationDispatchedCount: 1,
        cleanupOwnerRunId: sh.runId,
        cleanupStatus: 'PENDING',
        updatedAt: new Date().toISOString(),
      });

      try {
        await use({
          mode: 'EXECUTED_SOURCE_PREFIX',
          outputs,
          creationIntentId,
          continuationToken,
          cleanupOwnerRunId: sh.runId,
          ...(resolvedAuthContinuation ? { authContinuation: resolvedAuthContinuation } : {}),
        });
      } finally {
        if (sh.cleanupDelete) {
          await test.step('Teardown Run-owned Project', async () => {
            try {
              const del = await request.delete(resolveHandoffUrlTemplate(sh.cleanupDelete!.urlTemplate, outputs), {
                headers: sh.cleanupDelete!.headers,
              });
              if (del.status < 200 || del.status >= 300) {
                throw new Error(`DELETE responded with ${del.status}`);
              }
              upsertLedgerSnapshot(sh.ledgerFile, {
                runId: sh.runId,
                attemptNo: sh.attemptNo,
                cleanupStatus: 'CLEANED_UP',
                cleanupCompletedAt: new Date().toISOString(),
                cleanupError: null,
                updatedAt: new Date().toISOString(),
              });
            } catch (err) {
              upsertLedgerSnapshot(sh.ledgerFile, {
                runId: sh.runId,
                attemptNo: sh.attemptNo,
                cleanupStatus: 'CLEANUP_FAILED',
                cleanupError: (err as Error).message,
                updatedAt: new Date().toISOString(),
              });
              throw err;
            }
          });
        }
      }
    },
  });

  handoffTest(
    `plain-language ${plan.key}`,
    { tags: ['workspace', 'plain-language', 'web'], timeout: Number(process.env.QAARMY_JOURNEY_TIMEOUT_MS ?? 900_000) },
    async ({ app, agent, browser, handoff }) => {
      const authStatus = handoff.authContinuation?.status;
      const skipOrdinals =
        authStatus === 'REUSED_EXISTING_AUTH_STATE' || authStatus === 'EXECUTED_AUTH_PREFIX'
          ? new Set(handoff.authContinuation?.skippedPrefixStepOrdinals ?? [])
          : null;
      const activeSteps = skipOrdinals
        ? plan.steps.filter((_, idx) => !skipOrdinals.has(idx + 1))
        : plan.steps;
      const steps = activeSteps.map((rawStep) => ({ ...rawStep, title: resolveHandoffText(rawStep.title, handoff.outputs) }));
      await executePlanSteps(steps, { app, agent, browser }, plan);
    },
  );
} else if (process.env.QAARMY_STEP_SERVER_SOCKET) {
  const socketPath = process.env.QAARMY_STEP_SERVER_SOCKET;
  test(
    `plain-language step-server ${plan?.key ?? 'session'}`,
    { tags: ['workspace', 'plain-language', 'web'], timeout: Number(process.env.QAARMY_JOURNEY_TIMEOUT_MS ?? 900_000) },
    async ({ app, agent, browser }) => {
      const pre = await attachRunCapture(browser, plan?.projectId, { sensorOnly: true });
      let attached: Awaited<ReturnType<typeof attachRunCapture>> | undefined;
      let openedOnce = false;
      try { unlinkSync(socketPath); } catch { /* ignore */ }
      let resolveDone!: () => void;
      const done = new Promise<void>((res) => { resolveDone = res; });
      let chain: Promise<void> = Promise.resolve();

      const server = createServer((conn) => {
        const rl = createInterface({ input: conn, crlfDelay: Infinity });
        rl.on('line', (line) => {
          if (!line.trim()) return;
          chain = chain.then(async () => {
            let msg: {
              cmd?: string;
              id?: string;
              stepOrdinal?: number;
              step?: PlainStep;
              isLastStep?: boolean;
              /** The most this step may take, not counting opening the app. */
              timeoutMs?: number;
            };
            try {
              msg = JSON.parse(line) as typeof msg;
            } catch {
              conn.write(`${JSON.stringify({ ok: false, errorCode: 'INVALID_REQUEST', errorMessage: 'Invalid JSON command' })}\n`);
              return;
            }
            if (msg.cmd === 'close') {
              conn.write(`${JSON.stringify({ id: msg.id, ok: true })}\n`);
              server.close();
              resolveDone();
              return;
            }
            if (msg.cmd !== 'step' || !msg.step) {
              conn.write(`${JSON.stringify({ id: msg.id, ok: false, errorCode: 'INVALID_REQUEST', errorMessage: 'Expected step or close command' })}\n`);
              return;
            }
            const step = msg.step;
            const started = Date.now();
            let stepStarted = started;
            try {
              if (!openedOnce) {
                const firstOpensDirectly =
                  step.type === 'act' && Boolean(parseRelativeNavigationStep(step.title));
                if (!firstOpensDirectly) {
                  await app.open();
                }
                attached = await attachRunCapture(browser, plan?.projectId, { existingSensor: pre.sensor });
                openedOnce = true;
                stepStarted = Date.now();
              }
              const words = step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || step.type;
              const label = `${msg.stepOrdinal ?? 1}-${words}`;
              let { decidedOn } = await runStep(step, { app, agent, browser }, label, started, msg.timeoutMs);
              if (step.type === 'login' || (msg.isLastStep === true && step.type === 'act' && !step.selector)) {
                ({ decidedOn } = await checkOnWeb(agent, outcome(step), true, started));
              }
              const observedUrl = await resolveCurrentPageUrl(browser);
              conn.write(`${JSON.stringify({
                id: msg.id,
                ok: true,
                ...(decidedOn ? { decidedOn } : {}),
                observedUrl: observedUrl ?? null,
                durationMs: Math.max(0, Date.now() - started),
              })}\n`);
            } catch (err) {
              const e = err as { code?: unknown; message?: unknown; name?: unknown } & DecidedOn;
              // Whatever the step was doing when its limit passed, the limit is why it ended.
              const outOfTime = msg.timeoutMs !== undefined && Date.now() - stepStarted >= msg.timeoutMs;
              const errorCode = outOfTime ? 'STEP_TIMEOUT' : typeof e?.code === 'string' && e.code.trim() ? e.code.trim() : undefined;
              const errorMessage = err instanceof Error ? err.message : String(err);
              const observedUrl = await resolveCurrentPageUrl(browser).catch(() => undefined);
              conn.write(`${JSON.stringify({
                id: msg.id,
                ok: false,
                ...(errorCode ? { errorCode } : {}),
                errorMessage,
                ...(e?.decidedOn ? { decidedOn: e.decidedOn } : {}),
                observedUrl: observedUrl ?? null,
                durationMs: Math.max(0, Date.now() - started),
              })}\n`);
            }
          }).catch(() => {});
        });
      });

      await new Promise<void>((res, rej) => {
        server.once('error', rej);
        server.listen(socketPath, () => {
          try { chmodSync(socketPath, 0o600); } catch { /* ignore */ }
          res();
        });
      });
      process.stderr.write('qaarmy:step-server-ready\n');
      try {
        await done;
        await chain;
      } finally {
        server.close();
        try { unlinkSync(socketPath); } catch { /* ignore */ }
        if (attached) await attached.liveFrames.stop().catch(() => {});
        pre.sensor.flushToOutputDir();
      }
    },
  );
} else if (plan) {
  test(`plain-language ${plan.key}`, { tags: ['workspace', 'plain-language', 'web'], timeout: Number(process.env.QAARMY_JOURNEY_TIMEOUT_MS ?? 900_000) }, async ({ app, agent, browser }) => {
    const pre = await attachRunCapture(browser, plan.projectId, { sensorOnly: true });
    let handedOff = false;
    try {
      const stepSliceMode = process.env.QAARMY_STEP_SLICE === '1';
      let resumedUrl: string | undefined;
      let resumeState: {
        readonly url?: string;
        readonly scrollX?: number;
        readonly scrollY?: number;
        readonly sessionStorage?: ReadonlyArray<readonly [string, string]>;
      } | null = null;
      if (stepSliceMode && process.env.QAARMY_STEP_RESUME_FILE) {
        try {
          resumeState = JSON.parse(readFileSync(process.env.QAARMY_STEP_RESUME_FILE, 'utf8')) as typeof resumeState;
          if (typeof resumeState?.url === 'string' && /^https?:\/\//i.test(resumeState.url)) {
            resumedUrl = resumeState.url;
          }
        } catch {
          resumeState = null;
        }
      }
      if (resumedUrl) {
        await app.open(resumedUrl);
        const livePage = getActiveWebSurface()?.page() as
          | { evaluate?: <Arg>(fn: (arg: Arg) => void, arg: Arg) => Promise<void> }
          | undefined;
        if (livePage && typeof livePage.evaluate === 'function' && resumeState) {
          await livePage
            .evaluate(
              (state: {
                scrollX: number;
                scrollY: number;
                sessionStorage: ReadonlyArray<readonly [string, string]>;
              }) => {
                try {
                  for (const [k, v] of state.sessionStorage) {
                    window.sessionStorage.setItem(k, v);
                  }
                } catch {
                  // Ignore opaque-origin storage errors.
                }
                if (state.scrollX > 0 || state.scrollY > 0) {
                  window.scrollTo(state.scrollX, state.scrollY);
                }
              },
              {
                scrollX: Number.isFinite(resumeState.scrollX) ? Number(resumeState.scrollX) : 0,
                scrollY: Number.isFinite(resumeState.scrollY) ? Number(resumeState.scrollY) : 0,
                sessionStorage: Array.isArray(resumeState.sessionStorage) ? resumeState.sessionStorage : [],
              },
            )
            .catch(() => {});
        }
      } else {
        const firstStep = plan.steps[0];
        const firstOpensDirectly =
          stepSliceMode &&
          plan.steps.length === 1 &&
          firstStep?.type === 'act' &&
          Boolean(parseRelativeNavigationStep(firstStep.title));
        if (!firstOpensDirectly) {
          await app.open();
        }
      }
      const attached = await attachRunCapture(browser, plan.projectId, { existingSensor: pre.sensor });
      handedOff = true;
      await executePlanSteps(plan.steps, { app, agent, browser }, plan, attached);
    } finally {
      if (!handedOff) pre.sensor.flushToOutputDir();
    }
  });
}
