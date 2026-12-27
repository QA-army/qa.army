/** View of a Run the open page can render. The hosted service fills this in. */

import type { ScreengraphBackendBridge } from "./screengraph-contracts";

export type RunStatus = "READY" | "QUEUED" | "PROVISIONING" | "RUNNING" | "PASSED" | "FLAKY" | "FAILED" | "ERROR" | "CANCELLED" | "MOCKED";
export type RunOutcome = "PASSED" | "FAILED" | "ERROR" | "CANCELLED" | "SKIPPED";
export type RunConnection = "connected" | "refreshing" | "reconnecting";

export interface RunJourneySource {
  readonly fragment_id: string;
  readonly test_id: string;
  readonly test_version: number | string;
  readonly primitive: string;
}

export interface RunJourney {
  readonly goal: string;
  readonly unresolved_prerequisites: readonly string[];
  readonly sources: readonly RunJourneySource[];
  readonly bindings: readonly { readonly name: string; readonly source_position: number; readonly query: string }[];
  readonly binding_checks: readonly { readonly binding: string; readonly position: number; readonly query: string }[];
  readonly steps: readonly { readonly position: number; readonly inferred_connection: string | null }[];
}

export type RunHandoffMode = "NONE" | "REUSED_EXISTING_STATE" | "EXECUTED_SOURCE_PREFIX" | "BLOCKED";
export type RunHandoffCleanupStatus = "NOT_NEEDED" | "CLEANED_UP" | "CLEANUP_FAILED" | "PENDING";
export type RunHandoffBlockedCode = "PREREQUISITE_AMBIGUOUS" | "PREREQUISITE_UNMET" | "CYCLE_REJECTED" | "SCOPE_DENIED" | "INVALID_MAPPING";

export interface RunHandoffTelemetry {
  readonly hermesCalls: number;
  readonly e2eCacheHits: number;
  readonly actionModelCalls: number;
  readonly freshAssertionsExecuted: number;
}

export interface RunHandoffReceipt {
  readonly schemaVersion?: "run-handoff-receipt.v1";
  readonly mode: RunHandoffMode;
  readonly statusMessage: string;
  readonly blockedCode?: RunHandoffBlockedCode;
  readonly mappingId?: string;
  readonly sourceTestId?: string;
  readonly sourceTestName?: string;
  readonly sourceTestVersion?: number;
  readonly includedStepRange?: { readonly start: number; readonly end: number };
  readonly omittedStepCount: number;
  readonly verifiedOutputs?: Readonly<Record<string, string>>;
  readonly cleanupStatus: RunHandoffCleanupStatus;
  readonly cleanupError?: string;
  readonly telemetry: RunHandoffTelemetry;
}

export interface Run {
  readonly journey?: RunJourney;
  readonly handoff?: RunHandoffReceipt | null;
  readonly id: string;
  readonly status: RunStatus;
  readonly testId: string;
  readonly resolvedAt: string;
  readonly cancellationRequestedAt: string | null;
  readonly outcomeSummary: string | null;
}

export interface RunEvent {
  readonly eventId: string;
  readonly runId: string;
  readonly attempt: number | null;
  readonly sequence: number;
  readonly elapsedMs: number;
  readonly attemptElapsedMs?: number | null;
  readonly replayOffsetMs: number | null;
  readonly kind: string;
  readonly type: string;
  readonly phase: "STARTED" | "COMPLETED" | null;
  readonly state: string | null;
  readonly outcome: RunOutcome | null;
  readonly correlation: {
    readonly stepId: string | null;
    readonly actionId: string | null;
    readonly assertionId: string | null;
  };
  readonly safePayload: Readonly<Record<string, unknown>>;
  readonly error?: { readonly code?: string; readonly message?: string; readonly retryable?: boolean } | null;
}

export type EvidenceType = "state_trace" | "console" | "network" | "command_journal" | "screenshot" | "replay" | "manifest";

export interface EvidenceArtifact {
  readonly evidenceId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly replayPart: number | null;
  readonly type: EvidenceType;
  readonly mediaType: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly capturedAt: string;
}

export const maximumScreenshotGalleryBytes = 24 * 1024 * 1024;
export const runHistoryOnlyMessage = "This deployment only reads Run history. Execution and live browser views are unavailable.";

