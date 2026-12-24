// SPDX-License-Identifier: MIT
// planPrCheck: the PR check's planning activity. One Hermes Soldier (hermes/plan-pr-check.py over the
// reviewed hermes/harness.py and SOUL.md) reads the exact diff, the Project's authorized saved Tests
// and approved Memory, with the pinned qa-army-test-writing skill preloaded by Hermes, and proposes the
// check's Regression selection and change-specific Dynamic coverage. This activity validates that
// proposal deterministically against the same inputs and persists an accepted plan once, keyed by
// verification and attempt, so a retry or a worker restart returns the same plan without a second
// model call. The model call stays inside the activity (docs.temporal.io/activity-definition); the
// parent prCheckWorkflow receives only the accepted plan.
//
// Rules the validator enforces:
// - Scope: every cited or reused Test belongs to the Project's authorized list, at its current revision,
//   and every named Test Account is one those Tests already use.
// - Regression items are enabled Tests; cited Steps exist in the cited revision.
// - At most PR_CHECK_MAX_TESTS items (Regression plus Dynamic) per check.
// - Every Dynamic item names behavior, actor, starting state, test data with a setup owner, action,
//   observable outcome, distinguishing evidence and the changed file it exercises.
// - Authored Steps are runnable on the Web lane (act, assert, screenshot), unconditional, stay on the
//   preview origin (no absolute URLs), and include an assertion.
// - A customer-behavior change with no Dynamic item is INCOMPLETE, never accepted.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrCheckExploreGoal, PrCheckPlannerSkipped, PrCheckTest } from './pr-check.ts';
import type { DynamicSubject } from './dynamic-validation.ts';

/** pr-check.ts PR_CHECK_MAX_TESTS (75), repeated so this activity never loads workflow code. */
const PR_CHECK_MAX_TESTS = 75;

/** One Step of an authorized saved Test, as the Test API returns it. */
export interface AuthorizedStep {
  id: string;
  position: number;
  type: string;
  instruction: string | null;
  enabled: boolean;
  verification?: { expectation: string; timeout_ms?: number; checks?: unknown[] };
  accountId?: string;
}

/** One of the Project's authorized saved Tests at its current revision. */
export interface AuthorizedTest {
  testId: string;
  /** The Test's revision: updatedAt, as in the reference store (PrCheckTest.revision). */
  revision: string;
  version?: number;
  name: string;
  description: string | null;
  enabled: boolean;
  groupId: string | null;
  steps: AuthorizedStep[];
}

/** An approved Project Memory reference the Soldier may read. */
export interface MemoryRef {
  id: string;
  revision: string;
  title: string;
  body: string;
}

export interface PlanPrCheckInput {
  teamId: string;
  projectId: string;
  repo: string;
  prNumber: number;
  baseSha: string;
  headSha: string;
  verificationId: string;
  attempt: number;
  /** The exact change: its changed files and unified diff at base..head. */
  diff: { files: string[]; unified: string };
  tests: AuthorizedTest[];
  memory: MemoryRef[];
  /** The pinned skill: its name and the QA-army/skills revision to load. */
  skill: { name: string; revision: string };
  maxItems?: number;
}

export type PlanStepType = 'act' | 'assert' | 'screenshot';

export interface PlanStep {
  type: PlanStepType;
  instruction: string;
  reusedFrom?: { testId: string; stepId: string };
  verification?: { expectation: string; timeout_ms?: number };
}

export interface TestDataNeed {
  name: string;
  state: string;
  setup: { owner: string; how: string };
}

export const PR_CHECK_MAX_EXPLORE_GOALS = 3;

export interface ExploreGoalSpec {
  goal: string;
  startRoute?: string;
  acceptanceCriteria: string[];
  maxSteps?: number;
  mode?: 'read-only' | 'guarded';
}

