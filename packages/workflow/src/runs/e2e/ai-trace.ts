// e2e's model trace (--ai-trace) with the test user's secrets taken out. e2e nests the trace in JSON
// strings: each step's input, output and usage are JSON text inside the document, and a tool call's
// input is JSON text inside that output. A secret is therefore spelled differently at each level (a
// quote or backslash is escaped once per level), and a passcode may be an array of one-digit strings.
// So the document is scrubbed as data: parsed, every string decoded and scrubbed (at the escaped
// spellings too, as a string may quote JSON), and written back in the shape it came in. Text that
// doesn't parse is scrubbed as text, with the escaped spellings.
//
// What is written is always what the parse holds, changed or not: each JSON-in-a-string value as
// JSON.stringify of it (compact), the document as JSON.stringify(doc, null, 2) plus the source's
// trailing newline. Never the original text: JSON.parse keeps only the last of two same-named keys,
// so a secret in an earlier one is never seen by the walk, and keeping the original would keep it.
// Accepted costs: JSON text nested in a string is compacted, an integer past 2^53 loses precision,
// and duplicate keys collapse to the last.
import { emailPatterns, scrubText, secretPatterns } from './substeps.ts';

/** How deep scrubbing follows arrays, objects and JSON inside strings. A file nested deeper is not worth following: what is past it is removed. */
const MAX_DEPTH = 64;
const REMOVED = '•••';
/** How many times e2e's encoding may have escaped a value written into a string. */
const TEXT_LEVELS = 3;
/** An array of single characters this long is a value written out one character per element. */
const MIN_CHARS = 4;

export interface ScrubbedTrace {
  text: string;
  /** json: scrubbed as data, structure kept. text: the file was not JSON, so it was scrubbed as text. */
  mode: 'json' | 'text';
}

/** A value as it is written inside a JSON string, `levels` times over. */
function escapedAt(value: string, levels: number): string {
  let out = value;
  for (let i = 0; i < levels; i++) out = JSON.stringify(out).slice(1, -1);
  return out;
}

/** Each pattern once: the same secret given twice, or spelled the same at two levels, is not matched twice. */
function distinct(patterns: readonly RegExp[]): RegExp[] {
  return [...new Map(patterns.map((pattern) => [`${pattern.flags}/${pattern.source}`, pattern])).values()];
}

/** What to remove for secrets: passcode/exact patterns plus email local-part/prefix patterns for any email in secrets. */
function patternsFor(secrets: readonly (string | undefined)[]): RegExp[] {
  const emailPats = secrets.flatMap((secret) => (typeof secret === 'string' && secret.includes('@') ? emailPatterns(secret) : []));
  return distinct([...secretPatterns(secrets), ...emailPats]);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What to remove from any text in the trace: each secret as it is written, and as it is written
 * inside JSON text 1 to 3 levels deep (a quote or backslash escaped once per level). A string that
 * isn't JSON may still quote JSON (an error's "Text: {...}", a fenced block, JSON cut short).
 */
function spellingsOf(secrets: readonly (string | undefined)[]): RegExp[] {
  return distinct(Array.from({ length: TEXT_LEVELS + 1 }, (_, levels) => patternsFor(secrets.map((secret) => (secret === undefined ? undefined : escapedAt(secret, levels))))).flat());
}

/**
 * The trace without the secrets, as [password, otp, email]. A value spread over an array of one-digit
 * strings or numbers is replaced element by element. A number is replaced only when it is a passcode
 * whole (a token count or a timestamp that holds the digits is not). A value typed one character per
 * tool call cannot be found by text in any scheme, so that is not attempted.
 */
export function scrubAiTrace(source: string, secrets: readonly (string | undefined)[]): ScrubbedTrace {
  const patterns = spellingsOf(secrets);
  if (patterns.length === 0) return { text: source, mode: 'json' };
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch {
    // Only for a file e2e's writer did not produce: it writes ai-trace.json atomically, so never cut short.
    return { text: scrubText(source, patterns), mode: 'text' };
  }
  const scrub = (text: string) => scrubText(text, patterns);
  /** Numeric secrets a JSON number may be whole: with a leading zero (000000) the number would be 0, too common to blank. */
  const wholeNumbers = new Set(secrets.filter((secret): secret is string => typeof secret === 'string' && /^[1-9]\d{3,}$/.test(secret)));
  const walk = (value: unknown, depth: number): unknown => {
    if (typeof value === 'number') return wholeNumbers.has(String(value)) ? REMOVED : value;
    if (typeof value === 'string') {
      const embedded = /^\s*[[{]/.test(value) ? parse(value) : undefined;
      if (embedded === undefined) return scrub(value);
      if (depth >= MAX_DEPTH) return REMOVED;
      // JSON text inside the document: always written back from its parse, compact as e2e writes it.
      return JSON.stringify(walk(embedded, depth + 1));
    }
    if (Array.isArray(value)) {
      if (depth >= MAX_DEPTH) return REMOVED;
      const digits = value.length >= MIN_CHARS && value.every((item) => (typeof item === 'string' ? [...item].length === 1 : Number.isInteger(item) && item >= 0 && item <= 9)) ? value.join('') : null;
      if (digits !== null && scrub(digits) !== digits) return value.map(() => '•');
      return value.map((item) => walk(item, depth + 1));
    }
    if (isRecord(value)) {
      if (depth >= MAX_DEPTH) return REMOVED;
      const used = new Set<string>();
      const entries = Object.entries(value).map(([key, item]) => {
        // Two keys that scrub to the same text are both kept: the later one is numbered.
        let name = scrub(key);
        for (let n = 2; used.has(name); n++) name = `${scrub(key)}#${n}`;
        used.add(name);
        return [name, walk(item, depth + 1)] as const;
      });
      return Object.fromEntries(entries);
    }
    return value;
  };
  const text = JSON.stringify(walk(document, 0), null, 2);
  return { text: source.endsWith('\n') ? `${text}\n` : text, mode: 'json' };
}

/** The value of JSON text that is an object or an array, else undefined. */
function parse(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}
