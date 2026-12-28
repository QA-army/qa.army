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
/** Codes that are no secret. They are taken out before a field's words are matched against PRIVATE. */
const PUBLIC_CODE = '\\b(?:postal|zip|post|promo|promotion|promotional|coupon|discount|voucher|country|area) ?codes?\\b';
/** A card or social security number, whatever the field that holds it is called. */
const CARD_OR_SSN = '(?<![\\d.])(?:\\d[ -]?){12,18}\\d(?![\\d.])|(?<!\\d)\\d{3}-\\d{2}-\\d{4}(?!\\d)';
/** Words before a field's name that are not a part of it: "an empty Email field". */
const NOT_THE_NAME = 'empty|blank|cleared|filled|pre ?filled|visible|required|optional|disabled|enabled|verify|check|confirm|ensure|see';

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

interface Asked { check: string; names: string[]; text: string | null; isPrivate: string; publicCode: string; cardOrSsn: string; notTheName: string }
interface Read { fields: PageField[]; text: string | null }

/** Runs in the page, so it can use nothing from this file but its argument. */
function readFrame({ check, names, text, isPrivate, publicCode, cardOrSsn, notTheName }: Asked): Read {
  const words = (t: string | null | undefined): string => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const plain = (t: string | null | undefined): string => (t ?? '').replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const NOT_TEXT = /^(?:hidden|checkbox|radio|button|submit|reset|image|file|range|color)$/;
  const PRIVATE_WORDS = new RegExp(isPrivate);
  const PUBLIC = new RegExp(publicCode, 'g');
  const NUMBER = new RegExp(cardOrSsn);
  const inCheck = ` ${plain(check)} `;
  const isPrivateBy = (attributes: string[]): boolean => {
    const left = attributes.map((words) => words.replace(PUBLIC, ' ').trim());
    // Next to "Promo code", a field that is only called "code" is that promo code.
    const isPublic = left.some((words, i) => words !== attributes[i]);
    return PRIVATE_WORDS.test(left.filter((words) => !(isPublic && words === 'code')).join(' '));
  };
  /** The check says the name as a whole: "Phone number" is not a field called "Number". */
  const says = (name: string): boolean => {
    if (names.some((said) => said.split(' ').every((word) => name.split(' ').includes(word)))) return true;
    const partOfAnother = (said: string): boolean => {
      const whole = ` ${said.replace(new RegExp(`^(?:(?:${notTheName}) )+`), '')} `;
      return whole.includes(` ${name} `) && !whole.startsWith(` ${name} `);
    };
    return inCheck.includes(` ${name} `) && !names.some(partOfAnother);
  };
  /** Hides a value in the text. The same value with other spacing is the same value. */
  const clean = (value: string): void => {
    const loose = [...value.replace(/[\s-]+/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('[\\s,-]*');
    if (loose && cleaned !== null) cleaned = cleaned.replace(new RegExp(`(?<![\\p{L}\\p{N}])${loose}(?![\\p{L}\\p{N}])`, 'giu'), '(hidden)');
  };
  // Neighbouring fields of one character each: a code that is typed into a box per character.
  let boxes: Array<{ value: string; single: boolean; field: PageField | null }> = [];
  const endBoxes = (): void => {
    if (boxes.length >= 4) {
      const value = boxes.map((box) => box.value).join('');
      if (value.trim().length >= 3) clean(value);
      if (boxes.every((box) => box.single)) for (const { field } of boxes) if (field) Object.assign(field, { private: true, value: field.empty ? '' : null });
    }
    boxes = [];
  };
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
      const hidden = el.type === 'password' || (masked !== '' && masked !== 'none')
        || NUMBER.test(el.value) || isPrivateBy([el.autocomplete, el.name, el.id, label, el.placeholder].map(plain));
      if (hidden && el.value.trim().length >= 3) clean(el.value);
      const single = el.maxLength === 1 || (hidden && el.value.length === 1);
      if (!single && el.value.length !== 1) endBoxes();
      else boxes.push({ value: el.value, single, field: null });
      const at = el.getBoundingClientRect();
      const seen = at.width > 1 && at.height > 1 && at.right + scrollX > 0 && at.bottom + scrollY > 0
        && (typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : style.visibility === 'visible');
      if (!seen) continue;
      const own = [label, el.getAttribute('aria-label'), el.name, el.type === 'email' || el.type === 'search' ? el.type : ''].map(plain).filter(Boolean);
      const named = own.some(says);
      const empty = el.value === '';
      const field: PageField = { label, type: el.type, empty, named, private: hidden, value: empty ? '' : named && !hidden ? el.value : null, placeholder: words(el.placeholder) };
      fields.push(field);
      const box = boxes.at(-1);
      if (box) box.field = field;
    }
  }
  endBoxes();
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
const RULES = { isPrivate: PRIVATE, publicCode: PUBLIC_CODE, cardOrSsn: CARD_OR_SSN, notTheName: NOT_THE_NAME };

/** The visible text fields of the live page and its frames. */
export async function readPageFields(check: string): Promise<PageField[]> {
  const frames = getActiveWebSurface()?.page()?.frames() ?? [];
  const asked: Asked = { check, names: namesIn(check), text: null, ...RULES };
  return (await Promise.all(frames.map((frame) => ask(frame, asked, ANSWER_MS)))).flatMap((read) => read?.fields ?? []);
}

const ANY_NUMBER = /(?<![\p{L}\p{N}])\d[\d -]*\d(?![\p{L}\p{N}])/gu;

/**
 * What a judge said, without what the page's private fields hold. The judge can read such a value off the screenshot,
 * and its words are saved and shown with the Run. When a frame does not answer, the longer numbers go too.
 */
export async function withoutPrivateValues(text: string): Promise<string> {
  let cleaned = text.replace(new RegExp(CARD_OR_SSN, 'g'), '(hidden)');
  const until = Date.now() + ANSWER_MS;
  for (const frame of getActiveWebSurface()?.page()?.frames() ?? []) {
    const read = await ask(frame, { check: '', names: [], text: cleaned, ...RULES }, Math.max(100, until - Date.now()));
    cleaned = read?.text ?? cleaned.replace(ANY_NUMBER, (number) => (number.replace(/\D/g, '').length >= 3 ? '(hidden)' : number));
  }
  return cleaned;
}
