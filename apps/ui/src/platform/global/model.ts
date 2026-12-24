// The Global QA Workspace page.
//   Global workspace → 4 focus-area projects → generated tests only (built from team tests)
//   Team workspace (one per Jira board) → Projects (a feature or core journey) → Test groups → Tests
// A test is web or mobile; a mobile test runs on Android and/or iOS. Apps are a shared registry.
// Picking the platform: the test declares `runsOn`, the project's Platform choice narrows it, and
// Run fans out to one run per test × platform (planRun). Results are kept per environment × platform.
// These types are the shape the planned GET /v1/x/global payload takes, so mock.ts can be swapped for it.

export type RunStatus =
  | "ready" | "queued" | "provisioning" | "running"
  | "passed" | "flaky" | "mocked" | "failed" | "error" | "cancelled";

/** The four colours a run ends in, plus the two states before it ends. */
export type Tone = "green" | "amber" | "red" | "grey" | "progress" | "none";

export const TONE_OF: Readonly<Record<RunStatus, Tone>> = {
  passed: "green",
  mocked: "amber",
  flaky: "amber",
  failed: "red",
  error: "grey",
  cancelled: "grey",
  queued: "progress",
  provisioning: "progress",
  running: "progress",
  ready: "none",
};

export const STATUS_LABEL: Readonly<Record<RunStatus, string>> = {
  ready: "Not run",
  queued: "Queued",
  provisioning: "Provisioning",
  running: "Running",
  passed: "Passed",
  flaky: "Flaky",
  mocked: "Mocked",
  failed: "Failed",
  error: "Error",
  cancelled: "Cancelled",
};

/** In the order the summary shows them. */
export const TONES: readonly { tone: Tone; label: string; meaning: string }[] = [
  { tone: "green", label: "Green", meaning: "Passed on a real device against the real TEST backend." },
  { tone: "amber", label: "Amber", meaning: "Passed on weaker evidence: Kape mocks, an emulator, or only on a rerun." },
  { tone: "red", label: "Red", meaning: "Failed: the product did the wrong thing." },
  { tone: "grey", label: "Grey", meaning: "No verdict: the test could not run." },
  { tone: "progress", label: "In progress", meaning: "Queued, provisioning a device, or running." },
  { tone: "none", label: "Not run", meaning: "No run in this environment yet." },
];

export type AppId = "storefront" | "arcade" | "markets" | "fantasy";
/** The contract's test platform. */
export type Platform = "web" | "mobile";
/** Where one run happens. A mobile test picks Android or iOS per run. */
export type Target = "android" | "ios" | "web";
export type Env = "dev" | "test" | "cert";
export type Lane = "browserstack" | "kape-emulator" | "chrome-local";

export const ENVS: readonly { id: Env; label: string }[] = [
  { id: "dev", label: "Dev" },
  { id: "test", label: "Test" },
  { id: "cert", label: "Cert" },
];

export const TARGETS: readonly Target[] = ["android", "ios", "web"];
export const TARGET_LABEL: Readonly<Record<Target, string>> = { android: "Android", ios: "iOS", web: "Web" };
/** The label inside each cell of a split square. */
export const TARGET_SHORT: Readonly<Record<Target, string>> = { android: "AND", ios: "iOS", web: "WEB" };

/**
 * Whether a platform has a lane in v0. A run on a platform without one is skipped with this note,
 * never queued, so "can't run here yet" never looks like a failure.
 */
export const TARGET_AVAILABILITY: Readonly<Record<Target, { readonly available: boolean; readonly note: string }>> = {
  android: { available: true, note: "BrowserStack real phones, or the Kape emulator." },
  ios: { available: false, note: "No iOS lane yet: BrowserStack needs IPA builds." },
  web: { available: true, note: "Chrome." },
};

/**
 * A project's Platform choice. The test says where it can run (`runsOn`); the choice can narrow that
 * to one platform, never widen it. "all" runs each test on every platform it declares.
 */
export type PlatformChoice = Target | "all";
export const PLATFORM_CHOICE_LABEL: Readonly<Record<PlatformChoice, string>> = { all: "All", ...TARGET_LABEL };

