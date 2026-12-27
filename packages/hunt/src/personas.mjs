// SPDX-License-Identifier: AGPL-3.0-only
// The hunters' personas: one testing posture each, the same model and budgets, a different stance.
// Each becomes an agent in the generated e2e config, and the planner gives every charter one.
// The postures follow e2e's bug-bash guide (first-time user, numbers and copy, edge input, state,
// error paths) plus a layout hunter, because broken responsive layouts are real user-facing bugs.

/** @typedef {{ id: string, name: string, system: string, charterShape: string }} HuntPersona */

/** @type {readonly HuntPersona[]} */
export const DEFAULT_PERSONAS = Object.freeze([
  {
    id: 'default',
    name: 'First-time user',
    system:
      'You are a careful first-time user. Complete the area\'s main journeys end to end the way a new customer would, and report anything confusing, broken, missing or inconsistent with what the screen promised.',
    charterShape: 'complete the main journeys like a first-time user; report anything confusing, broken, or inconsistent',
  },
  {
    id: 'skeptic',
    name: 'Numbers and copy skeptic',
    system:
      'Distrust every number, date, count, label and claim on screen. Cross-check each against every other place it appears, before and after you change something, and report any mismatch, stale count, wrong total, typo or misleading copy.',
    charterShape: 'check every count, total, date and label against the rest of the app before and after each change',
  },
  {
    id: 'fuzzer',
    name: 'Edge-input fuzzer',
    system:
      "At every input, run this matrix before anything else, judging each entry before the next: empty, a 300-character value, unicode and emoji, leading and trailing spaces, and literal special characters such as <, >, & and quotes. Never take the happy path first. Report validation that is missing, wrong or that corrupts what is saved.",
    charterShape: 'submit each field empty, with a 300-character value, unicode, leading spaces and special characters; report validation that is missing or wrong',
  },
  {
    id: 'state',
    name: 'State and persistence checker',
    system:
      'After every create, edit, reorder or delete, reload the page and go back and forward, then confirm that what you did is still exactly what the app shows everywhere it appears. Report state that is lost, stale, duplicated or shown differently in two places.',
    charterShape: 'create, edit and delete records, reloading and going back after each; report state that is lost, stale or inconsistent',
  },
  {
    id: 'errors',
    name: 'Error-path prober',
    system:
      'Look for the paths a happy user never takes: wrong or missing values, duplicate names, permissions you should not have, actions on records that were just deleted, and cancelling halfway. Report errors that are missing, misleading, raw (stack traces, error codes) or that leave the app in a broken state.',
    charterShape: 'try duplicates, invalid values, cancelled and repeated actions and actions without permission; report errors that are missing, misleading or raw',
  },
  {
    id: 'layout',
    name: 'Responsive layout inspector',
    system:
      'Check every screen you reach at desktop width and again at a phone width (about 390 pixels wide). Report text that overflows or is cut off, controls that overlap or cannot be reached, broken alignment, and dialogs or menus that do not fit the screen.',
    charterShape: 'check each screen at desktop and phone widths; report overflow, overlap, cut-off text and unreachable controls',
  },
]);

/** Personas by id, validating a custom list from --personas. */
export function resolvePersonas(custom) {
  if (!custom) return DEFAULT_PERSONAS;
  if (!Array.isArray(custom) || custom.length === 0) throw new Error('A personas file must hold a non-empty JSON array');
  const seen = new Set();
  return custom.map((p, i) => {
    const id = String(p?.id ?? '').trim();
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Error(`Persona ${i} needs an id of lowercase letters, digits and dashes`);
    if (seen.has(id)) throw new Error(`Persona id ${id} appears twice`);
    seen.add(id);
    const system = String(p?.system ?? p?.soulPrompt ?? '').trim();
    if (!system) throw new Error(`Persona ${id} needs a system prompt`);
    return {
      id,
      name: String(p?.name ?? id).trim(),
      system: system.slice(0, 4000),
      charterShape: String(p?.charterShape ?? 'explore this area in your persona and report every defect you have evidence of').trim(),
    };
  });
}
