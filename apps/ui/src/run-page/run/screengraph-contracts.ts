// Wire contract types, SSE parser, ID validators, and screen-graph.v0 adapter
// aligned with QA-army/platform#535 (#536, #537, #538, #540, #541).

import type {
  RunScreengraph,
  RunScreengraphMove,
  RunScreengraphScreen,
} from './model';

export const COPILOT_CONTRACT_VERSION = 'qa.army.copilot.v0' as const;
export const COPILOT_AGENT_ID = 'qa' as const;
export const COPILOT_PROTOCOL_VERSION = '1.0' as const;
export const JOURNEY_SLOTS = [1, 2, 3, 5, 10, 15, 25] as const;

export type CopilotAvailability = 'available' | 'planned';
export type ExecutionPlatform = 'web' | 'ios' | 'android' | 'desktop' | 'mac';

export type CopilotActionName =
  | 'create_test_from_intent'
  | 'run_test'
  | 'get_run_status'
  | 'get_run_evidence'
  | 'list_critical_journeys'
  | 'start_screen_graph'
  | 'get_screen_graph'
  | 'list_personas'
  | 'file_bug'
  | 'verify_regression'
  | 'get_agent_readiness_score';

export type RunStatusName =
  | 'READY'
  | 'QUEUED'
  | 'PROVISIONING'
  | 'RUNNING'
  | 'PASSED'
  | 'FAILED'
  | 'ERROR'
  | 'CANCELLED';

export type StepResultName = 'passed' | 'not_reported';
export type BugSeverityName = 'P0' | 'P1' | 'P2' | 'P3';

export interface PlanSnapshot {
  readonly id: 'FREE' | 'HOBBY' | 'STARTUP' | 'BOOST';
  readonly name: 'Free' | 'Hobby' | 'Startup' | 'Boost';
  readonly price_usd_month: number;
  readonly max_saved_tests: number | null;
  readonly included_runs: number;
}

export interface EvidenceRef {
  readonly evidence_id: string;
  readonly media_type: string;
  readonly sha256: string;
  readonly byte_size: number;
  readonly captured_at: string;
}

export interface CopilotStepResult {
  readonly step_id: string;
  readonly position: number;
  readonly instruction: string;
  readonly result: StepResultName;
}

export interface CopilotRunState {
  readonly run_id: string;
  readonly test_id: string;
  readonly project_id: string;
  readonly status: RunStatusName;
  readonly terminal: boolean;
  readonly attempt: number;
  readonly steps: readonly CopilotStepResult[];
}

export interface CopilotEvidenceState {
  readonly run_id: string;
  readonly ready: boolean;
  readonly screenshots: readonly EvidenceRef[];
  readonly video: EvidenceRef | null;
  readonly console: readonly EvidenceRef[];
  readonly network: readonly EvidenceRef[];
}

export type ScreenGraphStatus = 'RUNNING' | 'COMPLETED' | 'FAILED';

export type ScreenGraphEventType =
  | 'screen_graph.started'
  | 'screen_graph.node_added'
  | 'screen_graph.edge_added'
  | 'screen_graph.screen.updated'
  | 'screen_graph.completed'
  | 'screen_graph.failed';

/** Optional Gemini Decision 2 annotation from PR #541. May be absent. */
export interface ScreenModelNote {
  readonly model_id: string;
  readonly screen_class: 'app' | 'auth' | 'docs' | 'marketing' | 'other' | 'pricing';
  readonly next_action: string;
  readonly confidence: number;
  readonly rationale: string;
}

export interface ScreenInteractiveElementV0 {
  readonly role: string;
  readonly name: string;
  readonly selector: string | null;
  readonly semantic_target: string | null;
  readonly kind: 'link' | 'button' | 'input' | 'other';
}

export interface ScreenNodeV0 {
  readonly id: string;
  readonly url: string;
  readonly route: string;
  readonly title: string;
  readonly platform: ExecutionPlatform;
  readonly screenshot: {
    readonly evidence_id: string;
    readonly sha256: string;
    readonly media_type: 'image/png';
  } | null;
  readonly fingerprint: {
    readonly algorithm: 'sha256-structural-v0';
    readonly value: string;
    readonly dom_outline: string;
    readonly accessibility_outline: string;
  };
  readonly interactive_elements: readonly ScreenInteractiveElementV0[];
  readonly model_note?: ScreenModelNote;
}

