// SPDX-License-Identifier: MIT
// Sign-up with an inbox of the Run's own (src/runs/signup-mail.ts). What a Run must not get past (a CAPTCHA, a phone
// number, a payment) ends the step with the reason. That is no verdict about the site.
import { request } from 'node:http';
import { AgentError } from 'e2e';
import { MAIL_SOCKET_ENV, type MailKind } from '../../../src/runs/signup-mail.ts';
import { getActiveWebSurface } from './live-frame-capture.ts';
import { stopAtRefusal } from './sign-in-scope.ts';

export const hasOwnInbox = (): boolean => Boolean(process.env[MAIL_SOCKET_ENV]);

/** Ends the step without a verdict. */
const undecided = (reason: string): AgentError => new AgentError('ASSERTION_INCONCLUSIVE', reason);

/** The code or link from the newest mail. Waits for it, and ends the step with the reason when there is none. */
export async function fromMail(kind: MailKind): Promise<string> {
  const reply = await new Promise<{ value?: string; reason?: string }>((done, fail) => {
    request({ socketPath: process.env[MAIL_SOCKET_ENV], path: `/${kind}` }, async (res) => {
      try {
        let body = '';
        for await (const chunk of res) body += chunk;
        done(JSON.parse(body) as { value?: string; reason?: string });
      } catch (err) {
        fail(err);
      }
    }).on('error', fail).end();
  }).catch(() => ({ value: undefined, reason: undefined }));
  if (!reply.value) throw undecided(reply.reason ?? 'The test inbox could not be read, so sign-up could not be finished. This says nothing about the site.');
  return reply.value;
}

const WALLS = {
  captcha: 'Sign-up asks for a CAPTCHA, which QA.army does not solve. Turn it off for the test environment, or sign up by hand and save a Test Account.',
  phone: 'Sign-up asks for a phone number or a code by text message, which a test inbox cannot receive.',
  payment: 'Sign-up asks for a payment method, and a Run never enters one.',
  provider: 'Sign-up is only offered through another company, such as Google, so a new test user cannot be made.',
  address: 'The site does not accept the test email address, so a new test user could not be made.',
} as const;

const STOPPED = new RegExp(`SIGN-UP STOPPED:\\s*(${Object.keys(WALLS).join('|')})?`, 'i');
/** The agent stopped by itself without one of the words above. Its own account of the page is no verdict about the site. */
const STOPPED_OTHERWISE = 'Sign-up stopped before a new test user was made, for a reason QA.army could not name. This says nothing about the site.';

export const SIGN_UP_LIMITS = ' A site that asks for a code or a link it sent by email has accepted the sign-up: this step is then complete and passed. Leave that code or link alone, because a later step handles it. '
  + 'Never touch a CAPTCHA or any other check for robots, never enter a phone number or payment details, and never sign up through another company such as Google. '
  + 'Leave optional fields of that kind empty. If sign-up cannot go on without one of them, or the site refuses the email address itself, do nothing more: complete the step as failed, '
  + 'with a summary that starts with "SIGN-UP STOPPED: " and one of these words: captcha, phone, payment, provider, address.';

interface SeenFrame {
  url(): string;
  frameElement(): Promise<{ boundingBox(): Promise<{ width: number; height: number } | null>; isVisible(): Promise<boolean> }>;
}

/** A CAPTCHA a person would have to answer. Cloudflare's often clears by itself, so only the agent can tell it is in the way. */
async function captchaShows(): Promise<boolean> {
  const frames = (getActiveWebSurface()?.page() as { frames?(): SeenFrame[] } | undefined)?.frames?.() ?? [];
  for (const frame of frames) {
    const url = frame.url();
    if (!/\/recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe)|hcaptcha\.com\/captcha|arkoselabs\.com|funcaptcha\.com/i.test(url) || /[?&]size=invisible/.test(url)) continue;
    const box = await frame.frameElement().then(async (el) => ((await el.isVisible()) ? await el.boundingBox() : null)).catch(() => null);
    if (box && box.width >= 100 && box.height >= 50) return true;
  }
  return false;
}

/** Runs the sign-up step's act with its limits. */
export async function signUp(act: (hooks: { onBeforeAction: () => Promise<void> }) => Promise<unknown>): Promise<void> {
  let captcha = false;
  try {
    await act({
      onBeforeAction: async () => {
        stopAtRefusal.onBeforeAction();
        captcha = await captchaShows();
        if (captcha) throw undecided(WALLS.captcha);
      },
    });
  } catch (err) {
    const stopped = captcha ? ['', 'captcha'] : STOPPED.exec((err as Error).message ?? '');
    if (!stopped) throw err;
    throw undecided(WALLS[stopped[1]?.toLowerCase() as keyof typeof WALLS] ?? STOPPED_OTHERWISE);
  }
}

/** Opens the link from the mail. Its address is never in an error: it can hold the sign-up's token. */
export async function openMailedLink(link: string): Promise<void> {
  const page = getActiveWebSurface()?.page() as { goto(url: string, o: { waitUntil: 'load' }): Promise<{ status(): number } | null> } | undefined;
  if (!page) throw undecided('The page could not be reached, so the link in the email was not opened.');
  const response = await page.goto(link, { waitUntil: 'load' }).catch(() => undefined);
  if (response === undefined) throw new AgentError('ASSERTION_FAILED', 'The link in the sign-up email did not open.');
  if (response && response.status() >= 400) throw new AgentError('ASSERTION_FAILED', `The link in the sign-up email opened an error page (HTTP ${response.status()}).`);
}
