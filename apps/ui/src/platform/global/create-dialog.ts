// What the create dialog is asked to make on #/workspaces, and what it made. A project and a test are
// created through the API; a test group is held in the tab until its first test saves it (the API
// has no groups yet: a test's group is its settings.group).
import type { NewTestStep } from "../lib/api.ts";

export interface BoardRef {
  /** The Jira key, e.g. "APP". A new project's API name starts with it, which puts it on the board. */
  readonly key: string;
  readonly name: string;
}

export interface ProjectRef {
  readonly slug: string;
  readonly name: string;
  /** Null while the project is drafts only: a new test creates it in the API first, as "<KEY> <name>". */
  readonly apiId: string | null;
  /** The FAD app key, or null when the project isn't one app's: then the dialog asks which app. */
  readonly app: string | null;
}

export type CreateRequest =
  | { readonly kind: "project"; readonly board: BoardRef; readonly takenNames: ReadonlySet<string> }
  | { readonly kind: "group"; readonly board: BoardRef; readonly project: ProjectRef; readonly takenNames: ReadonlySet<string> }
  | { readonly kind: "test"; readonly board: BoardRef; readonly project: ProjectRef; readonly group: string };

export type CreateResult =
  | { readonly kind: "project"; readonly name: string }
  | { readonly kind: "group"; readonly board: string; readonly project: string; readonly name: string }
  | { readonly kind: "test"; readonly title: string; readonly testId: string };

/** The longest a step may be, and the most steps a test may have (the API's limits). */
export const MAX_STEP = 2000;
export const MAX_STEPS = 30;

/** The run page's seven step kinds (run-page/run/step-kind.ts), and what a new mobile test can use. */
export type StepKindKey = "ACT" | "ASSERT" | "LOGIN" | "FILES" | "SCREENSHOT" | "JAVASCRIPT" | "MICROPHONE";

export interface StepKindUse {
  readonly kind: StepKindKey;
  /** The API's step type, or null when a mobile test can't use the kind yet. */
  readonly api: NewTestStep["type"] | null;
  /** Why it can't be picked, when `api` is null. */
  readonly reason: string | null;
  /** Act and Verify need words; Login and Screenshot don't (the run fills in a default). */
  readonly needsText: boolean;
  readonly placeholder: string;
}

/**
 * In the run page's order. Plain-language mobile runs take act, assert, login and screenshot
 * (backend/src/runs/plain-language.ts); the other three are listed, off, so the menu matches the
 * run page and says why.
 */
export const STEP_KINDS: readonly StepKindUse[] = [
  { kind: "ACT", api: "act", reason: null, needsText: true, placeholder: "What the player does" },
  { kind: "ASSERT", api: "assert", reason: null, needsText: true, placeholder: "What they should see" },
  { kind: "LOGIN", api: "login", reason: null, needsText: false, placeholder: "Optional: how to log in (default: the test user)" },
  { kind: "FILES", api: null, reason: "Not in mobile runs yet", needsText: false, placeholder: "" },
  { kind: "SCREENSHOT", api: "screenshot", reason: null, needsText: false, placeholder: "Optional: what to capture" },
  { kind: "JAVASCRIPT", api: null, reason: "Web tests only", needsText: false, placeholder: "" },
  { kind: "MICROPHONE", api: null, reason: "Not in mobile runs yet", needsText: false, placeholder: "" },
];

export const stepKindUse = (kind: StepKindKey): StepKindUse => STEP_KINDS.find((entry) => entry.kind === kind) ?? STEP_KINDS[0]!;

/** One step being written: a box with its kind and its words. `id` keys the box, never sent. */
export interface DraftStep {
  readonly id: number;
  readonly kind: StepKindKey;
  readonly title: string;
}

/** The first step that is missing its words, or null. */
export function missingText(steps: readonly DraftStep[]): DraftStep | null {
  return steps.find((step) => stepKindUse(step.kind).needsText && !step.title.trim()) ?? null;
}

/** The steps as the API takes them. A Login or Screenshot with no words goes without a title. */
export function toApiSteps(steps: readonly DraftStep[]): NewTestStep[] {
  return steps.flatMap((step) => {
    const type = stepKindUse(step.kind).api;
    if (!type) return [];
    const title = step.title.trim();
    return [title ? { type, title } : { type }];
  });
}

/** A name compared for clashes: trimmed, lower-case. */
export const nameKey = (name: string) => name.trim().toLowerCase();