export interface ScreenPage<T> {
  readonly items: readonly T[];
  readonly next_after: string | null;
}

export interface ScreenNodeDetailV0 extends ScreenNodeV0 {
  readonly elements: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly role: string;
    readonly name: string;
    readonly selector: string | null;
    readonly semantic_target: string | null;
    readonly kind: 'link' | 'button' | 'input' | 'other';
  }>;
  readonly states: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly name: string;
    readonly fingerprint: string;
  }>;
  readonly decisions: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly summary: string;
    readonly model: string | null;
  }>;
  readonly outcome_checks: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly name: string;
    readonly status: 'verified' | 'failed';
    readonly assertion: string;
  }>;
  readonly evidence: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly kind: 'screenshot' | 'dom_snapshot' | 'accessibility_snapshot' | 'log';
    readonly sha256: string;
    readonly ref: string | null;
  }>;
  readonly journeys: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly catalog_journey_id: string | null;
    readonly journey_id: string | null;
    readonly step_index: number;
  }>;
  readonly personas: ScreenPage<{
    readonly id: string;
    readonly screen_id: string;
    readonly project_persona_id: string | null;
    readonly catalog_persona_id: string | null;
  }>;
}

export interface TransitionEdgeV0 {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly action: 'click' | 'type' | 'navigate';
  readonly target: {
    readonly selector: string | null;
    readonly semantic_target: string | null;
  };
  readonly preconditions: readonly string[];
}

export interface ScreenGraphEventV0 {
  readonly type: ScreenGraphEventType;
  readonly graph_id: string;
  readonly occurred_at: string;
  readonly sequence: number;
  readonly screen_id?: string;
  readonly edge_id?: string;
  readonly message?: string;
}

export interface ScreenGraphV0 {
  readonly schema_version: 'screen-graph.v0';
  readonly id: string;
  readonly app_id: string;
  readonly run_id: string;
  readonly created_at: string;
  readonly status: ScreenGraphStatus;
  readonly start_url: string;
  readonly platform: ExecutionPlatform;
  readonly bounds: { readonly max_depth: number; readonly page_budget: number };
  readonly auth: {
    readonly persona_id: string | null;
    readonly test_account_id: string | null;
    readonly session_applied: boolean;
  };
  readonly coverage: {
    readonly screens: number;
    readonly edges: number;
    readonly pages_visited: number;
    readonly pages_deduped: number;
    readonly depth_reached: number;
  };
  readonly screens: readonly ScreenNodeV0[];
  readonly edges: readonly TransitionEdgeV0[];
  readonly journeys: readonly {
    readonly id: string;
    readonly name: string;
    readonly edge_ids: readonly string[];
    readonly to_screen_id: string;
  }[];
  readonly events: readonly ScreenGraphEventV0[];
  readonly error: string | null;
}

export interface ScreenGraphStartInput {
  readonly app_id: string;
  readonly start_url?: string;
  readonly platform?: 'web';
  readonly max_depth?: number;
  readonly page_budget?: number;
  readonly persona_id?: string;
  readonly test_account_id?: string;
}

export interface ProductPersona {
  readonly id: string;
  readonly name: string;
  readonly context: string;
  readonly goals: readonly string[];
  readonly pains: readonly string[];
  readonly platforms_tested: readonly string[];
  readonly qa_army_usage: { readonly surfaces: readonly string[]; readonly description: string };
  readonly plan_fit: string;
  readonly success_signal: string;
  readonly pillars: readonly string[];
}

export interface ProductJourneyStep {
  readonly order: number;
  readonly screen_id: string;
  readonly action: string;
  readonly transition_id?: string | null;
  readonly next_screen_id?: string | null;
}

export interface ProductJourney {
  readonly id: string;
  readonly rank: number;
  readonly name: string;
  readonly persona_ids: readonly string[];
  readonly goal: string;
  readonly priority: string;
  readonly pillars: readonly string[];
  readonly surfaces: readonly string[];
  readonly preconditions: readonly string[];
  readonly steps: readonly ProductJourneyStep[];
  readonly expected_outcome: string;
  readonly success_criteria: readonly string[];
  readonly evidence: readonly string[];
  readonly platforms: readonly string[];
  readonly notes: string;
}

