// #/workspaces from GET /v1/x/global (lib/global-payload.ts): the payload, shaped for the cards. Pure,
// with no I/O and nothing but plain modules imported, so backend/test/ui-global-view.test.ts runs it
// on the API's own payload. Every status is the one the API stamped; nothing here works one out, and
// nothing the payload doesn't have is filled in.
//   - a board's projects are its API projects, by their name on the board; a test's group is its
//     settings.group, in first-seen order ("Ungrouped" for none);
//   - each test's latest run, by test id, is kept apart from the boards, so a refresh that only
//     moves a status doesn't rebuild them;
//   - the Global workspace's focus areas pass through as the API sent them;
//   - Jira QA: each board's tickets in the lanes of QA.army-Soldier's flow (the FEAT-9887 animation), by the lane
//     and state of the lifecycle the API declared (lifecycle.attributes.lane, lifecycle.state), and the
//     board's stored tests as its registry.
import type { FlowLane, GlobalFocusProject, GlobalPayload, GlobalRun, GlobalTest, GlobalTicket, GlobalTicketBoard, TicketCounts, TicketCriterion, TicketEventState, TicketLifecycleState, TicketOutcome } from "../lib/global-payload.ts";
import { slugify } from "./manifest.ts";
import { TONE_OF, type RunStatus, type Target } from "./model.ts";

export interface LiveTest {
  readonly kind: "live";
  /** The API's test id. */
  readonly id: string;
  readonly title: string;
  readonly enabled: boolean;
  /** settings.kapeSet: the Kape set a test that is off waits for. */
  readonly kapeSet: string | null;
  /** settings.group: its test group. The API has no groups yet, so the name is kept on the test. */
  readonly group: string | null;
}

export interface BoardGroup {
  readonly slug: string;
  readonly name: string;
  readonly tests: readonly LiveTest[];
}

export interface BoardProject {
  /** Stable across refreshes, so a project keeps its tabs: `live-<shortId>`. */
  readonly slug: string;
  /** Its name on the board, without "<KEY> ". */
  readonly name: string;
  /** The API project. */
  readonly apiId: string;
  /** The FAD app its setup test pins, or null. New tests get it as settings.app. */
  readonly app: string | null;
  readonly platforms: readonly Target[];
  /** Why its tests couldn't be loaded, or null. */
  readonly failure: string | null;
  readonly groups: readonly BoardGroup[];
}

export interface BoardView {
  /** The Jira key. */
  readonly key: string;
  readonly slug: string;
  readonly name: string;
  readonly domain: string;
  readonly projects: readonly BoardProject[];
}

/** The status block of a run, as the API words it. */
export interface RunStatusView {
  readonly status: string;
  readonly label: string;
  readonly reason: string;
  readonly statusRules: string;
}

/** A live test's latest run, as the API reports it. */
export type Latest =
  | { readonly state: "loading" }
  | { readonly state: "none" }
  | { readonly state: "ready"; readonly runId: string; readonly at: string; readonly status: RunStatusView };

export const LATEST_LOADING: Latest = { state: "loading" };

export interface FocusView {
  readonly id: string;
  /** The company goal, e.g. "Switch & Stay". */
  readonly goal: string;
  /** Its QA focus, from GOALS.md. */
  readonly name: string;
  readonly tests: readonly LiveTest[];
}

/** One of a board's stored tests, as its registry shows it: each test QA.army-Soldier wrote stays, as tomorrow's regression. */
export interface RegistryTest {
  readonly id: string;
  readonly title: string;
  /** settings.ticket: the ticket it was written for. */
  readonly ticket: string | null;
  /** Written by QA.army-Soldier (settings.source soldier or soldier-lane). */
  readonly soldier: boolean;
  readonly runId: string | null;
  readonly status: RunStatus | null;
  readonly label: string;
}

export interface PageView {
  readonly generatedAt: string;
  readonly boards: readonly BoardView[];
  /** Each board's stored tests, by board key, in the API's order. */
  readonly registry: Readonly<Record<string, readonly RegistryTest[]>>;
  readonly focus: readonly FocusView[];
  readonly tickets: readonly GlobalTicketBoard[];
  /** Every test's latest run, by test id. */
  readonly latest: Readonly<Record<string, Latest>>;
}

