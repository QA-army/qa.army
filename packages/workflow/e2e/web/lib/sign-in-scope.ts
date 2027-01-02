// The Test Account's password and one-time code as e2e secrets that only reach a page the account may sign
// in to (src/runs/sign-in-scope.ts). e2e asks for a secret's value just before it fills it and checks no
// address itself (https://e2e.com/docs/security), so the check sits on the fill: Playwright's own, on the
// element e2e chose. If that cannot be put in place, the value is not handed over.
import { ConfigurationError } from '@e2e-dev/core/engine';
import { assertSignInSite, type FieldHandle, SignInSiteError, signInSitesFromEnv } from '../../../src/runs/sign-in-scope.ts';
import { getActiveWebSurface } from './live-frame-capture.ts';

interface Fillable {
  fill(value: string, options?: { timeout?: number }): Promise<void>;
}
interface FillLocator extends Fillable {
  elementHandle(options?: { timeout?: number }): Promise<FieldHandle & Fillable>;
}

const scoped = new Set<string>();
const guarded = new WeakSet<object>();
let refused: SignInSiteError | undefined;

async function guardFills(): Promise<void> {
  const page = getActiveWebSurface()?.page() as { evaluateHandle(fn: string): Promise<{ asElement(): object | null }>; locator(selector: string): object } | undefined;
  const root = (await page?.evaluateHandle('document.documentElement'))?.asElement();
  if (!page || !root) throw new Error('The page could not be read, so the saved sign-in was not entered');
  const onElement = Object.getPrototypeOf(root) as FieldHandle & Fillable;
  const onLocator = Object.getPrototypeOf(page.locator('html')) as FillLocator;
  if (!guarded.has(onElement)) {
    const fill = onElement.fill;
    onElement.fill = async function (this: FieldHandle, value, options) {
      if (scoped.has(value)) {
        await assertSignInSite(this, signInSitesFromEnv(process.env)).catch((err: unknown) => {
          if (err instanceof SignInSiteError) refused = process.env.QAARMY_MAIL_SOCKET ? new SignInSiteError(err.site, true) : err;
          throw err;
        });
      }
      // A code split over one box per character is typed, as a person would: the page moves on from box to box.
      if (value === process.env.QAARMY_USER_OTP && (await this.evaluate((field) => (field as unknown as { maxLength: number }).maxLength)) === 1) {
        await fill.call(this, '', options);
        await (getActiveWebSurface()?.page() as { keyboard: { type(text: string, o: { delay: number }): Promise<void> } }).keyboard.type(value, { delay: 30 });
        return;
      }
      return await fill.call(this, value, options);
    };
    guarded.add(onElement);
  }
  if (!guarded.has(onLocator)) {
    const fill = onLocator.fill;
    onLocator.fill = async function (this: FillLocator, value, options) {
      if (!scoped.has(value)) return await fill.call(this, value, options);
      const field = await this.elementHandle(options);
      try {
        return await field.fill(value, options);
      } finally {
        await field.dispose().catch(() => {});
      }
    };
    guarded.add(onLocator);
  }
}

export function savedSignInSecret(value: string): () => Promise<string> {
  scoped.add(value);
  return async () => {
    await guardFills();
    return value;
  };
}

/** The same for a code that only exists once its email came (sign-up.ts puts it in the environment). */
export async function mailedCodeSecret(): Promise<string> {
  const code = process.env.QAARMY_USER_OTP ?? '';
  if (code) scoped.add(code);
  await guardFills();
  return code;
}

/** Ends the step if the sign-in was kept back in it: the reason is that, whatever the agent made of it. */
export function assertSignInEntered(): void {
  const err = refused;
  refused = undefined;
  if (err) throw new ConfigurationError(err.code, err.message);
}

/** For agent.act: stops at the refusal instead of letting the agent look for another way in. */
export const stopAtRefusal = {
  onBeforeAction: (): void => {
    if (refused) throw new ConfigurationError(refused.code, refused.message);
  },
};
