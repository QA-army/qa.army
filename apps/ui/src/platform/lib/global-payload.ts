// GET /v1/x/global: the Global Workspace's one payload (backend/src/views/global.ts), the fields this
// UI reads. The API's own types are contracts/src/types.ts GlobalPayload; these mirror them, as
// api.ts mirrors the run page's. Types only, so global-view.ts stays plain TypeScript.

/** A run's status as the API stamped it (or where it is now), in the run page's words. */
export interface GlobalRun {
  readonly id: string;
  /** The run-status table's status, e.g. "PASSED". */
  readonly status: string;
  readonly label: string;
  readonly reason: string;
  readonly colour: "Green" | "Amber" | "Red" | "Grey" | null;
  readonly statusRules: string;
  readonly platform: string | null;
  /** When it ended, else started, else was queued. */
  readonly at: string;
}

export interface GlobalTest {
  readonly id: string;
  readonly title: string;
  readonly enabled: boolean;
  readonly platform: "web" | "mobile";
  readonly app: string | null;
  readonly lane: "real" | "mock";
  readonly kapeSet: string | null;
  readonly group: string | null;
  /** settings.source (soldier, soldier-lane, cli) and settings.ticket, when the test says. */
  readonly source: string | null;
  readonly ticket: string | null;
  readonly latestRun: GlobalRun | null;
}

export interface GlobalProject {
  readonly id: string;
  readonly shortId: string | null;
  readonly name: string;
  readonly nameOnBoard: string;
  readonly projectType: "web" | "mobile";
  readonly app: string | null;
  readonly platforms: readonly ("android" | "ios" | "web")[];
  readonly tests: readonly GlobalTest[];
}

export interface GlobalWorkspace {
  readonly key: string;
  readonly slug: string;
  readonly name: string;
  readonly domain: string;
  readonly projects: readonly GlobalProject[];
}

export type TicketQueue = "verify" | "reproduce" | "regress";
export type TicketVerdict = "PASS" | "FAILED" | "BLOCKED" | "SKIPPED";
export type TicketOutcome = "verified" | "failedVerify" | "reproduced" | "notReproduced" | "regression" | "flaky" | "blocked" | "waitingForBuild" | "skipped";
export type TicketEventState = "picked" | "writing-ac" | "testing" | "probing" | "recorded" | "unfinished" | "skipped" | "commented";
/** Where a ticket is on the board: an event newer than its record, else the record's outcome. */
export type TicketState = "ready" | "writing-ac" | "testing" | "probing" | "recorded" | "unfinished" | "corrected" | TicketOutcome;
export type TicketLane = "queue" | "ac" | "tests" | "passed" | "fail" | "waiting";

/** Where a ticket's QA is in one unit, as the API's declared lifecycle says (contracts TicketLifecycleState; backend/test/ui-contract-mirror.test.ts fails when this drifts). */
export type TicketLifecycleState = "ready" | "claimed" | "criteria" | "testing" | "recorded" | "not-reached" | "held" | "approved" | "posted" | "waiting-for-build" | "coverage-only" | "skipped" | "unfinished";
/** The board's eight lanes, decided by the API (contracts FlowLane). */
export type FlowLane = "ready" | "bugs" | "recheck" | "ac" | "tests" | "passed" | "fail" | "waiting";
/** The moves out of a state (contracts NextAction). */
export type NextAction = "claim" | "write-criteria" | "submit-runs" | "finish-runs" | "record" | "review" | "rerun" | "decide" | "publish-evidence" | "post" | "unblock" | "rerun-on-new-build" | "amend-comment";
export type NextActor = "soldier" | "reviewer" | "platform" | "human";

