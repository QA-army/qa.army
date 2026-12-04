// A UiAutomator2 page source (the XML the e2e test reads after a step) as a flat, scrubbed,
// capped list of nodes: what the Screengraph keeps as evidence (screens.json).
//
// - There is no XML library: the page source is a flat dialect (class names as tags, double-quoted
//   attributes, five entities) and a capture is read in the worker next to a verdict, so a small
//   tokenizer we can bound and test beats a dependency whose limits we do not control.
// - Nothing here throws: anything unreadable gives null, and a verdict is never lost to a parse.
// - Redaction runs after the entities are decoded, because "&#49;23456" is a passcode too.
import { redactLogLine } from '../evidence.ts';
import { emailPatterns, scrubText, secretPatterns } from './substeps.ts';

/** [depth, class, id, name, text, [x, y, w, h] | null, flags "csepxkdf", package where it differs from the parent's, else ''] */
export type TreeNode = [depth: number, cls: string, id: string, name: string, text: string, bounds: [number, number, number, number] | null, flags: string, pkg: string];

export const MAX_TREE_NODES = 2000;
export const MAX_TREE_STRING = 120;
/** e2e's maxObservationBytes: a capture larger than this is cut, not kept whole. */
export const MAX_TREE_BYTES = 262_144;

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const SYSTEM_UI = 'com.android.systemui';
const TAG_NAME = /^[A-Za-z_][\w.$-]*/;
const ATTRIBUTE = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
const BOUNDS = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/;

/** One open element: whether it was dropped (its subtree goes with it), its package and its depth, for the next child. */
interface Open {
  dropped: boolean;
  pkg: string;
  depth: number;
}

export function screenTreeOf(xml: string, secrets: readonly (string | undefined)[]): { nodes: TreeNode[]; truncated: boolean } | null {
  try {
    // The email is the third secret (password, one-time passcode, email), as device-engine passes them.
    const patterns = [...secretPatterns(secrets), ...secrets.flatMap((secret) => (secret?.includes('@') ? emailPatterns(secret) : []))];
    const passcodes = secrets.filter((secret): secret is string => typeof secret === 'string' && /^\d{4,}$/.test(secret));
    const nodes: TreeNode[] = [];
    const stack: Open[] = [];
    let truncated = false;
    let full = false;
    let bytes = 2; // the outer []
    let elements = 0;

    // A string as it is kept: scrubbed, run through the log redaction, then capped.
    const keep = (value: string): string => {
      const safe = redactLogLine(scrubText(value, patterns));
      if (safe.length <= MAX_TREE_STRING) return safe;
      truncated = true;
      const cut = safe.slice(0, MAX_TREE_STRING);
      // Never end on half of a surrogate pair.
      return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
    };

    let at = 0;
    while (at < xml.length) {
      const open = xml.indexOf('<', at);
      if (open < 0) break;
      if (xml.startsWith('<!--', open)) {
        const end = xml.indexOf('-->', open + 4);
        if (end < 0) return null;
        at = end + 3;
        continue;
      }
      if (xml.startsWith('<?', open) || xml.startsWith('<!', open)) {
        const end = xml.indexOf('>', open);
        if (end < 0) return null;
        at = end + 1;
        continue;
      }
      if (xml[open + 1] === '/') {
        const end = xml.indexOf('>', open);
        if (end < 0 || stack.length === 0) return null;
        stack.pop();
        at = end + 1;
        continue;
      }

      // An opening tag: its end is the first '>' that is not inside a quoted attribute value.
      const name = TAG_NAME.exec(xml.slice(open + 1, open + 200))?.[0];
      if (name === undefined) return null;
      let end = open + 1 + name.length;
      let quoted = false;
      for (; end < xml.length; end += 1) {
        const char = xml[end];
        if (char === '"') quoted = !quoted;
        else if (char === '>' && !quoted) break;
      }
      if (end >= xml.length) return null;
      const selfClosing = xml[end - 1] === '/';
      const attributes = attributesOf(xml.slice(open + 1 + name.length, selfClosing ? end - 1 : end));
      at = end + 1;
      elements += 1;

      const parent = stack[stack.length - 1];
      const pkg = attributes.package ?? parent?.pkg ?? '';
      const dropped = parent?.dropped === true || attributes.displayed === 'false' || pkg === SYSTEM_UI;
      // The root element holds the screen, it is not a node on it: its children start at depth 0.
      const root = name === 'hierarchy';
      const depth = root ? -1 : parent === undefined ? 0 : parent.depth + 1;
      if (!selfClosing) stack.push({ dropped, pkg, depth });
      if (dropped || root || full) continue;

      const node = nodeOf(depth, attributes, name, parent?.pkg ?? '', keep);
      bytes += Buffer.byteLength(JSON.stringify(node)) + 1;
      if (nodes.length >= MAX_TREE_NODES || bytes > MAX_TREE_BYTES) {
        full = true;
        truncated = true;
        continue;
      }
      nodes.push(node);
    }
    if (elements === 0 || stack.length > 0) return null;

    blankPasscodeBoxes(nodes, passcodes);
    return { nodes, truncated };
  } catch {
    return null;
  }
}

