// The form fields of the live page, read where they are. What a private field holds (a password, a code, a card number)
// never leaves the page: the fields are told apart in the page itself, and a text is cleaned of such values there too.
import type { Frame } from 'playwright';
import { getActiveWebSurface } from './live-frame-capture.ts';

/** One field as the page has it. */
export interface PageField {
  label: string;
  type: string;
  empty: boolean;
  /** Whether the check names it. */
  named: boolean;
  /** Whether it holds something nobody but the page's visitor should read. */
  private: boolean;
  /** Null unless the check names it and it is not private. */
  value: string | null;
  placeholder: string;
}

/** Matched against a field's autocomplete, name, id, label and placeholder, as lower-case words. */
const PRIVATE = [
  'passw|passcode|passphrase|secret|token|credential|one time|verif|code|social',
  '\\b(?:otp|ssn|iban|csc|cvv\\d?|cvc\\d?|pin ?\\d*)\\b|\\bcc',
  'card ?(?:number|num|no)\\b|(?:account|routing|passport|license|licence|national id|tax id) ?(?:number|num|no)\\b',
  '(?:api|access|private|secret|license|licence) ?keys?\\b',
].join('|');

/** What the words of a check can be about besides a field. */
const NOT_A_FIELD = new Set(['page', 'form', 'site', 'screen', 'app', 'dialog', 'modal', 'popup', 'cart', 'basket', 'bag', 'list', 'table', 'section', 'it', 'this', 'that', 'there', 'all', 'every', 'each', 'both', 'text', 'value']);
const BETWEEN = /\b(?:the|an?|and|or|with|in|on|of|to|for|that|which|when|after|before|sign ?up|sign ?in|every|each|all|both)\b|[^\p{L}\p{N} ]+/iu;
const IS_FIELD = /\b(?:fields?|inputs?|text ?box(?:es)?|text ?areas?|box(?:es)?|bar|placeholders?|is|are|was|were|has|have|holds?|contains?|shows?|reads?|stays?|gets?|becomes?)\b/iu;

/** The words by which a check may name a field: what stands before "field", "input", "is" and the like. */
export function namesIn(check: string): string[] {
  const parts = check.replace(/[-_]/g, ' ').split(new RegExp(IS_FIELD.source, 'giu')).slice(0, -1);
  return parts.flatMap((part) => part.split(new RegExp(BETWEEN.source, 'giu')))
    .map((words) => words.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter((words) => words !== '' && !words.split(' ').every((word) => NOT_A_FIELD.has(word)));
}

interface Asked { check: string; names: string[]; isPrivate: string; text: string | null }
interface Read { fields: PageField[]; text: string | null }

/** Runs in the page, so it can use nothing from this file but its argument. */
function readFrame({ check, names, isPrivate, text }: Asked): Read {
  const words = (t: string | null | undefined): string => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const plain = (t: string | null | undefined): string => (t ?? '').replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const NOT_TEXT = /^(?:hidden|checkbox|radio|button|submit|reset|image|file|range|color)$/;
  const PRIVATE_WORDS = new RegExp(isPrivate);
  const inCheck = ` ${plain(check)} `;
  const fields: PageField[] = [];
  let cleaned = text;
  const roots: Array<Document | ShadowRoot> = [document];
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || NOT_TEXT.test(el.type)) continue;
      const labelledBy = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => (id ? (el.getRootNode() as Document | ShadowRoot).getElementById(id)?.textContent : '')).join(' ');
      const label = words(labelledBy) || words(el.getAttribute('aria-label')) || words([...(el.labels ?? [])].map((l) => l.textContent).join(' ')) || words(el.name);
      const style = getComputedStyle(el);
      const masked = style.getPropertyValue('-webkit-text-security');
      const hidden = el.type === 'password' || (masked !== '' && masked !== 'none') || PRIVATE_WORDS.test([el.autocomplete, el.name, el.id, label, el.placeholder].map(plain).join(' '));
      if (hidden && cleaned !== null && el.value.trim().length >= 3) {
        // The same value with other spacing is the same value.
        const loose = [...el.value.replace(/[\s-]+/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('[\\s-]*');
        if (loose) cleaned = cleaned.replace(new RegExp(`(?<![\\p{L}\\p{N}])${loose}(?![\\p{L}\\p{N}])`, 'giu'), '(hidden)');
      }
      const box = el.getBoundingClientRect();
      const seen = box.width > 1 && box.height > 1 && box.right + scrollX > 0 && box.bottom + scrollY > 0
        && (typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : style.visibility === 'visible');
      if (!seen) continue;
      const own = [label, el.getAttribute('aria-label'), el.name, el.type === 'email' || el.type === 'search' ? el.type : ''].map(plain).filter(Boolean);
      const named = own.some((name) => inCheck.includes(` ${name} `) || names.some((said) => said.split(' ').every((word) => name.split(' ').includes(word))));
      const empty = el.value === '';
      fields.push({ label, type: el.type, empty, named, private: hidden, value: empty ? '' : named && !hidden ? el.value : null, placeholder: words(el.placeholder) });
    }
  }
  return { fields, text: cleaned };
}

/** Asks one frame; null when it does not answer in time. */
async function ask(frame: Frame, asked: Asked, ms: number): Promise<Read | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  try {
    return await Promise.race([frame.evaluate(readFrame, asked).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

const ANSWER_MS = 3_000;

/** The visible text fields of the live page and its frames. */
export async function readPageFields(check: string): Promise<PageField[]> {
  const frames = getActiveWebSurface()?.page()?.frames() ?? [];
  const asked: Asked = { check, names: namesIn(check), isPrivate: PRIVATE, text: null };
  return (await Promise.all(frames.map((frame) => ask(frame, asked, ANSWER_MS)))).flatMap((read) => read?.fields ?? []);
}

const CARD_OR_SSN = /(?<![\d.])(?:\d[ -]?){12,18}\d(?![\d.])|(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const ANY_NUMBER = /(?<![\p{L}\p{N}])\d[\d -]*\d(?![\p{L}\p{N}])/gu;

/**
 * What a judge said, without what the page's private fields hold. The judge can read such a value off the screenshot,
 * and its words are saved and shown with the Run. When a frame does not answer, the longer numbers go too.
 */
export async function withoutPrivateValues(text: string): Promise<string> {
  let cleaned = text.replace(CARD_OR_SSN, '(hidden)');
  const until = Date.now() + ANSWER_MS;
  for (const frame of getActiveWebSurface()?.page()?.frames() ?? []) {
    const read = await ask(frame, { check: '', names: [], isPrivate: PRIVATE, text: cleaned }, Math.max(100, until - Date.now()));
    cleaned = read?.text ?? cleaned.replace(ANY_NUMBER, (number) => (number.replace(/\D/g, '').length >= 3 ? '(hidden)' : number));
  }
  return cleaned;
}