export const LANE_LABEL: Readonly<Record<Lane, string>> = {
  browserstack: "BrowserStack",
  "kape-emulator": "Emulator + Kape",
  "chrome-local": "Chrome",
};

export interface AppEntry {
  readonly id: AppId;
  readonly name: string;
  /** Where the app ships. */
  readonly targets: readonly Target[];
  /** Unconfirmed apps stay listed, but take no tests yet. */
  readonly status: "confirmed" | "unconfirmed";
}

/** The GOALS.md focus areas: the Global workspace's four goals, and optional tags on team projects. */
export type FocusArea = "scale" | "revenue" | "awareness" | "retention";

/** In GOALS.md's order. `goal` is the company goal, `name` its QA focus. */
export const FOCUS_AREAS: readonly { id: FocusArea; goal: string; name: string; short: string }[] = [
  { id: "scale", goal: "Increase our market share", name: "Scalability, geo-expansion and multi-platform QA", short: "Scale & geo" },
  { id: "revenue", goal: "Double our revenue", name: "Monetization, transaction integrity and core funnel reliability", short: "Monetization" },
  { id: "awareness", goal: "Drive awareness", name: "Top-of-funnel, SEO and ad integration quality", short: "Top-of-funnel" },
  { id: "retention", goal: "Switch & Stay", name: "Migration quality, loyalty program and UX reliability", short: "Loyalty & UX" },
];

export const FOCUS_BY_ID: ReadonlyMap<FocusArea, (typeof FOCUS_AREAS)[number]> = new Map(FOCUS_AREAS.map((area) => [area.id, area]));

export type Domain = "arcade" | "storefront" | "loyalty" | "catx" | "shared";

export const DOMAINS: readonly { id: Domain; name: string; owns: string }[] = [
  { id: "arcade", name: "Arcade", owns: "The iArcade experience: game launches, lobby, provider integrations." },
  { id: "storefront", name: "Storefront", owns: "The ordering experience: markets, cart, MyOrders, SEP, home feed." },
  { id: "loyalty", name: "Loyalty", owns: "Rewards and loyalty: Rewards page, LoyaltyCash, promos, CMP screens, Loyalty SDK." },
  { id: "catx", name: "CATx", owns: "Accounts and transactions: KYC, payments and cashier, geolocation, quick deposit." },
  { id: "shared", name: "Shared / cross-product", owns: "Work that spans products." },
];

export interface RunProgress {
  readonly step: number;
  readonly of: number;
  /** One label per step, so a moving heartbeat can name the step it is on. */
  readonly labels: readonly string[];
}

export interface LastRun {
  readonly status: RunStatus;
  /** ISO time the run was last updated. Absent when the test has never run here. */
  readonly at?: string;
  readonly reason: string;
  readonly device?: string;
  readonly progress?: RunProgress;
}

export interface SourceTest {
  readonly testId: string;
  /** The team workspace that owns it, by Jira key. */
  readonly team: string;
}

export interface GlobalTest {
  /** `<app>.<platform>.<journey>`, unique across every workspace. */
  readonly id: string;
  readonly title: string;
  readonly app: AppId;
  readonly platform: Platform;
  /** Web tests run on web. Mobile tests run on Android, iOS or both. */
  readonly runsOn: readonly Target[];
  readonly lane: Lane;
  /** The last run per environment and platform: a test on Android and iOS has a result for each. */
  readonly lastRun: Readonly<Partial<Record<Env, Readonly<Partial<Record<Target, LastRun>>>>>>;
  /** Only in the Global workspace: the team tests this one was composed from. */
  readonly builtFrom?: readonly SourceTest[];
}

export interface TestGroup {
  readonly slug: string;
  readonly name: string;
  /** What the group tests. The Global workspace's groups take it from GOALS.md. */
  readonly whatWeTest?: string;
  readonly tests: readonly GlobalTest[];
}

export type ProjectScope = "feature" | "journey";
export const SCOPE_LABEL: Readonly<Record<ProjectScope, string>> = { feature: "Feature", journey: "Core journey" };

