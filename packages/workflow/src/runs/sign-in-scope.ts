// Where a Test Account's password and one-time code may be entered: the Run's own site, the account's
// sign-in address and the other addresses its owner listed. It is read from the field itself, at the moment
// of entry, so a redirect, a new tab, a frame or a page that changed since the last look are all covered:
//   - the document that holds the field, and every page that document is framed in
//   - the address the field's form sends to
// An https page on the same registrable domain as one of them counts as well, so a move from the apex to www or
// from app to auth needs no listing. Domains are told apart with the public suffix list, private section
// included: two customers of one hosting provider are two sites. Addresses without a registrable domain (IP
// addresses, localhost, suffixes that are not on the list) match exactly, and so does any other port.
// Anywhere else nothing is entered and the step ends POLICY_DENIED: the Run could not be carried out, which
// says nothing about the product.
//
// The check and the entry use one element handle. A handle belongs to one document, so if the page moves on
// between the two, the entry fails instead of landing on the next page.

import { parse } from 'tldts';

/** The child process's list of the account's addresses, a JSON array. The Run's own site is always added. */
export const SIGN_IN_ORIGINS_ENV = 'QAARMY_USER_ORIGINS';

interface Frame {
  url(): string;
  parentFrame(): Frame | null;
}
/** What is used of a Playwright ElementHandle. */
export interface FieldHandle {
  ownerFrame(): Promise<Frame | null>;
  contentFrame(): Promise<(Frame & { evaluateHandle(fn: string): Promise<{ asElement(): unknown }> }) | null>;
  evaluate<T>(fn: (field: FormField) => T): Promise<T>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  dispose(): Promise<void>;
}

/** An http(s) address's origin, else null. */
export function webOrigin(url: string | null | undefined): string | null {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** The Run's own site first, then what the account lists. */
export function signInOrigins(targetUrl: string | null | undefined, listed: readonly unknown[] = []): string[] {
  return [...new Set([targetUrl, ...listed].map((url) => webOrigin(typeof url === 'string' ? url : null)).filter((origin): origin is string => origin !== null))];
}

export function signInOriginsFromEnv(env: NodeJS.ProcessEnv): string[] {
  let listed: unknown = [];
  try {
    listed = JSON.parse(env[SIGN_IN_ORIGINS_ENV] ?? '[]');
  } catch {
    // Not a list: only the Run's own site.
  }
  return signInOrigins(env.QAARMY_TARGET_URL, Array.isArray(listed) ? listed : []);
}

/** The domain one owner registered, else null: none for an IP address, localhost, a suffix itself or an unknown suffix. */
function registrableDomain(origin: string): string | null {
  const { domain, isIcann, isPrivate } = parse(origin, { allowPrivateDomains: true });
  return domain && (isIcann || isPrivate) ? domain : null;
}

export function mayUseSignIn(origin: string, allowed: readonly string[]): boolean {
  if (allowed.includes(origin)) return true;
  const { protocol, port } = new URL(origin);
  const domain = protocol === 'https:' && port === '' ? registrableDomain(origin) : null;
  return domain !== null && allowed.some((site) => registrableDomain(site) === domain);
}

export class SignInSiteError extends Error {
  readonly code = 'POLICY_DENIED';
  constructor(site: string | null) {
    super(site
      ? `The saved sign-in was not entered on ${site}, because that site is not one of the Test Account's login sites. If people sign in there, add ${site} to the Test Account's login sites and run the Test again.`
      : 'The saved sign-in was not entered, because the page has no web address to check against the Test Account.');
    this.name = 'SignInSiteError';
  }
}

export interface FormField {
  readonly form: unknown;
  readonly ownerDocument: { readonly baseURI: string; querySelectorAll(selector: string): Iterable<{ readonly form: unknown }> };
}

/** The addresses the field's form can send to, its buttons' own included. Runs in the page. */
function formTargets(field: FormField): string[] {
  const { form, ownerDocument: page } = field;
  if (!form) return [];
  // Read from the prototype: a form's own fields can be named "action" or "getAttribute".
  const read = (globalThis as unknown as { Element: { prototype: { getAttribute(name: string): string | null } } }).Element.prototype.getAttribute;
  return [read.call(form, 'action'), ...[...page.querySelectorAll('[formaction]')].filter((button) => button.form === form).map((button) => read.call(button, 'formaction'))]
    .filter((target) => target !== null && target !== '')
    .map((target) => (URL.canParse(target!, page.baseURI) ? new URL(target!, page.baseURI).href : 'invalid:'));
}

/** Refuses the field unless everything that would receive its value is on the list. */
export async function assertSignInSite(field: FieldHandle, allowed: readonly string[]): Promise<void> {
  let frame = await field.ownerFrame();
  if (!frame) throw new SignInSiteError(null);
  for (; frame; frame = frame.parentFrame()) {
    const url = frame.url();
    // A frame with no address of its own (about:blank, srcdoc) belongs to the page around it.
    if (/^about:/.test(url) && frame.parentFrame()) continue;
    const origin = webOrigin(url);
    if (!origin || !mayUseSignIn(origin, allowed)) throw new SignInSiteError(origin);
  }
  for (const target of await field.evaluate(formTargets)) {
    if (/^javascript:/i.test(target)) continue;
    const origin = webOrigin(target);
    if (!origin || !mayUseSignIn(origin, allowed)) throw new SignInSiteError(origin);
  }
}

/** What the model is given in place of the password. If it ever reached a page, it would be worthless there. */
export const PASSWORD_PLACEHOLDER = 'QAARMY-SAVED-PASSWORD';

interface TypingPage {
  readonly keyboard?: { type(text: string, options?: { delay?: number }): Promise<void>; insertText(text: string): Promise<void> };
  evaluateHandle?(fn: string): Promise<{ asElement(): unknown }>;
}

/**
 * Runs `act` with a placeholder for the password. Typing the placeholder enters the password in the field
 * that has the focus, if that field may have it.
 */
export async function withSavedPassword<T>(page: unknown, password: string, allowed: readonly string[], act: (placeholder: string) => Promise<T>): Promise<T> {
  const { keyboard } = page as TypingPage;
  if (!keyboard) return await act(PASSWORD_PLACEHOLDER);
  const { type, insertText } = keyboard;
  let refused: SignInSiteError | undefined;
  const enter = async (): Promise<void> => {
    const field = await focusedField(page as Required<TypingPage>);
    try {
      await assertSignInSite(field, allowed);
      await field.fill(password);
    } catch (err) {
      if (err instanceof SignInSiteError) refused = err;
      throw err;
    } finally {
      await field.dispose().catch(() => {});
    }
  };
  keyboard.type = async (text, options) => (text.includes(PASSWORD_PLACEHOLDER) ? await enter() : await type.call(keyboard, text, options));
  keyboard.insertText = async (text) => (text.includes(PASSWORD_PLACEHOLDER) ? await enter() : await insertText.call(keyboard, text));
  try {
    return await act(PASSWORD_PLACEHOLDER);
  } catch (err) {
    throw refused ?? err;
  } finally {
    keyboard.type = type;
    keyboard.insertText = insertText;
    if (refused) throw refused;
  }
}

async function focusedField(page: Required<TypingPage>): Promise<FieldHandle> {
  let scope: Pick<Required<TypingPage>, 'evaluateHandle'> | null = page;
  let field: FieldHandle | null = null;
  while (scope) {
    field = (await scope.evaluateHandle('document.activeElement')).asElement() as FieldHandle | null;
    scope = field ? await field.contentFrame() : null;
  }
  if (!field) throw new Error('No field has the focus, so the password was not entered');
  return field;
}