/** A test with no settings.group. */
export const UNGROUPED = "Ungrouped";

const TARGET_SET: ReadonlySet<string> = new Set(["android", "ios", "web"]);

const liveTest = (test: GlobalTest): LiveTest => ({ kind: "live", id: test.id, title: test.title, enabled: test.enabled, kapeSet: test.kapeSet, group: test.group });

export function latestOf(run: GlobalRun | null): Latest {
  if (!run) return { state: "none" };
  return { state: "ready", runId: run.id, at: run.at, status: { status: run.status, label: run.label, reason: run.reason, statusRules: run.statusRules } };
}

/** A slug not taken yet in `taken`: element ids and keyed lists need them unique. */
function uniqueSlug(text: string, taken: Set<string>): string {
  const base = slugify(text) || "group";
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
}

/** Tests by settings.group, case-insensitively, in first-seen order. */
export function groupsOf(tests: readonly LiveTest[]): readonly BoardGroup[] {
  const groups = new Map<string, { name: string; tests: LiveTest[] }>();
  for (const test of tests) {
    const name = test.group ?? UNGROUPED;
    const key = name.trim().toLowerCase();
    const entry = groups.get(key) ?? { name, tests: [] };
    entry.tests.push(test);
    groups.set(key, entry);
  }
  const slugs = new Set<string>();
  return [...groups.values()].map(({ name, tests: grouped }) => ({ slug: uniqueSlug(name, slugs), name, tests: grouped }));
}

function registryTest(test: GlobalTest): RegistryTest {
  const run = test.latestRun;
  return {
    id: test.id,
    title: test.title,
    ticket: test.ticket,
    soldier: test.source === "soldier" || test.source === "soldier-lane",
    runId: run?.id ?? null,
    status: run ? runStatusKey(run.status) : null,
    label: run ? run.label : "No run on TEST yet",
  };
}

export function toPageView(payload: GlobalPayload): PageView {
  const latest: Record<string, Latest> = {};
  const keep = (test: GlobalTest): LiveTest => {
    latest[test.id] = latestOf(test.latestRun);
    return liveTest(test);
  };
  const boards = payload.workspaces.map((board): BoardView => ({
    key: board.key,
    slug: board.slug,
    name: board.name,
    domain: board.domain,
    projects: board.projects.map((project): BoardProject => ({
      slug: `live-${project.shortId || project.id}`,
      name: project.nameOnBoard,
      apiId: project.id,
      app: project.app,
      platforms: project.platforms.filter((target): target is Target => TARGET_SET.has(target)),
      failure: null,
      groups: groupsOf(project.tests.map(keep)),
    })),
  }));
  const focus = payload.global.projects.map((area: GlobalFocusProject): FocusView => ({ id: area.focus, goal: area.goal, name: area.name, tests: area.tests.map(keep) }));
  const registry = Object.fromEntries(
    payload.workspaces.map((board) => [board.key, board.projects.flatMap((project) => project.tests.map(registryTest))]),
  );
  return { generatedAt: payload.generatedAt, boards, registry, focus, tickets: payload.ticketQa.boards, latest };
}

// --- Jira QA: QA.army-Soldier's flow on a board ---

/** The animation's colours: a ticket, epic/feature context and needs a human, QA.army-Soldier at work, QA Passed, Fail. */
export type FlowTone = "ticket" | "context" | "soldier" | "passed" | "fail" | "muted";

type Pill = { readonly label: string; readonly tone: FlowTone };

/** The pill of a ticket whose unit has a record, by the record's effective outcome. */
export const STATE_PILL: Readonly<Record<TicketOutcome, Pill>> = {
  verified: { label: "QA Passed", tone: "passed" },
  notReproduced: { label: "Not reproduced", tone: "passed" },
  failedVerify: { label: "Fail → In Progress", tone: "fail" },
  reproduced: { label: "Reproduced", tone: "fail" },
  regression: { label: "Regression", tone: "fail" },
  flaky: { label: "Flaky on re-check", tone: "context" },
  blocked: { label: "Couldn't reach", tone: "context" },
  waitingForBuild: { label: "Waiting for build", tone: "context" },
  skipped: { label: "Skipped", tone: "muted" },
};