export interface Project {
  readonly slug: string;
  readonly name: string;
  readonly scope: ProjectScope;
  /**
   * What the project covers, chosen when it's created: any of Android, iOS and Web. New tests start
   * with these platforms, the Platform choice offers them, and a platform with no test is a gap.
   * The contract's projectType is derived: web-only is "web", anything else is "mobile". A project
   * covering web and mobile is our extension (a known spec gap). A test is still web or mobile.
   */
  readonly platforms: readonly Target[];
  readonly description: string;
  /** Optional focus-area tags. They feed the Global workspace's roll-up. */
  readonly focus: readonly FocusArea[];
  readonly groups: readonly TestGroup[];
  /** Drafted in this tab (mock only). */
  readonly draft?: boolean;
}

export interface Workspace {
  /** The Jira project key, lower-cased. */
  readonly slug: string;
  /** The Jira project key. */
  readonly key: string;
  /** The team's name. */
  readonly name: string;
  readonly domain: Domain;
  readonly projects: readonly Project[];
  /** Drafted in this tab (mock only). */
  readonly draft?: boolean;
}

export interface GlobalProject {
  readonly focus: FocusArea;
  /** The focus area's 3 GOALS.md test groups. Generated tests only: nobody writes tests here. */
  readonly groups: readonly TestGroup[];
}

export interface GlobalView {
  readonly statusRules: string;
  readonly apps: readonly AppEntry[];
  readonly global: { readonly projects: readonly GlobalProject[] };
  readonly workspaces: readonly Workspace[];
}

export interface Filter {
  readonly env: Env;
  readonly app: AppId | "all";
  readonly target: Target | "all";
}

const ENV_LABEL: Readonly<Record<Env, string>> = { dev: "DEV", test: "TEST", cert: "CERT" };

export const envLabel = (env: Env): string => ENV_LABEL[env];

export function lastRunOf(test: GlobalTest, env: Env, target: Target): LastRun {
  const run = test.lastRun[env]?.[target];
  if (run) return run;
  const lane = TARGET_AVAILABILITY[target];
  return { status: "ready", reason: lane.available ? `Not run on ${TARGET_LABEL[target]} in ${ENV_LABEL[env]} yet.` : lane.note };
}

/** One test's last run on one platform, including runs started from this page. */
export type StatusOf = (test: GlobalTest, env: Env, target: Target) => LastRun;

/** The platforms a test runs on under a Platform choice: its own `runsOn`, narrowed by the choice. */
export function targetsOf(test: GlobalTest, choice: PlatformChoice): readonly Target[] {
  return choice === "all" ? test.runsOn : test.runsOn.filter((target) => target === choice);
}

/** "Android · iOS · Web", in TARGETS order. */
export function platformsLabel(platforms: readonly Target[]): string {
  return TARGETS.filter((target) => platforms.includes(target)).map((target) => TARGET_LABEL[target]).join(" · ");
}

/** The contract's projectType for a project's platforms: web-only is "web", anything else "mobile". */
export function projectTypeOf(platforms: readonly Target[]): Platform {
  return platforms.length > 0 && platforms.every((target) => target === "web") ? "web" : "mobile";
}

/** The choices worth offering for a set of tests: All, plus each platform at least one of them declares. */
export function choicesFor(tests: readonly GlobalTest[]): readonly PlatformChoice[] {
  return ["all", ...TARGETS.filter((target) => tests.some((test) => test.runsOn.includes(target)))];
}

export interface RunCell {
  readonly test: GlobalTest;
  readonly target: Target;
}

/** What one press of Run does: one run per test × platform, or a skip with the reason. */
export interface RunPlan {
  readonly queued: readonly RunCell[];
  readonly skipped: readonly (RunCell & { readonly reason: string })[];
}

const IN_PROGRESS_REASON = "already queued or running";

export function planRun(tests: readonly GlobalTest[], choice: PlatformChoice, env: Env, statusOf: StatusOf): RunPlan {
  const queued: RunCell[] = [];
  const skipped: (RunCell & { reason: string })[] = [];
  for (const test of tests) {
    for (const target of targetsOf(test, choice)) {
      const lane = TARGET_AVAILABILITY[target];
      if (!lane.available) skipped.push({ test, target, reason: lane.note });
      else if (TONE_OF[statusOf(test, env, target).status] === "progress") skipped.push({ test, target, reason: IN_PROGRESS_REASON });
      else queued.push({ test, target });
    }
  }
  return { queued, skipped };
}