/** The double-quoted attributes of a tag, entities decoded. */
function attributesOf(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const [, name, value] of source.matchAll(ATTRIBUTE)) attributes[name!] = decode(value!);
  return attributes;
}

/** The five entities and numeric references, in one pass so "&amp;lt;" stays "&lt;". */
function decode(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (match, decimal?: string, hex?: string, named?: string) => {
    if (named !== undefined) return ENTITIES[named]!;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

function nodeOf(depth: number, attributes: Record<string, string>, tag: string, parentPkg: string, keep: (value: string) => string): TreeNode {
  const cls = attributes.class ?? tag;
  const short = cls.slice(cls.lastIndexOf('.') + 1);
  const editable = isEditable(attributes, short);
  const password = attributes.password === 'true';
  const flags = [
    attributes.clickable === 'true' ? 'c' : '',
    attributes.scrollable === 'true' ? 's' : '',
    editable ? 'e' : '',
    password ? 'p' : '',
    attributes.selected === 'true' ? 'x' : '',
    attributes.checked === 'true' ? 'k' : '',
    attributes.enabled === 'false' ? 'd' : '',
    attributes.focused === 'true' ? 'f' : '',
  ].join('');
  const bounds = BOUNDS.exec(attributes.bounds ?? '');
  const [x1, y1, x2, y2] = bounds ? bounds.slice(1).map(Number) : [];
  const pkg = attributes.package ?? '';
  return [
    depth,
    keep(short),
    keep(attributes['resource-id'] ?? ''),
    // A field's value is what the user typed: the node keeps its place, not its content.
    editable || password ? '' : keep(attributes['content-desc'] ?? ''),
    editable || password ? '' : keep(attributes.text ?? ''),
    bounds ? [x1!, y1!, x2! - x1!, y2! - y1!] : null,
    flags,
    pkg !== parentPkg ? keep(pkg) : '',
  ];
}

/** The rule agent-device uses to read a field's value; here it decides which values to drop. */
function isEditable(attributes: Record<string, string>, shortClass: string): boolean {
  const lower = shortClass.toLowerCase();
  const inputType = Number(attributes['input-type']);
  return (
    attributes.editable === 'true' ||
    attributes.password === 'true' ||
    lower.includes('edittext') ||
    lower.includes('autocompletetextview') ||
    (Number.isInteger(inputType) && inputType % 16 >= 1 && inputType % 16 <= 4)
  );
}

/**
 * A passcode shown one digit per box, or one digit per content-desc: a run of single-digit values
 * whose digits hold it loses them all. A node with no text and no name (a wrapper around a box)
 * does not end the run, and neither does one node of a single character that is neither a letter
 * nor a digit (the "-" between two halves of boxes); two in a row do. The separator itself stays.
 */
function blankPasscodeBoxes(nodes: TreeNode[], passcodes: readonly string[]): void {
  if (passcodes.length === 0) return;
  const digitOf = (node: TreeNode) => (/^\d$/.test(node[4]) ? node[4] : /^\d$/.test(node[3]) ? node[3] : '');
  const isWrapper = (node: TreeNode) => node[3] === '' && node[4] === '';
  const isSeparator = (node: TreeNode) => (node[3] === '' || node[4] === '') && /^[^0-9A-Za-z]$/u.test(node[3] + node[4]);
  let from = 0;
  while (from < nodes.length) {
    if (digitOf(nodes[from]!) === '') {
      from += 1;
      continue;
    }
    const run: TreeNode[] = [];
    let to = from;
    let separated = false;
    while (to < nodes.length) {
      const node = nodes[to]!;
      if (digitOf(node) !== '') {
        run.push(node);
        separated = false;
      } else if (isSeparator(node) && !separated) separated = true;
      else if (!isWrapper(node)) break;
      to += 1;
    }
    const digits = run.map(digitOf).join('');
    if (passcodes.some((passcode) => digits.includes(passcode))) for (const node of run) { node[3] = ''; node[4] = ''; }
    from = to;
  }
}