export interface DynamicItem {
  mode: 'author' | 'cite' | 'explore';
  behavior: string;
  actor: string;
  startingState: string;
  testData: TestDataNeed[];
  action: string;
  expectedOutcome: string;
  distinguishingEvidence: string;
  changeEvidence: { file: string; why: string }[];
  /** mode cite: an existing Test covers the change exactly. */
  cite?: { testId: string; revision: string; stepId: string };
  /** mode author: the Dynamic Test to save and run. */
  test?: { name: string; description: string; steps: PlanStep[] };
  /** mode author: index in test.steps of the distinguishing assert (passes on head, fails on base); differential acceptance judges this Step. */
  distinguishingStep?: number;
  /** mode explore: bounded goal-directed `e2e explore` charter executed against the live preview. */
  explore?: ExploreGoalSpec;
}

export interface RegressionItem {
  testId: string;
  revision: string;
  why: string;
  assertion?: { stepId: string };
}

/** What the Soldier submitted (submitPrCheckPlan). Untrusted until validated. */
export interface PlanProposal {
  classification: 'customer-behavior' | 'internal' | 'docs-tooling';
  regression: RegressionItem[];
  dynamic: DynamicItem[];
  limitations: string[];
  reasoning: string;
}

export interface SkillReceipt {
  name: string;
  /** The QA-army/skills commit the blob was read from. */
  revision: string;
  /** Git blob ID of SKILL.md at that revision. */
  blob: string;
  /** sha256 of SKILL.md as pinned and as Hermes loaded it; they must match. */
  sha256: string;
  loadedSha256: string;
  loader: string;
  promptSha256: string;
}

export interface SoldierReceipt {
  identity: string;
  hermesRevision: string;
  soulSha256: string;
  model: string;
  provider: string;
  usage: { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; api_calls: number; estimatedCostUsd: number | null };
  costUsd: number;
  toolCalls: { tool: string; arguments: string }[];
  finalResponse: string;
  startedAt: string;
  finishedAt: string;
}

export type PlanState = 'ACCEPTED' | 'INCOMPLETE' | 'REJECTED';

export interface PrCheckPlan {
  version: 1;
  key: { verificationId: string; attempt: number; repo: string; prNumber: number; headSha: string; baseSha: string; projectId: string };
  state: PlanState;
  issues: string[];
  /** sha256 of the canonical proposal and inputs it was validated against. */
  planDigest: string;
  inputDigest: string;
  skill: SkillReceipt;
  soldier: SoldierReceipt;
  proposal: PlanProposal | null;
  /** Saved Tests the parent can start now: Regression, and Dynamic items that cite an exact Test. */
  tests: PrCheckTest[];
  /** Dynamic Tests to save (admission) before the parent starts them as coverage 'dynamic'. */
  /** Authored Dynamic Tests to save; distinguishingAssertion is the Step the differential run judges. */
  toAuthor: { name: string; description: string; steps: PlanStep[]; distinguishingAssertion: string }[];
  /** Bounded goal-directed `e2e explore` charters for Dynamic PR checks (0..3). */
  exploreGoals?: PrCheckExploreGoal[];
  /** Set when the planner determines no UI behavior changed (e.g. internal or docs-tooling PR). */
  plannerSkipped?: PrCheckPlannerSkipped;
  /** Cited Dynamic Tests and the assertion the differential run judges (dynamic-validation.ts). Saved authored Tests are added by whoever saves them. */
  dynamicSubjects: DynamicSubject[];
}

/** Where accepted plans live: once written, a plan is returned as is. */
export interface PlanStore {
  get(verificationId: string, attempt: number): Promise<PrCheckPlan | null>;
  /** Writes the plan unless one exists; returns whichever plan is stored. */
  putIfAbsent(plan: PrCheckPlan): Promise<PrCheckPlan>;
}