/** The states whose unit has a record, and so an outcome. */
const OUTCOME_STATES: ReadonlySet<TicketLifecycleState> = new Set(["recorded", "held", "approved", "posted", "coverage-only"]);

/** The pill of each state with no outcome of its own. */
const LIFECYCLE_PILL: Readonly<Record<Exclude<TicketLifecycleState, "recorded" | "held" | "approved" | "posted" | "coverage-only">, Pill>> = {
  ready: { label: "Ready for QA", tone: "ticket" },
  claimed: { label: "Claimed by QA.army-Soldier", tone: "soldier" },
  criteria: { label: "QA.army-Soldier writing AC", tone: "soldier" },
  testing: { label: "In QA", tone: "soldier" },
  "not-reached": { label: "Couldn't reach", tone: "context" },
  "waiting-for-build": { label: "Waiting for build", tone: "context" },
  skipped: { label: "Skipped", tone: "muted" },
  unfinished: { label: "Unfinished", tone: "muted" },
};

/** A ticket's pill, from its lifecycle: the outcome's for a state with a record, else its state's; an open bug or a re-check waiting is said as one. */
export function pillOf(ticket: Pick<GlobalTicket, "lifecycle" | "queue">): Pill {
  const { state, attributes } = ticket.lifecycle;
  if (OUTCOME_STATES.has(state)) {
    // A Done story's re-check that passed: the API's verified, said as QA.army-Soldier's words say it.
    if (attributes.outcome === "verified" && ticket.queue === "regress") return { label: "Still holds", tone: "passed" };
    return attributes.outcome ? STATE_PILL[attributes.outcome] : { label: "Recorded", tone: "muted" };
  }
  if (state === "ready" && ticket.queue === "reproduce") return { label: "Open bug", tone: "ticket" };
  if (state === "ready" && ticket.queue === "regress") return { label: "Re-check", tone: "ticket" };
  return LIFECYCLE_PILL[state as keyof typeof LIFECYCLE_PILL];
}

/** Who a ticket waits on, in words, from its first move out of its state; null when it has none, or nobody is being waited on. */
export function actorLine(ticket: Pick<GlobalTicket, "lifecycle">): string | null {
  switch (ticket.lifecycle.next[0]?.action) {
    case "review":
    case "decide": return "Waiting on a reviewer";
    case "rerun": return "QA.army-Soldier re-runs";
    case "post": return "Posting";
    case "publish-evidence": return "Waiting for the evidence issue";
    case "rerun-on-new-build": return "Waiting for a newer build";
    case "unblock": return "Waiting on someone to unblock it";
    case "amend-comment": return "The posted comment needs amending";
    case "claim": return "Waiting for QA.army-Soldier";
    default: return null;
  }
}

/** The board's stats row, in this order. */
export const STATS: readonly { readonly key: keyof TicketCounts; readonly label: string }[] = [
  { key: "tickets", label: "tickets" },
  { key: "verified", label: "verified" },
  { key: "failedVerify", label: "failed QA" },
  { key: "reproduced", label: "reproduced" },
  { key: "notReproduced", label: "not reproduced" },
  { key: "regression", label: "regressions" },
  { key: "flaky", label: "flaky" },
  { key: "blocked", label: "couldn't reach" },
  { key: "skipped", label: "skipped QA" },
  { key: "unfinished", label: "unfinished" },
  { key: "waitingForBuild", label: "waiting for build" },
  { key: "corrected", label: "corrected" },
];

export const AC_RESULT: Readonly<Record<TicketCriterion["result"], { readonly label: string; readonly tone: FlowTone }>> = {
  met: { label: "Met", tone: "passed" },
  "not-met": { label: "Not met", tone: "fail" },
  "not-reached": { label: "Not reached", tone: "context" },
  "not-tested": { label: "Not tested", tone: "muted" },
};