export function isAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return ["unauthenticated", "unauthorized", "forbidden", "not_found"].includes(String((error as { readonly code?: unknown }).code));
}

export interface RunScreenshot {
  readonly evidence: EvidenceArtifact;
  readonly bytes: Uint8Array;
}

export interface ScreenshotLoadFailure {
  readonly evidenceId: string;
  readonly message: string;
}

export interface RunScreenshotGallery {
  readonly screenshots: readonly RunScreenshot[];
  readonly failures: readonly ScreenshotLoadFailure[];
}

export interface StepPresentation {
  readonly eventId: string;
  readonly stepId: string;
  readonly attempt: number;
  readonly outcome: "SKIPPED";
  readonly disposition: "UNREACHED" | "DISABLED" | "UNSPECIFIED";
}

export interface NativeFrameViewport {
  readonly width: number;
  readonly height: number;
  readonly device_pixel_ratio: number;
}

export interface NativeFrame {
  readonly attempt: number;
  readonly sequence: number;
  readonly offsetMs: number;
  readonly viewport: NativeFrameViewport;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

export interface NativeFrameClient {
  readonly accessMode?: "full" | "history-only";
  getFrame(runId: string, attempt: number, signal?: AbortSignal): Promise<NativeFrame>;
}

export interface ReplayVideo {
  readonly bytes?: Uint8Array;
  readonly url?: string;
  readonly mediaType: "video/mp4" | "video/webm";
  readonly sha256: string;
}

export interface BrowserDebuggerRecord {
  readonly requestId?: string;
  readonly sequence: number;
  readonly observedAt: string;
  readonly monotonicMs: number;
  readonly kind: string;
  readonly pageId: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface BrowserMetrics {
  readonly creditsUsed: number | null;
  readonly browserTimeCreditsUsed: number | null;
  readonly proxyDataCreditsUsed: number | null;
}

export interface LiveViewCapability {
  readonly url: string;
  readonly expiresAt: string;
  readonly viewport: { readonly width: number; readonly height: number };
}

export interface RunFeedback {
  readonly runId: string;
  readonly useful: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RunActivitySnapshot {
  readonly runId: string;
  readonly revision: number;
  readonly console: readonly BrowserDebuggerRecord[];
  readonly network: readonly BrowserDebuggerRecord[];
  readonly metrics: BrowserMetrics;
  /** waiting: nothing recorded yet. unavailable: this Run's activity can only be read after it finishes. Absent: live. */
  readonly state?: "waiting" | "unavailable";
}

// --- Screengraph: the fields the tab reads of contracts/src/types.ts (Screengraph, RunAppMap) ---

export type ScreenMoveKind = "act" | "relaunch" | "swipe" | "login" | "assert";
/** What grouped a screen's captures, strongest first. shape and continuity draw a dashed frame. */
export type ScreenBasis = "testids" | "labels" | "shape" | "continuity";
export type AppPlacementHow = "new" | "exact" | "move" | "anchors" | "manual";

/** One screen a run visited. Every position is a transcript row (step-<position>), never a plan step. */
export interface RunScreengraphScreen {
  readonly id: string;
  readonly name: string;
  readonly basis: ScreenBasis;
  readonly anchors: readonly string[];
  readonly example: { readonly shot: string; readonly position: number };
  readonly visits: readonly { readonly index: number; readonly position: number; readonly planStep: number; readonly title: string; readonly shot: string }[];
  readonly stays: number;
  readonly setupOnly: boolean;
}

/** One action between two screens, with every time the run took it. */
export interface RunScreengraphMove {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly move: ScreenMoveKind;
  readonly label: string;
  readonly firstVisit: boolean;
  readonly taken: readonly { readonly index: number; readonly position: number; readonly planStep: number; readonly shot: string; readonly untracked: number }[];
}

/** screengraph.json: one run's screens and the moves between them. */
export interface RunScreengraph {
  readonly runId: string;
  readonly scope: { readonly app: string | null };
  readonly coverage: {
    readonly captures: number;
    readonly tracked: number;
    readonly missing: readonly { readonly position: number; readonly planStep: number; readonly title: string; readonly why: string }[];
    readonly stopped: { readonly position: number; readonly reason: "slow-stop" | "timeout" | "budget"; readonly ms: number | null } | null;
  };
  readonly screens: readonly RunScreengraphScreen[];
  readonly moves: readonly RunScreengraphMove[];
  readonly start: { readonly to: string; readonly positions: readonly number[]; readonly label: string } | null;
  readonly end: { readonly from: string; readonly failed: boolean; readonly position: number | null; readonly title: string | null; readonly shot: string | null } | null;
}

/** One live screen of the whole app. `example` is null when the API sent none the page can load. */
export interface RunAppScreen {
  readonly id: string;
  readonly name: string;
  readonly basis: ScreenBasis;
  readonly anchors: readonly string[];
  readonly example: { readonly runId: string; readonly shot: string; readonly position: number } | null;
  readonly firstSeen: { readonly runId: string; readonly at: string } | null;
  readonly lastSeen: { readonly runId: string; readonly at: string } | null;
  readonly runs: number;
  readonly starts: number;
}

export interface RunAppMove {
  readonly from: string;
  readonly to: string;
  readonly move: ScreenMoveKind;
  readonly label: string;
  readonly runs: number;
  readonly firstAt: string;
}

/** GET /v1/x/runs/{runId}/app-map: the team's map of the app, and where each of this run's screens sits on it. */
export interface RunAppMapView {
  readonly app: string;
  readonly map: { readonly runs: number; readonly screens: readonly RunAppScreen[]; readonly moves: readonly RunAppMove[] };
  readonly placements: Readonly<Record<string, { readonly screen: string; readonly how: AppPlacementHow; readonly score: number | null } | null>>;
}

/** Evidence the page reads. The open package does not call the hosted API. */
export interface RunClient {
  readonly accessMode?: "full" | "history-only";
  readonly nativeFrames?: NativeFrameClient;
  loadScreenshots(runId: string, evidenceIds: readonly string[]): Promise<readonly RunScreenshot[] | RunScreenshotGallery>;
  loadReplayVideo(runId: string, attempt?: number): Promise<ReplayVideo>;
  getLiveView(runId: string): Promise<LiveViewCapability>;
  loadDebugger(runId: string, type: "console" | "network"): Promise<readonly BrowserDebuggerRecord[]>;
  readActivity?(runId: string): Promise<RunActivitySnapshot>;
  /** The run's screengraph, or null when it has none (older runs, other lanes, a host without the route). */
  loadScreengraph?(runId: string): Promise<RunScreengraph | null>;
  /** The app map with this run's placements, or null when the run isn't on one. */
  loadAppMap?(runId: string): Promise<RunAppMapView | null>;
  /** Optional host bridge for #537 CopilotKit actions and #538 screen-graph.v0 APIs. */
  readonly screengraphBackend?: ScreengraphBackendBridge;
  loadMetrics(runId: string): Promise<BrowserMetrics>;
  getFeedback(runId: string): Promise<RunFeedback | null>;
  setFeedback(runId: string, useful: boolean): Promise<RunFeedback>;
}

export interface RunTestStep {
  readonly id: string;
  readonly position: number;
  readonly type: string;
  readonly instruction: string;
  readonly enabled: boolean;
  /** Host note for this step, such as "replayed · 0 model calls". */
  readonly note?: string | null;
}

export interface RunTest {
  readonly name: string;
  readonly enabled: boolean;
  readonly steps: readonly RunTestStep[];
}

export interface RunPageState {
  readonly kind: "loading" | "error" | "ready";
  readonly forbidden: boolean;
  readonly message: string;
  readonly connection: RunConnection;
  readonly warning: string | null;
  readonly run: Run | null;
  readonly events: readonly RunEvent[];
  readonly stepPresentations?: readonly StepPresentation[];
  readonly capturedPlan?: boolean;
}

/**
 * An exploration shown on the Run page: QA.army looks around a website before a Test exists.
 * It is not a Run of a Test, so the page shows no verdict, no Rerun and no recording. The host supplies the words.
 */
export interface RunExploration {
  /** False once the browser has stopped. The last picture stays on screen. */
  readonly active: boolean;
  readonly label: string;
  readonly detail: string;
}

/** A diagnostic tab. Omit one to hide that panel. Labels are the host's words. */
export interface EvidencePanel {
  readonly id: "console" | "network" | "screengraph" | "metrics";
  readonly label: string;
}

/** One row in the metrics panel. The host supplies the label and the value. */
export interface RunMetric {
  readonly label: string;
  readonly value: string;
}