/** One move out of a state: who makes it and why, in a sentence for a person. */
export interface NextMove {
  readonly action: NextAction;
  readonly actor: NextActor;
  readonly why: string;
  readonly call?: { readonly method: "GET" | "POST"; readonly path: string };
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** What the lifecycle says of a ticket besides its state; the fields this UI reads. */
export interface TicketLifecycleAttributes {
  readonly cycle: string;
  readonly queue: TicketQueue | null;
  readonly lane: FlowLane;
  readonly runsInFlight: readonly string[];
  readonly recordKey?: string;
  /** The effective outcome (a correct's verdict decides it), present whenever the unit has a record. */
  readonly outcome?: TicketOutcome;
  readonly commentVerdict?: CommentVerdict;
  /** The latest correct's verdict. */
  readonly correctedVerdict?: CommentVerdict;
  readonly reviewId?: string;
  readonly postable?: boolean;
  readonly recordPending?: true;
}

/** A ticket's QA lifecycle under the API's declared table (contracts TicketLifecycle). */
export interface TicketLifecycle {
  readonly rules: string;
  readonly state: TicketLifecycleState;
  readonly since: string;
  readonly attributes: TicketLifecycleAttributes;
  /** What happens next; empty only on a terminal state. */
  readonly next: readonly NextMove[];
}

/** One board's lifecycle counts: every state and every outcome, zeros included. */
export interface TicketLifecycleCounts {
  readonly states: Readonly<Record<TicketLifecycleState, number>>;
  readonly outcomes: Readonly<Record<TicketOutcome, number>>;
}

export interface TicketCounts {
  readonly tickets: number;
  readonly open: number;
  readonly verified: number;
  readonly failedVerify: number;
  readonly reproduced: number;
  readonly notReproduced: number;
  readonly regression: number;
  readonly flaky: number;
  readonly blocked: number;
  readonly waitingForBuild: number;
  readonly skipped: number;
  readonly unfinished: number;
  /** The outer loop corrected the ticket's latest record: its outcome is not counted above. */
  readonly corrected: number;
}

export interface GlobalTicketRun {
  readonly id: string;
  /** Null when the run isn't in this workspace. */
  readonly status: string | null;
  readonly label: string;
  readonly colour: GlobalRun["colour"];
}

export interface TicketContext {
  readonly key: string;
  readonly summary: string;
}

export interface TicketCriterion {
  readonly id: string;
  readonly text: string;
  readonly source: "ticket" | "epic" | "feature" | "soldier";
  readonly result: "met" | "not-met" | "not-reached" | "not-tested";
  readonly runs: readonly GlobalTicketRun[];
  /** The Jira issue its text came from (the ticket's, its epic's or its feature's); with `quote`, left out for a `soldier` criterion and for records from before they were asked for. */
  readonly sourceKey?: string;
  /** The words of that issue the criterion is written from. */
  readonly quote?: string;
  /** The Verify step that decided it: a run and the step's 1-based position. */
  readonly decidedBy?: { readonly runId: string; readonly step: number };
}

export type ReviewDecision = "approve" | "hold" | "correct";
export type CommentVerdict = "pass" | "fail" | "partial";

/** The outer loop's latest review of a ticket's latest record. It never changes the record's verdict word or a run's status. */
export interface TicketReview {
  readonly decision: ReviewDecision;
  readonly verdict?: CommentVerdict;
  readonly reviewer: string;
  readonly at: string;
  readonly reason: string;
  /** A hold's re-run: with one, QA.army-Soldier lists it as an open re-run request. */
  readonly rerunInstruction?: string;
}

/** The Jira comment the latest record would carry (a draft, or posted). Display only. */
export interface TicketComment {
  readonly verdict: CommentVerdict;
  /** The version only, e.g. 10.4.5. */
  readonly build: string;
  /** The soldier-findings issue plus `#record-<recordKey>`; a label search (which QA.army-Soldier refuses) until the record's issue or an approve's is known. */
  readonly evidenceUrl: string;
  readonly notes: readonly string[];
  readonly posted: boolean;
}

export interface GlobalTicket {
  readonly key: string;
  readonly state: TicketState;
  readonly lane: TicketLane;
  /** The ticket's QA lifecycle: its state, the board lane it sits in, and what's next. The board reads this, not `state` and `lane`. */
  readonly lifecycle: TicketLifecycle;
  readonly updatedAt: string;
  /** Whether the latest record says which knowledge QA.army-Soldier read before it; false with no record. */
  readonly knowledgeRead: boolean;
  readonly queue: TicketQueue | null;
  readonly summary: string | null;
  readonly event: { readonly state: TicketEventState; readonly at: string; readonly note: string | null; readonly runId: string | null } | null;
  readonly activeRuns: readonly (GlobalTicketRun & { readonly probe: boolean })[];
  /** The latest review of its latest record; null when it has none (or no record). */
  readonly review: TicketReview | null;
  /** The comment its latest record would carry; null for a skipped record or no record. */
  readonly comment: TicketComment | null;
  readonly record: {
    /** Names the record the review and the comment are about. */
    readonly recordKey: string;
    readonly verdict: TicketVerdict;
    readonly outcome: TicketOutcome;
    readonly wording: string;
    readonly reached: boolean;
    readonly cycle: string;
    readonly recordedAt: string;
    readonly findingsUrl: string;
    readonly commentary: string;
    readonly epic: TicketContext | null;
    readonly feature: TicketContext | null;
    readonly acceptanceCriteria: readonly TicketCriterion[];
    /** The runs that count. */
    readonly runs: readonly GlobalTicketRun[];
    /** The runs QA.army-Soldier replaced with a rewritten test, each with why. */
    readonly superseded: readonly (GlobalTicketRun & { readonly reason: string })[];
  } | null;
}

export interface GlobalTicketBoard {
  readonly board: string;
  readonly counts: TicketCounts;
  readonly lifecycleCounts: TicketLifecycleCounts;
  /** Newest change first. */
  readonly tickets: readonly GlobalTicket[];
}

export interface GlobalFocusProject {
  readonly focus: string;
  /** The company goal, e.g. "Switch & Stay". */
  readonly goal: string;
  readonly name: string;
  readonly tests: readonly GlobalTest[];
}

export interface GlobalPayload {
  readonly statusRules: string;
  readonly generatedAt: string;
  readonly apps: readonly { readonly id: string; readonly name: string; readonly targets: readonly string[] }[];
  readonly global: { readonly projects: readonly GlobalFocusProject[] };
  readonly workspaces: readonly GlobalWorkspace[];
  readonly ticketQa: { readonly boards: readonly GlobalTicketBoard[] };
}