/** What a ticket's latest event says QA.army-Soldier did, in words. */
export const EVENT_LABEL: Readonly<Record<TicketEventState, string>> = {
  picked: "Picked",
  "writing-ac": "Writing AC",
  testing: "Testing",
  probing: "Probing",
  recorded: "Recorded",
  unfinished: "Unfinished",
  skipped: "Skipped",
  commented: "Commented",
};

/** A ticket card's colour in its lane: Fail and QA Passed are theirs, waiting and re-check are its pill's, the rest a plain ticket. */
export function cardTone(ticket: Pick<GlobalTicket, "lifecycle" | "queue">): FlowTone {
  const { lane } = ticket.lifecycle.attributes;
  // A ticket not picked up yet, or just picked, is a plain ticket in whatever lane it waits in.
  if (ticket.lifecycle.state === "ready" || ticket.lifecycle.state === "claimed") return "ticket";
  if (lane === "fail") return "fail";
  if (lane === "passed") return "passed";
  if (lane === "waiting" || lane === "recheck") return pillOf(ticket).tone;
  return "ticket";
}

export const AC_SOURCE: Readonly<Record<TicketCriterion["source"], string>> = { ticket: "Ticket", epic: "Epic", feature: "Feature", soldier: "QA.army-Soldier" };

/**
 * A criterion's source chip: "Ticket", "QA.army-Soldier", or "Epic APP-4796" / "Feature FEAT-6028", by the
 * criterion's own sourceKey, else the record's epic or feature key; just the word when neither says.
 */
export function criterionSource(criterion: Pick<TicketCriterion, "source" | "sourceKey">, record: { readonly epic: { readonly key: string } | null; readonly feature: { readonly key: string } | null }): string {
  const word = AC_SOURCE[criterion.source];
  if (criterion.source !== "epic" && criterion.source !== "feature") return word;
  const key = criterion.sourceKey ?? record[criterion.source]?.key;
  return key ? `${word} ${key}` : word;
}

export interface FlowLanes {
  /** Ready for QA (verify, or not known yet) and Open bugs (reproduce). */
  readonly ready: readonly GlobalTicket[];
  readonly bugs: readonly GlobalTicket[];
  /**
   * Done → re-check: Done stories (queue regress) due a re-check, and what each re-check found:
   * a regression, flaky, or still holds. One that couldn't be reached waits with the others.
   */
  readonly recheck: readonly GlobalTicket[];
  readonly ac: readonly GlobalTicket[];
  readonly tests: readonly GlobalTicket[];
  readonly passed: readonly GlobalTicket[];
  readonly fail: readonly GlobalTicket[];
  readonly waiting: readonly GlobalTicket[];
}

/** A board's tickets in their lanes, each lane newest change first (the API's order). */
export function lanesOf(board: GlobalTicketBoard): FlowLanes {
  const of = (lane: FlowLane) => board.tickets.filter((ticket) => ticket.lifecycle.attributes.lane === lane);
  return { ready: of("ready"), bugs: of("bugs"), recheck: of("recheck"), ac: of("ac"), tests: of("tests"), passed: of("passed"), fail: of("fail"), waiting: of("waiting") };
}

/** "AC written from FEAT-210 + APP-5117", when the record names where its criteria came from. */
export function acSourceLine(ticket: GlobalTicket): string | null {
  const from = [ticket.record?.feature?.key, ticket.record?.epic?.key].filter((key): key is string => !!key);
  return from.length ? `AC written from ${from.join(" + ")}` : null;
}

/** The words under a ticket's key: its summary, else what its latest event said. */
export const ticketText = (ticket: GlobalTicket): string => ticket.summary ?? ticket.event?.note ?? "";

/** "APP-5312" → "5312", as the queue lists it. */
export const ticketNumber = (key: string): string => key.slice(key.lastIndexOf("-") + 1);

/** The API's status lower-cased, when it is one of the ten. Never worked out here. */
export function runStatusKey(status: string | null): RunStatus | null {
  const key = String(status ?? "").toLowerCase();
  return Object.hasOwn(TONE_OF, key) ? (key as RunStatus) : null;
}