export interface CriticalJourneysOutput {
  readonly project_id: string;
  readonly slots: readonly number[];
  readonly tiers: Readonly<Record<string, readonly string[]>>;
  readonly journeys: readonly ProductJourney[];
}

export interface PersonasOutput {
  readonly project_id: string;
  readonly personas: readonly ProductPersona[];
}

export interface ScreenGraphActionOutput {
  readonly screen_graph: ScreenGraphV0;
  readonly duplicate?: true;
}

export interface PersonaSummary {
  readonly id: string;
  readonly name: string;
}

export interface JourneySummary {
  readonly id: string;
  readonly name: string;
  readonly goal: string;
  readonly rank: number;
}

export interface CopilotSharedState {
  readonly schema: 'qa.army.copilot.state.v0';
  readonly project_id: string | null;
  readonly plan: PlanSnapshot | null;
  readonly run: CopilotRunState | null;
  readonly evidence: CopilotEvidenceState | null;
  readonly screen_graph: ScreenGraphV0 | null;
  readonly personas: readonly PersonaSummary[];
  readonly journeys: readonly JourneySummary[];
  readonly journey_slots: readonly number[];
  readonly last_action: { readonly name: string; readonly status: 'ok' | 'error' | 'planned' } | null;
}

export interface CopilotToolSuccess<T = unknown> {
  readonly schema: 'qa.army.copilot.result.v0';
  readonly ok: true;
  readonly action: CopilotActionName;
  readonly output: T;
}

export interface CopilotToolFailure {
  readonly schema: 'qa.army.copilot.result.v0';
  readonly ok: false;
  readonly action: string;
  readonly error: {
    readonly code:
      | 'validation_error'
      | 'conflict'
      | 'not_found'
      | 'forbidden'
      | 'dependency_unavailable'
      | 'plan_upgrade_required'
      | 'planned'
      | string;
    readonly message: string;
  };
}

export type CopilotToolResult<T = unknown> = CopilotToolSuccess<T> | CopilotToolFailure;

export interface RunProgressEvent {
  readonly schema: 'qa.army.copilot.event.v0';
  readonly run_id: string;
  readonly status: RunStatusName;
  readonly terminal: boolean;
  readonly attempt: number;
}

export interface StepResultEvent extends CopilotStepResult {
  readonly schema: 'qa.army.copilot.event.v0';
  readonly run_id: string;
}

export interface EvidenceReadyEvent {
  readonly schema: 'qa.army.copilot.event.v0';
  readonly run_id: string;
  readonly ready: boolean;
  readonly screenshots: number;
  readonly video: boolean;
  readonly console: number;
  readonly network: number;
}

export interface CopilotActionInfo {
  readonly name: CopilotActionName;
  readonly description: string;
  readonly enabled: boolean;
  readonly availability: CopilotAvailability;
  readonly input_schema?: unknown;
  readonly output_schema?: unknown;
}

export interface CopilotInfoResponse {
  readonly version: string;
  readonly protocol: 'ag-ui';
  readonly protocolVersion: '1.0';
  readonly mode: 'single-route';
  readonly agents: { readonly qa: { readonly name?: string; readonly description?: string } };
  readonly actions: readonly CopilotActionInfo[];
}

export interface AgUiEvent {
  readonly type: string;
  readonly timestamp?: number;
  readonly threadId?: string;
  readonly runId?: string;
  readonly protocolVersion?: string;
  readonly toolCallId?: string;
  readonly toolCallName?: string;
  readonly parentMessageId?: string;
  readonly delta?: string;
  readonly messageId?: string;
  readonly role?: string;
  readonly name?: string;
  readonly value?: unknown;
  readonly content?: string;
  readonly snapshot?: CopilotSharedState;
  readonly result?: CopilotToolResult;
}

export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
}

export interface QuotaProblem extends Problem {
  readonly reason?: string;
  readonly byok_integrations_url?: string;
  readonly upgrade_url?: string;
}

