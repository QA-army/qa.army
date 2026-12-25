// SPDX-License-Identifier: AGPL-3.0-only
// Turn 1 of a hunt round: the planner writes one charter per hunter. A charter is one e2e explore
// goal: one area, one persona, one sentence, naming its start route and the credential to sign in
// with. Later rounds see what earlier rounds covered and found, and aim at what no charter reached.
// When the model is unavailable or answers badly, a deterministic plan spreads the hunters over the
// entry points and personas, as the hosted planner does without context.
import { generateJson } from './models.mjs';

const MAX_CHARTER_CHARS = 600;

export const PLANNER_SYSTEM = `You are the lead of a QA bug hunt on a web app. You write charters for hunters who each run one exploratory testing session in a real browser.
A charter is one sentence that names one area, starts with "Sign in as credential <name>." when the area needs a signed-in user, then "Starting at <route>, ..." and says what to exercise and what to report. One charter covers one area, never the whole app.
Give each charter the persona whose posture is most likely to find new bugs there. Spread charters across different routes, journeys and personas. Overlap only where an area is large.
In later rounds, aim at routes, journeys and postures that earlier charters did not reach, and do not repeat a charter.
Answer with one JSON object and nothing else.`;

/**
 * @typedef {{ slug: string, persona: string, credential: string | null, startRoute: string, charter: string, source: 'model' | 'deterministic' }} Charter
 */

/**
 * @param {{
 *   targetUrl: string, scope: string,
 *   entryPoints: readonly { path: string, directions?: string }[],
 *   credentials: readonly { name: string, role?: string }[],
 *   personas: readonly import('./personas.mjs').HuntPersona[],
 *   count: number, round: number,
 *   history?: { charters: readonly Charter[], findings: readonly { title: string, path?: string }[] },
 * }} input
 */
export function buildPlannerPrompt(input) {
  const lines = [
    `App: ${input.targetUrl}`,
    `Area under test: ${input.scope.slice(0, 1500)}`,
    'Entry points:',
    ...input.entryPoints.map((e) => `- ${e.path}${e.directions ? `: ${e.directions.slice(0, 300)}` : ''}`),
    'Credentials (sign in with these names; never write a password):',
    ...(input.credentials.length > 0
      ? input.credentials.map((c) => `- ${c.name}${c.role ? ` (${c.role})` : ''}`)
      : ['- none: the app needs no sign-in']),
    'Personas:',
    ...input.personas.map((p) => `- ${p.id}: ${p.name}. ${p.charterShape}`),
    `Round: ${input.round}`,
  ];
  const history = input.history;
  if (history && history.charters.length > 0) {
    lines.push('Charters already run:');
    for (const c of history.charters.slice(-30)) lines.push(`- [${c.persona}] ${c.startRoute}: ${c.charter.slice(0, 160)}`);
  }
  if (history && history.findings.length > 0) {
    lines.push('Findings already reported (find NEW ones):');
    for (const f of history.findings.slice(-40)) lines.push(`- ${f.path ?? '/'}: ${f.title.slice(0, 120)}`);
  }
  lines.push(
    `Write exactly ${input.count} charters as {"charters":[{"slug":"short-kebab-id","persona":"<persona id>","credential":"<credential name or null>","startRoute":"/path","charter":"<one sentence>"}]}.`,
  );
  return lines.join('\n');
}

/**
 * Validates the model's charters against the hunt's personas, credentials and origin.
 * Drops what is unusable rather than failing the round.
 * @returns {Charter[]}
 */
