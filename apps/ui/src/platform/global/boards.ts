// The labels and squares of #/workspaces' live tests: every board, project and test comes from the
// API (GET /v1/x/global, shaped by global-view.ts), and each square is a test's latest real run with
// the status the API stamped on it. Data and labels only, so tsc checks it; the components just render it.
import { formatDate, isTerminalStatus } from "../../run-page/run/run-detail-model.ts";
import type { Latest, LiveTest, RunStatusView } from "./global-view.ts";
import { TARGET_AVAILABILITY, TARGET_LABEL, TONE_OF, envLabel, type Env, type RunStatus, type Target } from "./model.ts";

export { LATEST_LOADING, type BoardGroup, type BoardProject, type Latest, type LiveTest } from "./global-view.ts";

const OFF_NOTE = "Off until the mock lane exists";

/**
 * The apps, by FAD key, for a test in a project that isn't one app's (CreateDialog asks which).
 * `prefix` starts its tests' titles.
 */
export const APPS: Readonly<Record<string, { readonly name: string; readonly prefix: string }>> = {
  "arcade-android-test": { name: "Arcade app", prefix: "Arcade" },
  "storefront-android-test": { name: "Storefront app", prefix: "Storefront" },
};

export function jiraHref(key: string): string {
  return `https://wiki.qa.army/browse/${encodeURIComponent(key)}`;
}

/** The square's colour: the API's status lower-cased, when it is one of the ten. Never worked out here. */
export function statusKey(status: RunStatusView): RunStatus | null {
  const key = String(status.status).toLowerCase();
  return Object.hasOwn(TONE_OF, key) ? (key as RunStatus) : null;
}

/**
 * Why Run on TEST is off for a live test, or null when it is offered: only once its latest run has
 * ended, or when it has none, so this page never starts a test that is already running. (Runs of
 * different tests queue for the worker's device.)
 */
export function runBlocked(latest: Latest): string | null {
  switch (latest.state) {
    case "none":
      return null;
    case "loading":
      return "Checking its latest run first.";
    case "ready":
      return isTerminalStatus(latest.status.status as Parameters<typeof isTerminalStatus>[0]) ? null : `Its latest run hasn't ended yet (${latest.status.label}).`;
  }
}

/** A live test that is off: what it waits for. */
export function offLabel(test: LiveTest): string {
  return `${OFF_NOTE}${test.kapeSet ? ` (Kape ${test.kapeSet})` : ""}.`;
}

/**
 * A live test's latest run in words, beside its title: the API's label and when the run ended (or
 * started, while it runs). A test that is off names its Kape set. Null while its latest run loads.
 */
export function liveDetail(test: LiveTest, latest: Latest): string | null {
  if (!test.enabled) return test.kapeSet ? `Off · Kape ${test.kapeSet}` : "Off";
  switch (latest.state) {
    case "loading":
      return null;
    case "none":
      return "No run on TEST yet";
    case "ready": {
      const at = formatDate(latest.at);
      return at ? `${latest.status.label} · ${at}` : latest.status.label;
    }
  }
}

/** A live square's tooltip and accessible name: the API's label, when it ended, the rules and the reason. */
export function liveLabel(test: LiveTest, latest: Latest): string {
  if (!test.enabled) return `${test.title}\n${offLabel(test)}`;
  switch (latest.state) {
    case "loading":
      return `${test.title}\nLoading its latest run…`;
    case "none":
      return `${test.title}\nNo run on TEST yet.`;
    case "ready":
      return `${test.title}\n${latest.status.label} · ${formatDate(latest.at)} · rules ${latest.status.statusRules}\n${latest.status.reason}`;
  }
}

// --- A test's square, per environment tab and Platform choice ---

/** How one platform's cell of a test's square is drawn. */
export type CellLook = "status" | "hatched" | "none" | "loading";

export interface Cell {
  readonly target: Target;
  readonly look: CellLook;
  /** look "status" only: the API's status, lower-cased. */
  readonly status: RunStatus | null;
  /** The popup's line for this platform, e.g. "Passed · Oct 21, 2026, 7:48 PM". */
  readonly line: string;
}

/**
 * One cell per platform in `targets`. Only Android on TEST has runs: every live run so far is a
 * BrowserStack Android phone against TEST, so DEV and CERT are empty and iOS is hatched (no lane).
 * Never a guessed status: a status that isn't one of the ten is a plain square.
 */
export function cellsOf(test: LiveTest, latest: Latest, env: Env, targets: readonly Target[]): readonly Cell[] {
  return targets.map((target): Cell => {
    const lane = TARGET_AVAILABILITY[target];
    if (!lane.available) return { target, look: "hatched", status: null, line: lane.note.split(":")[0] ?? lane.note };
    if (!test.enabled) return { target, look: "hatched", status: null, line: liveDetail(test, latest) ?? OFF_NOTE };
    if (env !== "test") return { target, look: "none", status: null, line: `No run on ${envLabel(env)} yet` };
    if (latest.state === "loading") return { target, look: "loading", status: null, line: "Loading its latest run…" };
    const key = latest.state === "ready" ? statusKey(latest.status) : null;
    return { target, look: key ? "status" : "none", status: key, line: liveDetail(test, latest) ?? "No status" };
  });
}

/** The latest run's page, when the popup's View run has one: Android on TEST only. */
export function viewableRun(test: LiveTest, latest: Latest, env: Env, targets: readonly Target[]): string | null {
  if (!test.enabled || env !== "test" || !targets.includes("android")) return null;
  return latest.state === "ready" ? latest.runId : null;
}

/** Why the popup's Start a new run is off, or null when it opens the Run on TEST dialog. */
export function startBlocked(test: LiveTest, latest: Latest, env: Env, targets: readonly Target[]): string | null {
  if (!test.enabled) return offLabel(test);
  if (env !== "test") return `Runs start on TEST only, for now.`;
  if (!targets.includes("android")) return `No ${TARGET_LABEL.ios} lane yet.`;
  return runBlocked(latest);
}