export interface PlanSummary {
  /** Runs to queue, per platform, in TARGETS order. */
  readonly queued: readonly { readonly target: Target; readonly count: number }[];
  /** Skips, per platform and reason. */
  readonly skipped: readonly { readonly target: Target; readonly reason: string; readonly count: number }[];
}

export function summarizePlan(plan: RunPlan): PlanSummary {
  const queued = TARGETS.map((target) => ({ target, count: plan.queued.filter((cell) => cell.target === target).length })).filter((row) => row.count > 0);
  const skipped: { target: Target; reason: string; count: number }[] = [];
  for (const cell of plan.skipped) {
    const row = skipped.find((entry) => entry.target === cell.target && entry.reason === cell.reason);
    if (row) row.count += 1;
    else skipped.push({ target: cell.target, reason: cell.reason, count: 1 });
  }
  skipped.sort((a, b) => TARGETS.indexOf(a.target) - TARGETS.indexOf(b.target));
  return { queued, skipped };
}

/** "Queued 4 runs: 3 on Android, 1 on Web. Skipped 3 on iOS (no iOS lane yet…)." */
export function describePlan(summary: PlanSummary): string {
  const total = summary.queued.reduce((sum, row) => sum + row.count, 0);
  const queued = total === 0 ? "Nothing queued." : `Queued ${plural(total, "run")}: ${summary.queued.map((row) => `${row.count} on ${TARGET_LABEL[row.target]}`).join(", ")}.`;
  const skipped = summary.skipped.map((row) => `Skipped ${row.count} on ${TARGET_LABEL[row.target]} (${row.reason.replace(/\.$/, "")}).`);
  return [queued, ...skipped].join(" ");
}

export function matches(test: GlobalTest, filter: Filter): boolean {
  return (filter.app === "all" || test.app === filter.app) && (filter.target === "all" || test.runsOn.includes(filter.target));
}

export function visibleTests(group: TestGroup, filter: Filter): readonly GlobalTest[] {
  return group.tests.filter((test) => matches(test, filter));
}

export function testsOfProject(project: Project): readonly GlobalTest[] {
  return project.groups.flatMap((group) => group.tests);
}

export function testsOfWorkspace(workspace: Workspace): readonly GlobalTest[] {
  return workspace.projects.flatMap(testsOfProject);
}

/**
 * Where the project's apps ship but the project has no test: e.g. "Arcade · iOS".
 * Within the filter, so an app or platform filter narrows the list.
 */
export function gapsOfProject(project: Project, apps: readonly AppEntry[], filter: Filter): readonly { app: AppEntry; target: Target }[] {
  const tests = testsOfProject(project);
  const used = new Set(tests.map((test) => test.app));
  const gaps: { app: AppEntry; target: Target }[] = [];
  for (const app of apps) {
    if (!used.has(app.id) || app.status !== "confirmed" || (filter.app !== "all" && filter.app !== app.id)) continue;
    for (const target of app.targets) {
      if (filter.target !== "all" && filter.target !== target) continue;
      if (!tests.some((test) => test.app === app.id && test.runsOn.includes(target))) gaps.push({ app, target });
    }
  }
  return gaps;
}

/** Team projects tagged with a focus area, for the Global workspace's roll-up. */
export function taggedProjects(view: GlobalView, focus: FocusArea): readonly { workspace: Workspace; project: Project }[] {
  return view.workspaces.flatMap((workspace) =>
    workspace.projects.filter((project) => project.focus.includes(focus)).map((project) => ({ workspace, project })),
  );
}

export function platformLabel(test: GlobalTest): string {
  return test.platform === "web" ? "Web" : `Mobile · ${test.runsOn.map((target) => TARGET_LABEL[target]).join(" + ")}`;
}

export const plural = (n: number, word: string) => `${n} ${n === 1 ? word : `${word}s`}`;

/** "just now", "4m ago", "3h ago", "2d ago". */
export function ago(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/** The step a moving heartbeat shows: it advances with the clock but never finishes on its own. */
export function liveStep(progress: RunProgress, tick: number): { step: number; label: string } {
  const step = Math.min(progress.of - 1, progress.step + tick);
  return { step, label: progress.labels[step - 1] ?? "" };
}