export interface ScreenNodeCollectionCursors {
  readonly elements_after?: string;
  readonly states_after?: string;
  readonly decisions_after?: string;
  readonly outcome_checks_after?: string;
  readonly evidence_after?: string;
  readonly journeys_after?: string;
  readonly personas_after?: string;
}

export interface CopilotActionExecution<T = unknown> {
  readonly result: CopilotToolResult<T>;
  readonly assistantText: string;
  readonly snapshot: CopilotSharedState | null;
  readonly events: readonly AgUiEvent[];
  readonly progressEvents: readonly RunProgressEvent[];
  readonly stepResults: readonly StepResultEvent[];
  readonly evidenceReady: readonly EvidenceReadyEvent[];
}

/** Host-provided bridge keeping HTTP origin/auth out of @qa-army/ui. */
export interface ScreengraphBackendBridge {
  readonly projectId?: string | null;
  readonly testId?: string | null;
  getCopilotInfo?(): Promise<CopilotInfoResponse>;
  runCopilotAction<T = unknown>(
    action: CopilotActionName,
    input: Record<string, unknown>,
    options?: {
      readonly threadId?: string;
      readonly idempotencyKey?: string;
      readonly promptText?: string;
      readonly onEvent?: (event: AgUiEvent) => void;
    },
  ): Promise<CopilotActionExecution<T>>;
  startScreenGraph?(
    input: ScreenGraphStartInput,
    idempotencyKey?: string,
  ): Promise<{ readonly screen_graph: ScreenGraphV0; readonly duplicate?: true }>;
  getScreenGraph?(graphId: string): Promise<ScreenGraphV0>;
  readScreenNode?(
    graphId: string,
    screenId: string,
    cursors?: ScreenNodeCollectionCursors,
    limit?: number,
  ): Promise<ScreenNodeDetailV0>;
}

const PROJECT_PERSONA_HANDLE_RE = /^per_[a-f0-9]{32}$/;
const CATALOG_PERSONA_ID_RE = /^persona_[a-z0-9_]+$/;
const COLLECTION_CURSOR_RE = /^[a-z]{3}_[a-f0-9]{32}$/;

/** Project persona handle (per_<32hex>) accepted by POST /v1/screen-graphs. */
export function isProjectPersonaHandle(value: string): boolean {
  return PROJECT_PERSONA_HANDLE_RE.test(value);
}

/** Catalog Persona ID (persona_<slug>) returned by list_personas and list_critical_journeys. */
export function isCatalogPersonaId(value: string): boolean {
  return CATALOG_PERSONA_ID_RE.test(value);
}

/** Collection page cursor (<3 lowercase>_<32hex>) for screen node detail GETs. */
export function isValidCollectionCursor(value: string): boolean {
  return COLLECTION_CURSOR_RE.test(value);
}

/** Parse a buffered AG-UI 1.0 SSE document (`data: {...}\n\n` frames) per PR #537. */
export function parseCopilotSseFrames<T = unknown>(sseText: string): CopilotActionExecution<T> {
  const events: AgUiEvent[] = [];
  const progressEvents: RunProgressEvent[] = [];
  const stepResults: StepResultEvent[] = [];
  const evidenceReady: EvidenceReadyEvent[] = [];
  let toolResult: CopilotToolResult<T> | null = null;
  let snapshot: CopilotSharedState | null = null;
  let assistantText = '';

  for (const frame of sseText.split(/\r?\n\r?\n/)) {
    const dataLines = frame
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length === 0) continue;

    let parsed: AgUiEvent;
    try {
      parsed = JSON.parse(dataLines.join('\n')) as AgUiEvent;
    } catch {
      continue;
    }
    events.push(parsed);

    if (parsed.type === 'TOOL_CALL_RESULT' && typeof parsed.content === 'string') {
      try {
        toolResult = JSON.parse(parsed.content) as CopilotToolResult<T>;
      } catch {
        // Ignore malformed content; fallback to RUN_FINISHED.result if present.
      }
    } else if (parsed.type === 'TEXT_MESSAGE_CONTENT' && typeof parsed.delta === 'string') {
      assistantText += parsed.delta;
    } else if (parsed.type === 'STATE_SNAPSHOT' && parsed.snapshot) {
      snapshot = parsed.snapshot;
    } else if (parsed.type === 'CUSTOM' && parsed.value && typeof parsed.value === 'object') {
      if (parsed.name === 'qa.run.progress') {
        progressEvents.push(parsed.value as RunProgressEvent);
      } else if (parsed.name === 'qa.step.result') {
        stepResults.push(parsed.value as StepResultEvent);
      } else if (parsed.name === 'qa.evidence.ready') {
        evidenceReady.push(parsed.value as EvidenceReadyEvent);
      }
    } else if (parsed.type === 'RUN_FINISHED' && parsed.result && !toolResult) {
      toolResult = parsed.result as CopilotToolResult<T>;
    }
  }

  if (!toolResult) {
    throw new Error('Copilot stream ended without a TOOL_CALL_RESULT payload.');
  }

  return {
    result: toolResult,
    assistantText: assistantText.trim(),
    snapshot,
    events,
    progressEvents,
    stepResults,
    evidenceReady,
  };
}