export function validateCharters(raw, { personas, credentials, entryPoints, count, usedSlugs = new Set() }) {
  const personaIds = new Set(personas.map((p) => p.id));
  const credentialNames = new Set(credentials.map((c) => c.name));
  const list = Array.isArray(raw?.charters) ? raw.charters : [];
  /** @type {Charter[]} */
  const out = [];
  for (const item of list) {
    if (out.length >= count) break;
    const persona = personaIds.has(item?.persona) ? item.persona : personas[out.length % personas.length].id;
    const credential = credentialNames.has(item?.credential) ? item.credential : credentials.length > 0 ? credentials[0].name : null;
    const startRoute = normalizeRoute(item?.startRoute) ?? entryPoints[out.length % entryPoints.length]?.path ?? '/';
    let charter = String(item?.charter ?? '').replace(/\s+/g, ' ').trim();
    if (!charter) continue;
    charter = withCharterPrefix(charter, credential, startRoute);
    out.push({
      slug: uniqueSlug(item?.slug ?? `${persona}-${startRoute}`, usedSlugs),
      persona,
      credential,
      startRoute,
      charter: charter.slice(0, MAX_CHARTER_CHARS),
      source: 'model',
    });
  }
  return out;
}

/**
 * The plan without a model: hunters round-robin over entry points and personas, skipping
 * (entry, persona) pairs that earlier rounds ran.
 * @returns {Charter[]}
 */
export function deterministicCharters({ scope, entryPoints, credentials, personas, count, history, usedSlugs = new Set() }) {
  const ran = new Set((history?.charters ?? []).map((c) => `${c.startRoute}|${c.persona}`));
  const pairs = [];
  for (let p = 0; p < personas.length; p++) {
    for (let e = 0; e < entryPoints.length; e++) {
      pairs.push({ entry: entryPoints[(e + p) % entryPoints.length], persona: personas[p] });
    }
  }
  const fresh = pairs.filter(({ entry, persona }) => !ran.has(`${entry.path}|${persona.id}`));
  // Once every pair has run, start again where the last round stopped rather than at the top.
  const offset = (history?.charters ?? []).length % Math.max(1, pairs.length);
  const pool = fresh.length > 0 ? fresh : [...pairs.slice(offset), ...pairs.slice(0, offset)];
  const credential = credentials.length > 0 ? credentials[0].name : null;
  const area = scope.replace(/\s+/g, ' ').trim().slice(0, 220);
  /** @type {Charter[]} */
  const out = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    const { entry, persona } = pool[i % pool.length];
    const directions = entry.directions ? ` (${entry.directions.replace(/\s+/g, ' ').trim().slice(0, 200)})` : '';
    const body = `${persona.charterShape}, within this area: ${area}${directions}`;
    out.push({
      slug: uniqueSlug(`${persona.id}-${entry.path}`, usedSlugs),
      persona: persona.id,
      credential,
      startRoute: entry.path,
      charter: withCharterPrefix(body, credential, entry.path).slice(0, MAX_CHARTER_CHARS),
      source: 'deterministic',
    });
  }
  return out;
}

/** Plans one round: the model's charters, topped up deterministically to the requested count. */
export async function planCharters(input, { root, model, effort, generate, onUsage } = {}) {
  const usedSlugs = input.usedSlugs ?? new Set();
  let charters = [];
  if (model || generate) {
    try {
      const { value, usage } = await generateJson({
        root,
        spec: model,
        effort,
        system: PLANNER_SYSTEM,
        prompt: buildPlannerPrompt(input),
        generate,
      });
      onUsage?.(usage);
      charters = validateCharters(value, { ...input, usedSlugs });
    } catch (error) {
      input.onWarning?.(`planner model failed, using the deterministic plan: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (charters.length < input.count) {
    charters.push(...deterministicCharters({ ...input, count: input.count - charters.length, usedSlugs }));
  }
  return charters;
}

export function normalizeRoute(value) {
  const text = String(value ?? '').trim();
  if (!text.startsWith('/') || text.startsWith('//')) return null;
  if (/\s/.test(text) || text.length > 300) return null;
  return text;
}

function withCharterPrefix(charter, credential, startRoute) {
  let text = charter;
  if (!/starting at\s+\//i.test(text)) text = `Starting at ${startRoute}, ${lowerFirst(text)}`;
  if (credential && !/sign in as credential/i.test(text)) text = `Sign in as credential ${credential}. ${text}`;
  return text;
}

function lowerFirst(text) {
  return text.length > 0 ? text[0].toLowerCase() + text.slice(1) : text;
}

function uniqueSlug(raw, used) {
  const base =
    String(raw)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'charter';
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  used.add(slug);
  return slug;
}