export function createFilePlanStore(dir: string): PlanStore {
  const path = (v: string, a: number) => join(dir, `${encodeURIComponent(v)}.${a}.plan.json`);
  const get = async (v: string, a: number) => {
    try { return JSON.parse(await readFile(path(v, a), 'utf8')) as PrCheckPlan; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  };
  return {
    get,
    async putIfAbsent(plan) {
      await mkdir(dir, { recursive: true });
      try {
        await writeFile(path(plan.key.verificationId, plan.key.attempt), JSON.stringify(plan, null, 2), { flag: 'wx' });
        return plan;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        return (await get(plan.key.verificationId, plan.key.attempt))!;
      }
    },
  };
}

/** The Hermes runtime the activity spawns: a pinned checkout and its Python, the model, the skills repo. */
export interface HermesRuntime {
  python: string;
  hermesRoot: string;
  /** hermes/plan-pr-check.py */
  harness: string;
  soulSha256: string;
  model: string;
  provider: string;
  baseUrl?: string;
  /** A checkout of QA-army/skills holding the pinned revision. */
  skillsRepo: string;
  /** Read-only checkouts by repository (owner/name) that hold PR heads; the Soldier reads source at the exact head. */
  sourceRepos?: Record<string, string>;
  /** Hostname suffixes the Soldier may resolve (the model endpoint). Empty: no restriction. */
  allowedHostSuffixes?: string[];
  /** Environment for the child: the AWS credential chain selector only (e.g. HOME, AWS_PROFILE, AWS_REGION). */
  env?: Record<string, string>;
  /** USD per million input and output tokens, for the plan receipt's cost line. */
  pricePerMTok?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  budgetSeconds?: number;
}

/** The founder's planning contract (CLAUDE-12H-REFERENCE-LAUNCH.md, "The contract every increment uses"), then this projection's rules. */
export const PLANNING_POLICY = [
  'Equip every hosted Hermes Soldier with the real `qa-army-test-writing` skill. For every change, Hermes authors a change-specific Test proposal that identifies the affected behavior, actor, starting state, authorized test data, action, observable expected outcome and evidence that would distinguish a pass from a failure. Match authorized saved Tests and reuse verified Steps. If an existing Test covers the change exactly, cite its revision and assertion and execute it on the new head; otherwise author and execute the missing Dynamic Test. For docs, tooling or internal changes, test the affected installation, release or observable contract. Surface missing access or coverage explicitly. An empty Dynamic result on a customer-behavior change is an incomplete check. Retain useful regression coverage with its provenance, within the Workspace\'s Test allowance.',
  '',
  'Projection rules:',
  '- Regression: select only enabled saved Tests from the assignment whose journey the change can plausibly break; give the revision exactly as listed and why. Prefer few, relevant Tests over many.',
  '- Dynamic: classify the change. For customer-behavior changes prefer mode "explore" (0..3 bounded verification goals + observable acceptanceCriteria) so `e2e explore` observes the live preview DOM, scroll/layout, and seeded state before generating exact repro steps. Use mode "cite" when an existing saved Test already asserts the changed behavior; reserve mode "author" for static deterministic checks.',
  '- When a PR changes only internal/non-UI code or docs/tooling with no customer-facing UI effect, set classification to "internal" or "docs-tooling" and leave dynamic empty.',
  '- For mode "explore", provide a clear goal, optional relative startRoute (starting with "/"), and concrete observable acceptanceCriteria; never author click-by-click steps guessing unseen layouts, scroll positions, or seeded records.',
  '- Authored Steps (mode "author") use only act, assert and screenshot, one action or assertion each, describing visible controls, never selectors. Include at least one assert Step whose expected value would differ between the base and the head, and set distinguishingStep to its index in steps: the check runs the Test on the head and the base and accepts it only when that Step passes on the head and fails on the base. A login Step cannot run on this lane: put sign-in in startingState and testData with who sets it up and how.',
  '- The distinguishing assert must hold under the lane\'s default conditions (a fresh Chromium profile with default permissions, no browser overrides). A conditional assertion ("if X, verify Y") that also passes on the base does not distinguish anything. When a changed branch cannot be reached on the lane, assert another observable effect of the same change that can, and name the unreachable branch in limitations.',
  '- When you reuse a saved Step, copy its instruction and set reusedFrom to its Test and Step IDs.',
  '- Never invent test data (a placeholder token, ID or URL) to reach a state that needs a real record. Name the real record, the state it needs, and who creates it with which operation. When the changed page opens only from a real link you do not have, cover what is reachable without it and name the rest in limitations.',
  '- Steps are unconditional. Do not write "if X is visible, do Y"; the starting state guarantees what the Test needs, and a missing prerequisite is a setup failure, not a skipped Step.',
  '- testData: name each record or value and the state it needs; setup.owner says who creates it (the Test, a setup step, or a named operator) and setup.how says how. Never include passwords, tokens or signed URLs.',
  '- changeEvidence: name the changed file(s) and the changed lines\' effect the Dynamic item exercises.',
  '- Put remaining risks, missing access and anything the runner cannot establish in limitations.',
  '',
  'Before submitting, check every authored assert Step: (1) on the head, under the lane\'s default conditions, it passes; (2) on the base, under the same conditions, it fails. If you wrote a limitation saying the asserted state may not occur on this lane, that assert fails check (1): replace it with an observable effect of the change that does occur, and keep the unreachable branch as a limitation.',
].join('\n');

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** JSON with sorted keys, for digests that do not depend on property order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const RUNNABLE = new Set<string>(['act', 'assert', 'screenshot']);
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
const ABSOLUTE_URL = /\bhttps?:\/\//i;
const CONDITIONAL = /^\s*(if|when|unless|in case)\b/i;
const VAGUE = /^\s*(verify|check|ensure)\s+(it|that it|everything|the page)\s+(works|is fine|loads)\.?\s*$/i;

/**
 * A route segment or query value that stands in for a real token or ID: a template ([token], {id}, <id>, :id) or a
 * filler word. hermes/plan-pr-check.py holds the same rule. A deliberately invalid value ("/share/invalid") is allowed.
 */
const STAND_IN_SEGMENT = /^(?:\[.+\]|\{.+\}|\$\{.+\}|<.+>|:[a-z_]\w*|placeholder|(?:your|sample|example|dummy|fake|mock|placeholder)(?:[-_][a-z0-9]+)*[-_]?(?:token|id|slug|uuid|key)(?:[-_]?\d+)?|test[-_]?token(?:[-_]?\d+)?|x{3,})$/i;
/** An act Step that opens a route. Others may name one as text: "Click the row labelled /projects/:id". */
const OPENS_ROUTE = /^\s*(?:open|navigate|go|visit|load|browse)\b/i;

/** The first path in the text with a stand-in segment. Opening it shows an error page, which is no finding about the change. */
export function standInRoute(value: string): string | undefined {
  return (value.slice(0, 2000).match(/(?:^|(?<=[\s'"`(]))\/[^\s'"`)]+/g) ?? []).find((path) =>
    path.replace(/%5B/gi, '[').replace(/%5D/gi, ']').replace(/%7B/gi, '{').replace(/%7D/gi, '}')
      .split(/[/?#&=]/).some((part) => STAND_IN_SEGMENT.test(part.replace(/[.,;:]+$/, ''))));
}

/** Validates a proposal against the plan's own inputs. Returns the state and every issue found. */
export function validatePlan(input: PlanPrCheckInput, proposal: PlanProposal | null): { state: PlanState; issues: string[] } {
  const issues: string[] = [];
  const reject = (m: string) => issues.push(`REJECT: ${m}`);
  const incomplete = (m: string) => issues.push(`INCOMPLETE: ${m}`);
  if (!proposal || typeof proposal !== 'object') return { state: 'REJECTED', issues: ['REJECT: the Soldier submitted no plan'] };
  const tests = new Map(input.tests.map((t) => [t.testId, t]));
  const limit = Math.min(input.maxItems ?? PR_CHECK_MAX_TESTS, PR_CHECK_MAX_TESTS);
  const changed = new Set(input.diff.files);
  const regression = Array.isArray(proposal.regression) ? proposal.regression : [];
  const dynamic = Array.isArray(proposal.dynamic) ? proposal.dynamic : [];
  if (!['customer-behavior', 'internal', 'docs-tooling'].includes(proposal.classification)) reject('classification is missing');
  if (regression.length + dynamic.length > limit) reject(`${regression.length + dynamic.length} items exceed the limit of ${limit}`);
  if (!text(proposal.reasoning)) reject('reasoning is missing');

  const seen = new Set<string>();
  regression.forEach((r, i) => {
    const t = tests.get(r?.testId);
    if (!t) return reject(`regression[${i}] ${r?.testId} is not an authorized Test of ${input.projectId}`);
    if (seen.has(t.testId)) reject(`regression[${i}] ${t.testId} is selected twice`);
    seen.add(t.testId);
    if (r.revision !== t.revision) reject(`regression[${i}] ${t.testId} revision ${r.revision} is not its current revision ${t.revision}`);
    if (!t.enabled) reject(`regression[${i}] ${t.testId} is disabled`);
    if (!text(r.why)) reject(`regression[${i}] ${t.testId} has no reason`);
    if (r.assertion && !t.steps.some((s) => s.id === r.assertion!.stepId)) reject(`regression[${i}] step ${r.assertion.stepId} is not in ${t.testId}`);
  });

  dynamic.forEach((d, i) => {
    const at = `dynamic[${i}]`;
    for (const k of ['behavior', 'actor', 'startingState', 'action', 'expectedOutcome', 'distinguishingEvidence'] as const) {
      if (!text(d?.[k])) reject(`${at} names no ${k}`);
    }
    if (!Array.isArray(d?.testData)) reject(`${at} names no test data`);
    else d.testData.forEach((td, j) => {
      if (!text(td?.name) || !text(td?.state)) reject(`${at}.testData[${j}] needs a name and state`);
      if (!text(td?.setup?.owner) || !text(td?.setup?.how)) reject(`${at}.testData[${j}] ${td?.name ?? ''} has no setup owner and method`);
    });
    if (!Array.isArray(d?.changeEvidence) || d.changeEvidence.length === 0) reject(`${at} cites no changed file`);
    else d.changeEvidence.forEach((c) => { if (!changed.has(c?.file)) reject(`${at} cites ${c?.file}, which this diff does not change`); });
    if (d?.mode === 'cite') {
      const t = d.cite && tests.get(d.cite.testId);
      if (!t) return reject(`${at} cites a Test outside ${input.projectId}`);
      if (d.cite!.revision !== t.revision) reject(`${at} cites ${t.testId} at ${d.cite!.revision}, not its current revision ${t.revision}`);
      const step = t.steps.find((s) => s.id === d.cite!.stepId);
      if (!step) reject(`${at} cites step ${d.cite!.stepId}, which ${t.testId} does not have`);
      else if (step.type !== 'assert' && !step.verification) reject(`${at} cites step ${step.id}, which asserts nothing`);
      if (!t.enabled) reject(`${at} cites disabled Test ${t.testId}`);
    } else if (d?.mode === 'author') {
      const steps = d.test?.steps ?? [];
      if (!text(d.test?.name) || !text(d.test?.description)) reject(`${at} authored Test needs a name and description`);
      if (steps.length < 2) reject(`${at} authored Test has fewer than 2 Steps`);
      steps.forEach((s, j) => {
        if (!RUNNABLE.has(s?.type)) reject(`${at}.steps[${j}] type ${s?.type} does not run on the Web lane`);
        if (!text(s?.instruction)) reject(`${at}.steps[${j}] has no instruction`);
        else if (VAGUE.test(s.instruction)) reject(`${at}.steps[${j}] "${s.instruction}" is not an observable assertion`);
        else if (ABSOLUTE_URL.test(s.instruction)) reject(`${at}.steps[${j}] names an absolute URL; the Run starts on the PR preview origin, so use a path on it`);
        else if (CONDITIONAL.test(s.instruction)) reject(`${at}.steps[${j}] is conditional ("${s.instruction.slice(0, 60)}…"); Steps run unconditionally`);
        if (s?.reusedFrom) {
          const src = tests.get(s.reusedFrom.testId);
          if (!src || !src.steps.some((x) => x.id === s.reusedFrom!.stepId)) reject(`${at}.steps[${j}] reuses ${s.reusedFrom.testId}/${s.reusedFrom.stepId}, which is not an authorized Step`);
        }
      });
      steps.forEach((s, j) => {
        const path = s?.type === 'act' && text(s.instruction) && OPENS_ROUTE.test(s.instruction) ? standInRoute(s.instruction) : undefined;
        if (path) reject(`${at}.steps[${j}] opens ${path}, which names no real record`);
      });
      if (!steps.some((s) => s?.type === 'assert')) reject(`${at} authored Test asserts nothing`);
      const k = d.distinguishingStep;
      if (!Number.isInteger(k) || k! < 0 || k! >= steps.length || steps[k!]?.type !== 'assert') reject(`${at} distinguishingStep must index an assert Step of the authored Test`);
    } else if (d?.mode === 'explore') {
      const ex = d.explore;
      if (!ex || !text(ex.goal)) {
        reject(`${at} explore item needs a non-empty goal`);
      } else {
        if (ex.goal.trim().length > 2000) reject(`${at} explore goal exceeds 2000 characters`);
        if (ex.startRoute !== undefined) {
          if (!text(ex.startRoute) || ABSOLUTE_URL.test(ex.startRoute) || !ex.startRoute.trim().startsWith('/')) {
            reject(`${at} explore startRoute must be a relative path starting with /`);
          } else if (standInRoute(ex.startRoute.trim())) {
            reject(`${at} explore startRoute ${ex.startRoute.trim()} names no real record`);
          }
        }
        if (!Array.isArray(ex.acceptanceCriteria) || ex.acceptanceCriteria.length === 0 || ex.acceptanceCriteria.some((c) => !text(c))) {
          reject(`${at} explore item needs at least one non-empty acceptance criterion`);
        }
        if (ex.maxSteps !== undefined && (!Number.isInteger(ex.maxSteps) || ex.maxSteps < 1 || ex.maxSteps > 20)) {
          reject(`${at} explore maxSteps must be an integer between 1 and 20`);
        }
        if (ex.mode !== undefined && ex.mode !== 'read-only' && ex.mode !== 'guarded') {
          reject(`${at} explore mode must be read-only or guarded`);
        }
      }
    } else reject(`${at} mode must be author, cite, or explore`);
  });

  if (dynamic.filter((d) => d?.mode === 'explore').length > PR_CHECK_MAX_EXPLORE_GOALS) {
    reject(`at most ${PR_CHECK_MAX_EXPLORE_GOALS} explore items are allowed per PR check`);
  }

  // Scope of named Test Accounts: only accounts the Project's authorized Tests already use.
  const accounts = new Set(input.tests.flatMap((t) => t.steps.map((st) => st.accountId).filter(Boolean)));
  for (const id of JSON.stringify(dynamic).match(/tac_[a-f0-9]{32}/g) ?? []) {
    if (!accounts.has(id)) reject(`Dynamic coverage names Test Account ${id}, which no authorized Test of ${input.projectId} uses`);
  }
  if (proposal.classification === 'customer-behavior' && dynamic.length === 0) {
    incomplete('a customer-behavior change has no Dynamic coverage');
  }
  const state: PlanState = issues.some((m) => m.startsWith('REJECT')) ? 'REJECTED' : issues.length ? 'INCOMPLETE' : 'ACCEPTED';
  return { state, issues };
}

function git(repo: string, args: string[]): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn('git', ['-C', repo, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    child.stdout.on('data', (c) => out.push(c));
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done(Buffer.concat(out)) : fail(new Error(`git ${args[0]} failed`))));
  });
}

interface HermesResult {
  proposal: PlanProposal | null;
  skill: { name: string; loader: string; rawSha256: string; promptSha256: string };
  model: string;
  provider: string;
  usage: SoldierReceipt['usage'];
  toolCalls: { tool: string; arguments: string }[];
  completed: boolean;
  finalResponse: string;
}

function runHermes(rt: HermesRuntime, job: unknown, signal?: AbortSignal): Promise<HermesResult> {
  return new Promise((done, fail) => {
    const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', ...(rt.env ?? {}) };
    const child = spawn(rt.python, ['-I', '-B', rt.harness], { env, stdio: ['pipe', 'ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    const chunks: Buffer[] = [];
    let size = 0;
    let err = '';
    child.stdio[3]!.on('data', (c: Buffer) => { size += c.length; if (size > 1_048_576) child.kill('SIGKILL'); else chunks.push(c); });
    child.stderr!.on('data', (c: Buffer) => { err = (err + c.toString()).slice(-2000); });
    child.on('error', () => fail(new Error('Hermes planning process unavailable')));
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(`Hermes planning process failed (${code}): ${err.split('\n').filter(Boolean).slice(-3).join(' | ')}`));
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(new Error('Hermes planning result unavailable')); }
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(JSON.stringify(job));
  });
}

export interface PlanPrCheckDeps {
  store: PlanStore;
  hermes: HermesRuntime;
  now?: () => Date;
}

export function createPlanPrCheckActivity(deps: PlanPrCheckDeps) {
  const now = deps.now ?? (() => new Date());
  return {
    async planPrCheck(input: PlanPrCheckInput): Promise<PrCheckPlan> {
      const stored = await deps.store.get(input.verificationId, input.attempt);
      if (stored) {
        if (stored.key.headSha !== input.headSha) throw new Error('A different head already holds this verification attempt');
        return stored;
      }
      const rt = deps.hermes;
      const [revision, blob, content, hermesRevision] = await Promise.all([
        git(rt.skillsRepo, ['rev-parse', '--verify', `${input.skill.revision}^{commit}`]).then((b) => b.toString().trim()),
        git(rt.skillsRepo, ['rev-parse', `${input.skill.revision}:skills/${input.skill.name}/SKILL.md`]).then((b) => b.toString().trim()),
        git(rt.skillsRepo, ['show', `${input.skill.revision}:skills/${input.skill.name}/SKILL.md`]),
        git(rt.hermesRoot, ['rev-parse', 'HEAD']).then((b) => b.toString().trim()),
      ]);
      const sourceRoot = rt.sourceRepos?.[input.repo];
      const headPresent = sourceRoot ? await git(sourceRoot, ['cat-file', '-e', `${input.headSha}^{commit}`]).then(() => true, () => false) : false;
      const planId = `pln_${sha256(`${input.verificationId}/${input.attempt}`).slice(0, 32)}`;
      const inputDigest = sha256(canonical({ ...input, skill: { ...input.skill, revision } }));
      const startedAt = now().toISOString();
      const result = await runHermes(rt, {
        planId, repo: input.repo, prNumber: input.prNumber, baseSha: input.baseSha, headSha: input.headSha,
        changedFiles: input.diff.files, diff: input.diff.unified, tests: input.tests, memory: input.memory,
        sourceRoot: headPresent ? sourceRoot : null,
        maxItems: Math.min(input.maxItems ?? PR_CHECK_MAX_TESTS, PR_CHECK_MAX_TESTS),
        skill: { name: input.skill.name, content: content.toString('utf8') },
        hermesRoot: rt.hermesRoot, soulSha256: rt.soulSha256, model: rt.model, provider: rt.provider, baseUrl: rt.baseUrl,
        allowedHostSuffixes: rt.allowedHostSuffixes ?? [], policy: PLANNING_POLICY, budgetSeconds: rt.budgetSeconds ?? 240,
      });
      const finishedAt = now().toISOString();
      const pinnedSha = sha256(content);
      const skill: SkillReceipt = { name: result.skill.name, revision, blob, sha256: pinnedSha, loadedSha256: result.skill.rawSha256, loader: result.skill.loader, promptSha256: result.skill.promptSha256 };
      const p = rt.pricePerMTok ?? { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
      const u = result.usage;
      const costUsd = Number(((u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_tokens * (p.cacheRead ?? p.input) + u.cache_write_tokens * (p.cacheWrite ?? p.input)) / 1e6).toFixed(4));
      const { state, issues } = validatePlan(input, result.proposal);
      if (skill.loadedSha256 !== skill.sha256) issues.unshift('REJECT: the skill Hermes loaded differs from the pinned SKILL.md');
      if (!result.completed) issues.push('INCOMPLETE: the Soldier conversation did not complete');
      const finalState: PlanState = issues.some((m) => m.startsWith('REJECT')) ? 'REJECTED' : issues.length ? 'INCOMPLETE' : state;
      const proposal = result.proposal;
      const exploreGoals: PrCheckExploreGoal[] = finalState === 'ACCEPTED' && proposal
        ? proposal.dynamic
            .filter((d) => d.mode === 'explore' && d.explore)
            .map((d, idx) => ({
              id: `exp-${sha256(`${planId}:${idx}:${d.explore!.goal}`).slice(0, 16)}`,
              goal: d.explore!.goal.trim(),
              ...(d.explore!.startRoute ? { startRoute: d.explore!.startRoute.trim() } : {}),
              acceptanceCriteria: d.explore!.acceptanceCriteria.map((c) => c.trim()),
              ...(d.explore!.maxSteps !== undefined ? { maxSteps: d.explore!.maxSteps } : {}),
              mode: d.explore!.mode ?? 'read-only',
              changeEvidence: d.changeEvidence,
            }))
        : [];
      const plannerSkipped: PrCheckPlannerSkipped | undefined = finalState === 'ACCEPTED' && proposal
        && proposal.classification !== 'customer-behavior'
        && proposal.dynamic.length === 0
        ? { reason: `${proposal.classification}: ${proposal.reasoning.trim().slice(0, 240)}` }
        : undefined;
      const plan: PrCheckPlan = {
        version: 1,
        key: { verificationId: input.verificationId, attempt: input.attempt, repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, baseSha: input.baseSha, projectId: input.projectId },
        state: finalState,
        issues,
        planDigest: sha256(canonical({ inputDigest, proposal, skill: skill.sha256 })),
        inputDigest,
        skill,
        soldier: { identity: `hermes-soldier/${planId}`, hermesRevision, soulSha256: rt.soulSha256, model: result.model, provider: result.provider, usage: u, costUsd, toolCalls: result.toolCalls, finalResponse: result.finalResponse, startedAt, finishedAt },
        proposal,
        tests: finalState === 'ACCEPTED' && proposal ? [
          ...proposal.regression.map((r): PrCheckTest => ({ testId: r.testId, revision: r.revision, coverage: 'regression' })),
          ...proposal.dynamic.filter((d) => d.mode === 'cite').map((d): PrCheckTest => ({ testId: d.cite!.testId, revision: d.cite!.revision, coverage: 'dynamic' })),
        ] : [],
        toAuthor: finalState === 'ACCEPTED' && proposal ? proposal.dynamic.filter((d) => d.mode === 'author').map((d) => ({ ...d.test!, distinguishingAssertion: d.test!.steps[d.distinguishingStep!]!.instruction })) : [],
        ...(exploreGoals.length > 0 ? { exploreGoals } : {}),
        ...(plannerSkipped ? { plannerSkipped } : {}),
        dynamicSubjects: finalState === 'ACCEPTED' && proposal ? proposal.dynamic.filter((d) => d.mode === 'cite').map((d): DynamicSubject => ({
          testId: d.cite!.testId, revision: d.cite!.revision,
          // The Run reports a Step by its instruction; a verification-only Step by its expectation.
          assertion: ((st) => st.instruction ?? st.verification?.expectation ?? st.id)(input.tests.find((t) => t.testId === d.cite!.testId)!.steps.find((st) => st.id === d.cite!.stepId)!),
        })) : [],
      };
      // Only an accepted plan is final for this attempt; an incomplete or rejected one is returned for the parent to report.
      return finalState === 'ACCEPTED' ? deps.store.putIfAbsent(plan) : plan;
    },
  };
}

export type PlanPrCheckActivities = ReturnType<typeof createPlanPrCheckActivity>;