function shortScreenName(screen: ScreenNodeV0): string {
  const titleHead = screen.title.split('|')[0]?.split('—')[0]?.trim() ?? '';
  if (titleHead.length > 0 && titleHead.length <= 28) return titleHead;
  if (screen.route === '/' || !screen.route) return titleHead || 'Home';
  const seg = screen.route.replace(/^\/+|\/+$/g, '').split('/')[0] ?? screen.route;
  return seg.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Project a #538 `screen-graph.v0` document onto the layout primitives consumed by RunScreengraph
 * so live crawled graphs and Run maps share one interactive canvas.
 */
export function screenGraphV0ToRunScreengraph(
  sg: ScreenGraphV0,
  fallbackShotsByRoute: Readonly<Record<string, string>> = {},
): RunScreengraph {
  const screens: RunScreengraphScreen[] = sg.screens.map((screen, index) => {
    const shotId = screen.screenshot?.evidence_id ?? fallbackShotsByRoute[screen.route] ?? `crawl_${screen.id}`;
    const anchors = screen.interactive_elements
      .map(el => el.semantic_target || el.name || el.selector || '')
      .filter(Boolean)
      .slice(0, 12);

    return {
      id: screen.id,
      name: shortScreenName(screen),
      basis: anchors.length > 0 ? 'testids' : 'labels',
      anchors,
      example: { shot: shotId, position: index + 1 },
      visits: [
        {
          index,
          position: index + 1,
          planStep: index + 1,
          title: `${screen.route || '/'} · ${screen.title}`.slice(0, 88),
          shot: shotId,
        },
      ],
      stays: 1,
      setupOnly: false,
    };
  });

  const screenById = new Map(screens.map(s => [s.id, s]));
  const moves: RunScreengraphMove[] = sg.edges.map((edge, index) => {
    const targetScreen = screenById.get(edge.to);
    const label = (edge.target.semantic_target || edge.target.selector || edge.action).slice(0, 36);
    return {
      key: `${edge.from}->${edge.to}`,
      from: edge.from,
      to: edge.to,
      move: edge.action === 'type' || edge.action === 'click' || edge.action === 'navigate' ? 'act' : 'act',
      label,
      firstVisit: true,
      taken: [
        {
          index: index + 1,
          position: targetScreen?.example.position ?? index + 1,
          planStep: targetScreen?.example.position ?? index + 1,
          shot: targetScreen?.example.shot ?? `crawl_${edge.to}`,
          untracked: 0,
        },
      ],
    };
  });

  const firstScreen = screens[0];
  const lastScreen = screens[screens.length - 1];

  return {
    runId: sg.run_id,
    scope: { app: sg.start_url },
    coverage: {
      captures: sg.coverage.screens,
      tracked: sg.coverage.pages_visited,
      missing: [],
      stopped: null,
    },
    screens,
    moves,
    start: firstScreen ? { to: firstScreen.id, positions: [1], label: `Start · ${sg.start_url}` } : null,
    end: lastScreen
      ? {
          from: lastScreen.id,
          failed: sg.status === 'FAILED',
          position: screens.length,
          title: sg.status === 'FAILED' ? (sg.error ?? 'Crawl failed') : `Crawl ${sg.coverage.screens} screens`,
          shot: lastScreen.example.shot,
        }
      : null,
  };
}
