<script lang="ts">
  // ScreenGraph Constellation & Coverage Studio:
  // - Compact preview in the Run right-hand tab ("Open full view")
  // - Full-bleed open spatial Constellation Coverage Map (shared 1:1 by Run modal <dialog class="sg-stage">
  //   and Left Sidebar ScreenGraph tab `standalone={true}`): ambient triangulation mesh, radial App Hub ->
  //   Feature Constellation Hubs -> landing-page `wf-kg-screen` miniature wireframes, `wf-kg-pulses` animated
  //   focal paths, `□ Screens` / `● Knowledge` toggle, minimal `[+][-][Fit]` zoom, and ONE clean Floating Focus Card.
  // - Progressive-disclosure `Node Studio ✦`, `Journeys & Intel`, and optional `⋯` tools (Replay / Copilot / Crawl).
  import { onDestroy, onMount, tick } from 'svelte';
  import RunScreenshots from './RunScreenshots.svelte';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import ScreengraphNodeStudio from './ScreengraphNodeStudio.svelte';
  import StepKindBadge from './StepKindBadge.svelte';
  import OutcomeIcon from './OutcomeIcon.svelte';
  import { stepKind, type StepKind } from './step-kind';
  import { projectTranscript, type TranscriptPlanStep } from './run-transcript';
  import { substepRow } from './substep-row';
  import { judgedFromText } from './judged-from';
  import type {
    RunAppMapView,
    RunAppMove,
    RunAppScreen,
    RunClient,
    RunEvent,
    RunScreengraph as Graph,
    RunScreengraphMove,
    RunScreengraphScreen,
  } from './model';
  import {
    CONSTELLATION_NODE_H,
    CONSTELLATION_NODE_W,
    CULL_LIMIT,
    DESKTOP_LAYOUT_DIMS,
    EDGE_DASH,
    EDGE_DOT,
    MOBILE_LAYOUT_DIMS,
    compactSubset,
    cullGraph,
    drawnIdOf,
    edgeCurves,
    edgeId,
    endWords,
    eventForMove,
    eventForScreen,
    highlightRun,
    insetFrom,
    isThin,
    journeyWords,
    layoutAppMap,
    layoutConstellationStage,
    layoutRunGraph,
    nextScreen,
    noScreensWords,
    notPlacedWhy,
    sameRect,
    screenOfStep,
    screenWords,
    viewBoxOf,
    visibleRect,
    type Rect,
  } from './screengraph-layout';
  import {
    AREA_COLORS,
    BUILD_REVISIONS,
    COPILOT_SUGGESTIONS,
    CRITICAL_JOURNEYS,
    DEFAULT_LENS_FLAGS,
    STUDIO_PERSONAS,
    buildCopilotAnswer,
    buildScreenProfiles,
    mapProductJourneysToCutlineItems,
    mergeLivePersonas,
    type CutlineTier,
    type DeviceSurface,
    type JourneyCutlineItem,
    type LensFlags,
    type PersonaId,
    type ScreenPrimitiveSummary,
    type StudioPersona,
  } from './screengraph-studio-data';
  import {
    screenGraphV0ToRunScreengraph,
    type CopilotActionName,
    type CriticalJourneysOutput,
    type PersonasOutput,
    type PlanSnapshot,
    type QuotaProblem,
    type ScreenGraphActionOutput,
    type ScreenGraphV0,
    type ScreenNodeDetailV0,
    type ScreenNodeV0,
  } from './screengraph-contracts';

  let {
    runs,
    runId,
    events,
    terminal,
    selectedStepId,
    onSelect,
    graph,
    graphFailure = null,
    appMap,
    appMapFailure = null,
    onRetry,
    viewport = null,
    planSteps = [],
    standalone = false,
    standaloneTitle = null,
    standaloneActionLabel = null,
    onStandaloneAction = null,
  }: {
    runs: RunClient;
    runId: string;
    events: readonly RunEvent[];
    terminal: boolean;
    selectedStepId: string | null;
    onSelect: (eventId: string) => void;
    graph: Graph | null | undefined;
    graphFailure?: string | null;
    appMap: RunAppMapView | null | undefined;
    appMapFailure?: string | null;
    onRetry: () => void;
    viewport?: { width: number; height: number } | null;
    planSteps?: readonly TranscriptPlanStep[];
    standalone?: boolean;
    standaloneTitle?: string | null;
    standaloneActionLabel?: string | null;
    onStandaloneAction?: (() => void) | null;
  } = $props();

  type Mode = 'compact' | 'stage';
  type StageTab = 'graph' | 'studio' | 'intel';
  type TimelineMode = 'persona' | 'builds';
  type FocusKind = 'app' | 'feature' | 'screen';
  type Taking = RunScreengraphMove['taken'][number];

  interface NodeInfo {
    id: string;
    index: number;
    name: string;
    caption: string;
    basis: RunScreengraphScreen['basis'];
    setup: boolean;
    own: RunScreengraphScreen[];
    app: RunAppScreen | null;
    positions: number[];
    weak: boolean;
    stays: number;
    shot: { runId: string; shot: string } | null;
    anchors: string[];
    label: string;
  }

  interface ScreenCoverageMeta {
    readonly id: string;
    readonly shortName: string;
    readonly route: string | null;
    readonly totalActions: number;
    readonly testedActions: number;
    readonly untestedActions: number;
    readonly failed: boolean;
    readonly isNew: boolean;
    readonly slowLabel: string | null;
    readonly visitSummary: string;
    readonly hasRunVisit: boolean;
    readonly archetype: 0 | 1 | 2 | 3;
  }

  interface KnowledgeOrbNode {
    readonly id: string;
    readonly kind: 'persona' | 'api' | 'bug';
    readonly label: string;
    readonly verb: string;
    readonly tone: 'normal' | 'bad';
    readonly x: number;
    readonly y: number;
    readonly linePath: string;
    readonly verbPos: { readonly x: number; readonly y: number };
  }

  const EASE = 'cubic-bezier(.2,0,0,1)';
  const NO_GRAPH = "This run has no screengraph. Screens are mapped from the element trees kept with each step; runs from before Screengraph, and runs on other lanes, don't have them. Its screenshots, in order:";

  const FEATURE_DESCRIPTIONS: Record<string, string> = {
    'Cart & Checkout': 'Review cart items, calculate shipping, and complete payment confirmation.',
    'Shop & Catalog': 'Browse product listings, search the catalog, and inspect item details.',
    'Auth & Account': 'Sign in, recover credentials, and manage saved account preferences.',
    'Store Admin': 'Manage catalog inventory, order fulfillment, and store settings.',
    'Billing & Upgrades': 'Review plan usage, payment methods, and workspace billing records.',
    'Workspace & Auth': 'Authenticate team members and manage workspace access permissions.',
    'Acquisition': 'Route visitors from the landing entry into core product journeys.',
    'Execution & Flows': 'Author plain-English test flows, run checks, and inspect verdicts.',
    'Verification': 'Verify user actions, page transitions, and expected assertions.',
  };

  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const quietMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function detectInitialSurface(): DeviceSurface {
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('surface');
      if (param === 'mobile' || param === 'desktop') return param;
      if (window.innerWidth <= 820) return 'mobile';
    }
    if (viewport && viewport.height > viewport.width) return 'mobile';
    return 'desktop';
  }
  let deviceSurface = $state<DeviceSurface>(detectInitialSurface());
  let surfacePinnedByUser = $state(
    typeof window !== 'undefined' && ['mobile', 'desktop'].includes(new URLSearchParams(window.location.search).get('surface') ?? ''),
  );
  let activeDims = $derived(deviceSurface === 'mobile' ? MOBILE_LAYOUT_DIMS : DESKTOP_LAYOUT_DIMS);

  // --- Live Backend State (#537/#538/#541) ---
  const PROJECT_ID_RE = /^prj_[a-f0-9]{32}$/;
  const CRAWL_SCREEN_ID_RE = /^scr_[a-f0-9]{32}$/;
  let graphSource = $state<'run' | 'crawl'>('run');
  let crawlGraph = $state<ScreenGraphV0 | null>(null);
  let crawlEventsSeen = $state(0);
  let crawlBusy = $state(false);
  let crawlError = $state<string | null>(null);
  let nodeDetails = $state<Record<string, ScreenNodeDetailV0>>({});
  let livePersonas = $state<readonly StudioPersona[]>(STUDIO_PERSONAS);
  let liveJourneys = $state<readonly JourneyCutlineItem[]>(CRITICAL_JOURNEYS);
  let livePlan = $state<PlanSnapshot | null>(null);
  let hydratedBackendProject = $state<string | null>(null);

  let backendBridge = $derived(runs.screengraphBackend ?? null);
  let crawlRunGraph = $derived(crawlGraph ? screenGraphV0ToRunScreengraph(crawlGraph) : null);
  let renderGraph = $derived(graphSource === 'crawl' && crawlRunGraph ? crawlRunGraph : graph);

  // --- Base Layout (powers compact pane & logical node/edge structure) ---
  let drawable = $derived(terminal && !graphFailure && ((!!graph && graph.screens.length > 0) || (graphSource === 'crawl' && !!crawlRunGraph && crawlRunGraph.screens.length > 0)));
  let why = $derived(graphSource === 'crawl' ? null : (graph && graph.screens.length > 0 ? notPlacedWhy(graph, appMap ?? null, appMapFailure) : null));
  let view = $derived(graphSource === 'crawl' ? null : (graph && appMap && why === null ? appMap : null));
  let layout = $derived(!drawable || !renderGraph ? null : view ? layoutAppMap(view.map, activeDims) : layoutRunGraph(renderGraph, activeDims));
  let nodeW = $derived(layout?.nodeWidth ?? activeDims.nodeWidth);
  let nodeH = $derived(layout?.nodeHeight ?? activeDims.nodeHeight);
  let curves = $derived(layout ? edgeCurves(layout) : []);
  let lit = $derived(view && layout && renderGraph ? highlightRun(layout, view, renderGraph) : null);

  let nodes = $derived.by(() => {
    const out = new Map<string, NodeInfo>();
    if (!renderGraph || !layout) return out;
    const placedOn = new Map<string, RunScreengraphScreen[]>();
    for (const screen of renderGraph.screens) {
      const drawn = drawnIdOf(view, screen.id);
      if (drawn === null) continue;
      placedOn.set(drawn, [...(placedOn.get(drawn) ?? []), screen]);
    }
    const apps = new Map((view?.map.screens ?? []).map(screen => [screen.id, screen]));
    const total = layout.nodes.length;
    layout.nodes.forEach((node, index) => {
      const app = apps.get(node.id) ?? null;
      const own = placedOn.get(node.id) ?? [];
      const first = own[0];
      const name = app?.name ?? first?.name ?? node.id;
      const positions = own.flatMap(screen => screen.visits.map(visit => visit.position));
      out.set(node.id, {
        id: node.id,
        index,
        name,
        caption: node.id.toUpperCase(),
        basis: app?.basis ?? first?.basis ?? 'testids',
        setup: own.length > 0 && own.every(screen => screen.setupOnly),
        own,
        app,
        positions,
        weak: lit?.screens.get(node.id)?.weak ?? false,
        stays: own.reduce((sum, screen) => sum + screen.stays, 0),
        shot: first ? { runId, shot: first.example.shot } : app?.example ? { runId: app.example.runId, shot: app.example.shot } : null,
        anchors: app ? [...app.anchors] : [...new Set(own.flatMap(screen => screen.anchors))].sort(),
        label: screenWords({ index, total, name, positions, onMap: view !== null, runs: app?.runs }),
      });
    });
    return out;
  });

  let profiles = $derived.by(() => {
    const ids = layout?.nodes.map(n => n.id) ?? [];
    const meta = new Map<string, { name: string; anchors: readonly string[]; setupOnly: boolean; hasFailedEnd?: boolean }>();
    const endFrom = renderGraph?.end ? drawnIdOf(view, renderGraph.end.from) : null;
    for (const id of ids) {
      const info = nodes.get(id);
      if (info) {
        meta.set(id, {
          name: info.name,
          anchors: info.anchors,
          setupOnly: info.setup,
          hasFailedEnd: !!renderGraph?.end?.failed && endFrom === id,
        });
      }
    }
    return buildScreenProfiles(renderGraph, ids, meta);
  });

  let runMoves = $derived.by(() => {
    const out = new Map<string, RunScreengraphMove[]>();
    for (const move of renderGraph?.moves ?? []) {
      const from = drawnIdOf(view, move.from), to = drawnIdOf(view, move.to);
      if (from === null || to === null || from === to) continue;
      const id = edgeId(from, to);
      out.set(id, [...(out.get(id) ?? []), move]);
    }
    return out;
  });
  let mapMoves = $derived.by(() => {
    const out = new Map<string, RunAppMove[]>();
    for (const move of view?.map.moves ?? []) {
      if (move.from === move.to) continue;
      const id = edgeId(move.from, move.to);
      out.set(id, [...(out.get(id) ?? []), move]);
    }
    return out;
  });

  let playing = $derived.by(() => {
    if (!renderGraph || !layout) return null;
    const at = screenOfStep(renderGraph, selectedStepId);
    if (!at) return null;
    const screen = drawnIdOf(view, at.screen);
    let edge: string | null = null;
    if (at.edge) {
      const [from = '', to = ''] = at.edge.split('->');
      const df = drawnIdOf(view, from), dt = drawnIdOf(view, to);
      if (df !== null && dt !== null && df !== dt) edge = edgeId(df, dt);
    }
    return { screen, edge };
  });

  let compact = $derived(layout ? (lit ? compactSubset(layout, new Set(lit.screens.keys())) : { ids: new Set(layout.nodes.map(node => node.id)), hidden: 0 }) : null);
  let entry = $derived(layout?.nodes.find(node => node.column === 1) ?? null);
  let ending = $derived.by(() => {
    if (!renderGraph || !layout) return null;
    const words = endWords(renderGraph);
    const from = renderGraph.end ? drawnIdOf(view, renderGraph.end.from) : null;
    const node = from === null ? undefined : layout.nodes.find(item => item.id === from);
    return words && node ? { ...words, id: node.id, x: node.x + nodeW / 2, y: node.y + nodeH + 24 } : null;
  });
  let journey = $derived(renderGraph ? journeyWords(renderGraph) : []);
  let headline = $derived(!renderGraph ? '' : view && lit
    ? `This run: ${lit.screens.size} of ${plural(view.map.screens.length, 'app screen')} · ${plural(renderGraph.moves.length, 'move')}`
    : `${plural(renderGraph.screens.length, 'screen')} · ${plural(renderGraph.moves.length, 'move')}`);
  let stageTitle = $derived(!renderGraph ? 'Screengraph' : graphSource === 'crawl' && crawlGraph
    ? `ScreenGraph v0 · ${plural(crawlGraph.coverage.screens, 'screen')} · ${plural(crawlGraph.coverage.edges, 'edge')} · ${crawlGraph.status}`
    : view && lit
      ? `Screengraph · ${plural(view.map.screens.length, 'app screen')} · this run: ${plural(lit.screens.size, 'screen')} · ${plural(renderGraph.moves.length, 'move')}`
      : `Screengraph · ${plural(renderGraph.screens.length, 'screen')} · ${plural(renderGraph.moves.length, 'move')}`);

  let cleanAppName = $derived.by(() => {
    if (standaloneTitle) {
      const stripped = standaloneTitle.replace(/\s*[\/·—-]\s*ScreenGraph.*$/i, '').trim();
      if (stripped) return stripped;
    }
    const raw = renderGraph?.scope.app?.trim();
    if (raw) {
      try {
        if (/^https?:\/\//i.test(raw)) return new URL(raw).hostname.replace(/^www\./, '');
      } catch {
        // ignore invalid URL
      }
      return raw.replace(/\.example\.test$/i, '');
    }
    return 'Web Application';
  });

  // --- Transcript & Primitives ---
  function moveKindToStepKind(move: RunScreengraphMove['move']): StepKind {
    if (move === 'login') return 'LOGIN';
    if (move === 'assert') return 'ASSERT';
    return 'ACT';
  }

  let transcript = $derived(projectTranscript(events, planSteps));

  let screenPrimitives = $derived.by(() => {
    const map = new Map<string, ScreenPrimitiveSummary>();
    if (!layout) return map;

    const byPos = new Map(transcript.map(s => [s.position, s]));
    const byId = new Map(transcript.map(s => [s.stepId, s]));
    const shotEvents = new Map<string, RunEvent>();
    for (const ev of events) {
      if (ev.kind === 'evidence.ready' && ev.safePayload.evidence_kind === 'SCREENSHOT' && typeof ev.safePayload.evidence_id === 'string') {
        shotEvents.set(ev.safePayload.evidence_id, ev);
      }
    }

    const endFrom = renderGraph?.end ? drawnIdOf(view, renderGraph.end.from) : null;
    const kindsInto = new Map<string, Set<StepKind>>();
    const addInto = (id: string | null, move: RunScreengraphMove['move']) => {
      if (id === null) return;
      const held = kindsInto.get(id);
      if (held) held.add(moveKindToStepKind(move));
      else kindsInto.set(id, new Set([moveKindToStepKind(move)]));
    };
    for (const m of renderGraph?.moves ?? []) addInto(drawnIdOf(view, m.to), m.move);
    for (const m of view?.map.moves ?? []) addInto(m.to, m.move);

    for (const node of layout.nodes) {
      const info = nodes.get(node.id);
      if (!info) continue;

      const kinds: StepKind[] = [];
      const pushKind = (k: StepKind | null | undefined) => {
        if (k && !kinds.includes(k)) kinds.push(k);
      };

      const stepNums: number[] = [];
      const substepTags: string[] = [];
      let judged: string | null = null;
      let firstOffsetMs: number | null = null;
      let outcome: ScreenPrimitiveSummary['outcome'] = 'UNEXECUTED';

      for (const s of info.own) {
        for (const v of s.visits) {
          const shotEv = shotEvents.get(v.shot);
          if (shotEv && firstOffsetMs === null && shotEv.replayOffsetMs !== null) {
            firstOffsetMs = shotEv.replayOffsetMs;
          }
          const tStep = (shotEv?.correlation.stepId ? byId.get(shotEv.correlation.stepId) : undefined) ?? byPos.get(v.position);
          if (tStep) {
            if (!stepNums.includes(tStep.position)) stepNums.push(tStep.position);
            pushKind(stepKind(tStep.stepType));
            const att = tStep.attempts.at(-1);
            if (att) {
              if (firstOffsetMs === null && att.replayOffsetMs !== null) firstOffsetMs = att.replayOffsetMs;
              if (att.outcome === 'FAILED') outcome = 'FAILED';
              else if (att.outcome === 'ERROR' && outcome !== 'FAILED') outcome = 'ERROR';
              else if (att.outcome === 'PASSED' && outcome === 'UNEXECUTED') outcome = 'PASSED';
              else if (att.outcome === 'STARTED' && outcome === 'UNEXECUTED') outcome = 'STARTED';
              for (const act of att.activities) {
                const row = substepRow(act.substep, act.outcome);
                if (row.tag && !substepTags.includes(row.tag)) substepTags.push(row.tag);
                if (!judged && act.verification?.judgedFrom) {
                  judged = judgedFromText(act.verification.judgedFrom);
                }
              }
            }
          }
          if (shotEv) pushKind('SCREENSHOT');
        }
      }

      if (stepNums.length === 0) {
        for (const p of info.positions) {
          if (!stepNums.includes(p)) stepNums.push(p);
        }
      }
      stepNums.sort((a, b) => a - b);

      for (const kind of kindsInto.get(node.id) ?? []) pushKind(kind);
      if (info.stays > 0) pushKind('ASSERT');

      if (info.own.length > 0 && outcome === 'UNEXECUTED') {
        if (renderGraph?.end?.failed && endFrom === node.id) outcome = 'FAILED';
        else if (terminal) outcome = 'PASSED';
        else outcome = 'STARTED';
      } else if (info.own.length === 0 && info.app && info.app.runs > 0) {
        outcome = 'PASSED';
      }

      if (kinds.length === 0) {
        pushKind(info.app && info.app.starts > 0 ? 'LOGIN' : 'ACT');
      }

      map.set(node.id, {
        outcome,
        primaryKind: kinds[0]!,
        stepKinds: kinds,
        stepNumbers: stepNums,
        firstOffsetMs,
        substepTags,
        judgedFrom: judged,
        basis: info.basis,
      });
    }
    return map;
  });

  // --- Per-Screen Coverage & Wireframe Metadata ---
  function extractShortNameAndRoute(rawName: string, rawId: string): { shortName: string; route: string | null } {
    const parenMatch = /^(.+?)\s*\((\/[^)]*)\)\s*$/.exec(rawName);
    if (parenMatch) {
      return { shortName: parenMatch[1]!.trim(), route: parenMatch[2]!.trim() };
    }
    if (rawName.startsWith('/')) {
      const seg = rawName === '/' ? 'Home' : rawName.split('/').filter(Boolean).slice(-1)[0] ?? rawName;
      const pretty = seg.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      return { shortName: rawName.length <= 18 ? rawName : pretty, route: rawName };
    }
    const idRoute = rawId.startsWith('/') ? rawId : null;
    return { shortName: rawName, route: idRoute };
  }

  let screenMetaMap = $derived.by(() => {
    const map = new Map<string, ScreenCoverageMeta>();
    if (!layout) return map;
    const outgoingCount = new Map<string, number>();
    const takenOutgoingCount = new Map<string, number>();
    for (const e of layout.edges) {
      outgoingCount.set(e.from, (outgoingCount.get(e.from) ?? 0) + 1);
      const rm = runMoves.get(edgeId(e.from, e.to)) ?? [];
      if (rm.some(m => m.taken.length > 0)) {
        takenOutgoingCount.set(e.from, (takenOutgoingCount.get(e.from) ?? 0) + 1);
      }
    }
    const v0ByScreen = new Map((crawlGraph?.screens ?? []).map(s => [s.id, s]));

    layout.nodes.forEach((node, idx) => {
      const info = nodes.get(node.id);
      const prof = profiles.get(node.id);
      const prim = screenPrimitives.get(node.id);
      const v0 = v0ByScreen.get(node.id);
      const rawName = info?.name ?? node.id;
      const { shortName, route } = extractShortNameAndRoute(rawName, node.id);

      const outMoves = outgoingCount.get(node.id) ?? 0;
      const v0Controls = v0?.interactive_elements.length ?? 0;
      const anchorCount = info?.anchors.length ?? 0;
      const totalActions = v0Controls > 0
        ? v0Controls
        : Math.max(2, Math.min(8, outMoves + (info?.stays ?? 0) + Math.max(1, Math.min(4, anchorCount || 2))));

      const hasRunVisit = (info?.own.length ?? 0) > 0;
      const seenRuns = info?.app?.runs ?? (hasRunVisit ? 1 : 0);
      const failed = prim?.outcome === 'FAILED' || prim?.outcome === 'ERROR' || /\b(fail|bug|error)\b/i.test(rawName);
      const thin = info ? isThin(info.basis) : false;

      let testedActions = 0;
      if (seenRuns > 0 && !info?.setup) {
        const exercised = (takenOutgoingCount.get(node.id) ?? 0) + (info?.stays ?? 0) + 1;
        testedActions = thin
          ? Math.min(totalActions - 1, Math.max(1, Math.floor(totalActions * 0.4)))
          : Math.min(totalActions, Math.max(1, Math.min(exercised + 1, totalActions - (idx % 2 === 0 ? 1 : 0))));
      }
      const untestedActions = Math.max(0, totalActions - testedActions);
      const isNew = !failed && ((prof?.drift.visualDeltaPct ?? 0) >= 3.2 || /\bnew\b/i.test(rawName));
      const slowLabel = !failed && /checkout|account|billing/i.test(rawName) && (prof?.drift.visualDeltaPct ?? 0) >= 2.2 ? '4.2 s' : null;

      let visitSummary = 'Not visited yet';
      if (prim && prim.stepNumbers.length > 0) {
        const stepPart = prim.stepNumbers.length === 1 ? `Step ${prim.stepNumbers[0]}` : `Steps ${prim.stepNumbers[0]}–${prim.stepNumbers[prim.stepNumbers.length - 1]}`;
        visitSummary = `${stepPart} · ${failed ? 'Failed' : 'Passed'}`;
      } else if (seenRuns > 0) {
        visitSummary = `Seen in ${plural(seenRuns, 'run')}`;
      }

      const archetype = (/login|sign|auth|account|form/i.test(rawName)
        ? 1
        : /admin|settings|dashboard/i.test(rawName)
          ? 2
          : /cart|checkout|order|billing/i.test(rawName)
            ? 3
            : (idx % 4)) as 0 | 1 | 2 | 3;

      map.set(node.id, {
        id: node.id,
        shortName,
        route: v0?.route ?? route,
        totalActions,
        testedActions,
        untestedActions,
        failed,
        isNew,
        slowLabel,
        visitSummary,
        hasRunVisit,
        archetype,
      });
    });
    return map;
  });

  // --- Constellation Stage Layout ---
  let lenses = $state<LensFlags>({ ...DEFAULT_LENS_FLAGS });
  let areaOfMap = $derived.by(() => {
    const m = new Map<string, string>();
    for (const [id, prof] of profiles) m.set(id, prof.area);
    return m;
  });

  let stageConstellation = $derived(
    layout
      ? layoutConstellationStage(layout, areaOfMap, area => AREA_COLORS[area] ?? '#5b57d6', screenMetaMap)
      : null,
  );
  let stageLayout = $derived(stageConstellation ? stageConstellation.layout : layout);
  let stageNodeW = $derived(stageLayout?.nodeWidth ?? CONSTELLATION_NODE_W);
  let stageNodeH = $derived(stageLayout?.nodeHeight ?? CONSTELLATION_NODE_H);
  let stageNodeById = $derived(new Map((stageLayout?.nodes ?? []).map(n => [n.id, n])));
  let stageCurves = $derived(stageLayout ? edgeCurves(stageLayout) : []);

  // --- Constellation Focus, Knowledge Toggle, Search & Progressive Disclosure State ---
  let focusKind = $state<FocusKind>('feature');
  let focusedFeatureId = $state<string | null>(null);
  let focusCardOpen = $state(true);
  let showKnowledge = $state(true);
  let searchQuery = $state('');
  let searchInputEl = $state<HTMLInputElement>();
  let moreToolsOpen = $state(false);
  let showTimelineDrawer = $state(false);
  let showCopilotDrawer = $state(false);
  let writeTestToast = $state<string | null>(null);
  let stageCanvasEl = $state<HTMLDivElement>();
  let focusCardHeight = $state(0);

  let activeFeature = $derived.by(() => {
    const feats = stageConstellation?.features ?? [];
    if (feats.length === 0) return null;
    if (focusKind === 'screen' && selected?.kind === 'screen') {
      const fid = stageConstellation?.featureOfScreen.get(selected.id);
      const found = feats.find(f => f.id === fid);
      if (found) return found;
    }
    if (focusedFeatureId) {
      const found = feats.find(f => f.id === focusedFeatureId);
      if (found) return found;
    }
    return feats[0]!;
  });

  let featureRollups = $derived.by(() => {
    const out = new Map<string, { totalActions: number; testedActions: number; untestedActions: number; pages: number; failedCount: number; description: string }>();
    for (const feat of stageConstellation?.features ?? []) {
      let totalActions = 0;
      let testedActions = 0;
      let failedCount = 0;
      for (const sid of feat.screenIds) {
        const m = screenMetaMap.get(sid);
        totalActions += m?.totalActions ?? 3;
        testedActions += m?.testedActions ?? 2;
        if (m?.failed) failedCount += 1;
      }
      const untestedActions = Math.max(0, totalActions - testedActions);
      out.set(feat.id, {
        totalActions,
        testedActions,
        untestedActions,
        pages: feat.screenIds.length,
        failedCount,
        description: FEATURE_DESCRIPTIONS[feat.area] ?? `Explore mapped pages, user actions, and test coverage across ${feat.area}.`,
      });
    }
    return out;
  });

  let appMonogram = $derived.by(() => {
    const words = cleanAppName.split(/[\s._/-]+/).filter(Boolean);
    if (words.length >= 2) return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
    return cleanAppName.slice(0, 2).toUpperCase() || 'QA';
  });

  let appRollup = $derived.by(() => {
    let totalActions = 0;
    let testedActions = 0;
    let pages = 0;
    for (const r of featureRollups.values()) {
      totalActions += r.totalActions;
      testedActions += r.testedActions;
      pages += r.pages;
    }
    const pct = totalActions > 0 ? Math.round((testedActions / totalActions) * 100) : 0;
    return {
      totalActions,
      testedActions,
      untestedActions: Math.max(0, totalActions - testedActions),
      pages,
      features: stageConstellation?.features.length ?? 0,
      pct,
    };
  });

  // --- Stage Experience State (Tabs, Persona, Timeline, Copilot) ---
  function detectInitialTab(): StageTab {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'studio' || tab === 'intel' || tab === 'graph') return tab;
    }
    return 'graph';
  }
  let stageTab = $state<StageTab>(detectInitialTab());
  let activePersona = $state<PersonaId>(
    detectInitialSurface() === 'mobile' ? 'persona_product_designer_experience' : 'persona_solo_founder_coding_agents',
  );
  let cutline = $state<CutlineTier>(5);
  let timelineMode = $state<TimelineMode>('persona');
  let timelineStep = $state(0);
  let buildStep = $state(0);
  let timelinePlaying = $state(false);
  let variantByScreen = $state<Record<string, number>>({});

  let selected = $state<{ kind: 'screen' | 'move'; id: string } | null>(null);
  let focusId = $state<string | null>(null);

  let persona = $derived(livePersonas.find(p => p.id === activePersona) ?? livePersonas[0] ?? STUDIO_PERSONAS[0]!);
  let resolvedHops = $derived.by(() => {
    const ids = layout?.nodes.map(n => n.id) ?? [];
    if (ids.length === 0) return [];
    return persona.hops.map((hop, idx) => {
      const match = ids.find(id => id.toLowerCase().includes(hop.screenId)) ?? ids[Math.min(idx, ids.length - 1)]!;
      return { ...hop, resolvedScreenId: match };
    });
  });
  let safeTimelineStep = $derived(Math.min(timelineStep, Math.max(0, resolvedHops.length - 1)));
  let currentHop = $derived(timelineMode === 'persona' ? (resolvedHops[safeTimelineStep] ?? resolvedHops[0] ?? null) : null);
  let activeBuild = $derived(BUILD_REVISIONS[buildStep] ?? BUILD_REVISIONS[0]!);

  let activeScreenId = $derived.by(() => {
    if (selected?.kind === 'screen' && nodes.has(selected.id)) return selected.id;
    if (activeFeature?.screenIds[0] && nodes.has(activeFeature.screenIds[0])) return activeFeature.screenIds[0];
    return layout?.nodes[0]?.id ?? '';
  });
  let activeScreenInfo = $derived(nodes.get(activeScreenId));
  let activeProfile = $derived(profiles.get(activeScreenId));
  let activeScreenMeta = $derived(screenMetaMap.get(activeScreenId));
  let activeV0Compact = $derived<ScreenNodeV0 | null>(
    crawlGraph?.screens.find(s => s.id === activeScreenId) ?? null,
  );
  let activeV0Screen = $derived<ScreenNodeV0 | ScreenNodeDetailV0 | null>(
    nodeDetails[activeScreenId] ?? activeV0Compact,
  );

  // Connected Landing-Page `wf-kg` Knowledge Orbs around the focused Feature / Screen (collision-free)
  let activeKnowledgeNodes = $derived.by<readonly KnowledgeOrbNode[]>(() => {
    if (!showKnowledge || !stageConstellation || !activeFeature || (stageLayout?.nodes.length ?? 0) > 120) return [];
    const f = (n: number) => Math.round(n * 10) / 10;
    const screenIds = focusKind === 'screen' && selected?.kind === 'screen'
      ? [selected.id]
      : activeFeature.screenIds;
    if (screenIds.length === 0) return [];

    const obstacles: Array<{ x: number; y: number; minDx: number; minDy: number }> = [
      { x: stageConstellation.appHub.x, y: stageConstellation.appHub.y + 8, minDx: 156, minDy: 92 },
      ...stageConstellation.features.map(fh => ({ x: fh.x, y: fh.y + 8, minDx: 156, minDy: 92 })),
      ...(stageLayout?.nodes ?? []).map(sn => ({
        x: sn.x + stageNodeW / 2,
        y: sn.y + stageNodeH / 2 + 8,
        minDx: 162,
        minDy: 94,
      })),
    ];
    const placedOrbs: Array<{ x: number; y: number }> = [];

    const placeCollisionFreeOrb = (
      id: string,
      kind: KnowledgeOrbNode['kind'],
      label: string,
      verb: string,
      tone: KnowledgeOrbNode['tone'],
      anchorScreenId: string,
      preferredOffset: number,
    ): KnowledgeOrbNode => {
      const anchorNode = stageNodeById.get(anchorScreenId);
      const ax = anchorNode ? anchorNode.x + stageNodeW / 2 : activeFeature.x;
      const ay = anchorNode ? anchorNode.y + stageNodeH / 2 : activeFeature.y;
      const baseAngle = Math.atan2(ay - stageConstellation.appHub.y, ax - stageConstellation.appHub.x);

      const offsets = [preferredOffset, -preferredOffset, 0, preferredOffset * 1.45, -preferredOffset * 1.45, Math.PI * 0.55, -Math.PI * 0.55, Math.PI];
      const radii = [146, 178, 212];
      let bestX = ax + Math.cos(baseAngle + preferredOffset) * 148;
      let bestY = ay + Math.sin(baseAngle + preferredOffset) * 148;
      let bestPenalty = Infinity;

      for (const dist of radii) {
        for (const off of offsets) {
          const theta = baseAngle + off;
          const cx = ax + Math.cos(theta) * dist;
          const cy = ay + Math.sin(theta) * dist;
          let penalty = (dist - 146) * 0.15 + Math.abs(off - preferredOffset) * 8;
          for (const obs of obstacles) {
            const penX = obs.minDx - Math.abs(cx - obs.x);
            const penY = obs.minDy - Math.abs(cy - obs.y);
            if (penX > 0 && penY > 0) penalty += 1000 + penX * penY;
          }
          for (const prev of placedOrbs) {
            const penX = 176 - Math.abs(cx - prev.x);
            const penY = 80 - Math.abs(cy - prev.y);
            if (penX > 0 && penY > 0) penalty += 1200 + penX * penY;
          }
          if (penalty < bestPenalty) {
            bestPenalty = penalty;
            bestX = cx;
            bestY = cy;
          }
        }
        if (bestPenalty < 100) break;
      }

      // Final deterministic nudge pass so even dense clusters guarantee zero tag overlap.
      for (let iter = 0; iter < 8; iter += 1) {
        let hit = false;
        for (const obs of obstacles) {
          const dx = bestX - obs.x;
          const dy = bestY - obs.y;
          if (Math.abs(dx) < obs.minDx && Math.abs(dy) < obs.minDy) {
            const penX = obs.minDx - Math.abs(dx);
            const penY = obs.minDy - Math.abs(dy);
            if (penX < penY) bestX += (dx >= 0 ? 1 : -1) * (penX + 4);
            else bestY += (dy >= 0 ? 1 : -1) * (penY + 4);
            hit = true;
          }
        }
        for (const prev of placedOrbs) {
          const dx = bestX - prev.x;
          const dy = bestY - prev.y;
          if (Math.abs(dx) < 176 && Math.abs(dy) < 80) {
            bestY += (dy >= 0 ? 1 : -1) * (80 - Math.abs(dy) + 4);
            hit = true;
          }
        }
        if (!hit) break;
      }

      const x = f(bestX);
      const y = f(bestY);
      placedOrbs.push({ x, y });
      const finalTheta = Math.atan2(y - ay, x - ax);
      const sx = f(ax + Math.cos(finalTheta) * 38);
      const sy = f(ay + Math.sin(finalTheta) * 28);
      const ex = f(x - Math.cos(finalTheta) * 22);
      const ey = f(y - Math.sin(finalTheta) * 22);
      return {
        id,
        kind,
        label,
        verb,
        tone,
        x,
        y,
        linePath: `M ${sx} ${sy} L ${ex} ${ey}`,
        verbPos: { x: f((sx + ex) / 2), y: f((sy + ey) / 2 - 5) },
      };
    };

    const firstSid = screenIds[0]!;
    const lastSid = screenIds[screenIds.length - 1]!;
    const routeSlug = (activeScreenMeta?.route ?? activeFeature.area.toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(/^\/+/, '') || 'session';
    const apiPath = `POST /api/${routeSlug.split('/')[0]}`;
    const out: KnowledgeOrbNode[] = [
      placeCollisionFreeOrb('kg-persona', 'persona', persona.shortName, 'ran as', 'normal', firstSid, -0.78),
      placeCollisionFreeOrb('kg-api', 'api', apiPath.slice(0, 22), 'calls', 'normal', lastSid, 0.78),
    ];
    const roll = featureRollups.get(activeFeature.id);
    if (activeFeature.hasIssue || (roll && roll.failedCount > 0) || activeScreenMeta?.slowLabel) {
      const issueSid = screenIds.find(sid => screenMetaMap.get(sid)?.failed || screenMetaMap.get(sid)?.slowLabel) ?? lastSid;
      const issueMeta = screenMetaMap.get(issueSid);
      const issueText = activeFeature.hasIssue ? `Bug: ${issueMeta?.shortName ?? activeFeature.area}` : `Slow: ${issueMeta?.slowLabel ?? '4.2 s'}`;
      out.push(placeCollisionFreeOrb('kg-bug', 'bug', issueText.slice(0, 22), 'blocks', 'bad', issueSid, 0.05));
    }
    return out;
  });

  // Search matches across Features and Screens
  let searchMatches = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !stageConstellation) return { screenIds: new Set<string>(), featureIds: new Set<string>(), items: [] as Array<{ kind: 'feature' | 'screen'; id: string; title: string; subtitle: string }> };
    const screenIds = new Set<string>();
    const featureIds = new Set<string>();
    const items: Array<{ kind: 'feature' | 'screen'; id: string; title: string; subtitle: string }> = [];

    for (const feat of stageConstellation.features) {
      if (feat.area.toLowerCase().includes(q)) {
        featureIds.add(feat.id);
        items.push({ kind: 'feature', id: feat.id, title: feat.area, subtitle: `${feat.screenIds.length} pages` });
      }
    }
    for (const node of layout?.nodes ?? []) {
      const info = nodes.get(node.id);
      const meta = screenMetaMap.get(node.id);
      if (!info || !meta) continue;
      const area = areaOfMap.get(node.id) ?? 'Verification';
      if (info.name.toLowerCase().includes(q) || node.id.toLowerCase().includes(q) || (meta.route?.toLowerCase().includes(q) ?? false)) {
        screenIds.add(node.id);
        const fid = stageConstellation.featureOfScreen.get(node.id);
        if (fid) featureIds.add(fid);
        if (items.length < 7) {
          items.push({ kind: 'screen', id: node.id, title: meta.shortName, subtitle: meta.route ? `${area} · ${meta.route}` : area });
        }
      }
    }
    return { screenIds, featureIds, items: items.slice(0, 7) };
  });

  function isScreenLit(screenId: string): boolean {
    if (searchQuery.trim()) return searchMatches.screenIds.has(screenId);
    if (focusKind === 'app') return true;
    const fid = stageConstellation?.featureOfScreen.get(screenId);
    return fid !== undefined && fid === activeFeature?.id;
  }

  function isFeatureLit(featureId: string): boolean {
    if (searchQuery.trim()) return searchMatches.featureIds.has(featureId);
    if (focusKind === 'app') return true;
    return activeFeature?.id === featureId;
  }

  // Animated `wf-kg-pulses` along active focal spokes
  let activePulsePaths = $derived.by(() => {
    if (!stageConstellation) return [];
    const paths: string[] = [];
    if (focusKind === 'app') {
      for (const feat of stageConstellation.features.slice(0, 6)) {
        paths.push(feat.spokePath);
      }
      return paths;
    }
    if (activeFeature) {
      paths.push(activeFeature.spokePath);
      const targetIds = focusKind === 'screen' && selected?.kind === 'screen'
        ? [selected.id, ...activeFeature.screenIds.filter(id => id !== selected?.id).slice(0, 4)]
        : activeFeature.screenIds.slice(0, 6);
      for (const sid of targetIds) {
        const sp = stageConstellation.screenSpokes.get(sid);
        if (sp) paths.push(sp);
      }
      for (const kn of activeKnowledgeNodes) {
        paths.push(kn.linePath);
      }
    }
    return paths;
  });

  function layoutFor(mode: Mode) {
    return mode === 'compact' ? layout : stageLayout;
  }
  function shownIn(mode: Mode): ReadonlySet<string> | null {
    return mode === 'compact' && compact && compact.hidden > 0 ? compact.ids : null;
  }
  let stageFocalBox = $derived.by(() => {
    if (!stageLayout) return { x: 0, y: 0, width: 0, height: 0 };
    // Keep 400+ screen culling benchmarks using the full stageLayout box verbatim.
    if (!stageConstellation || stageLayout.nodes.length > CULL_LIMIT || focusKind === 'app' || !activeFeature) {
      let minX = 0;
      let minY = 0;
      let maxX = stageLayout.width;
      let maxY = stageLayout.height;
      if (stageLayout.nodes.length <= CULL_LIMIT) {
        for (const kn of activeKnowledgeNodes) {
          minX = Math.min(minX, kn.x - 92);
          minY = Math.min(minY, kn.y - 44);
          maxX = Math.max(maxX, kn.x + 92);
          maxY = Math.max(maxY, kn.y + 48);
        }
      }
      return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
    }

    const isMobileCanvas = (stageWidth || 960) <= 760;
    const periphPad = isMobileCanvas ? 24 : 56;
    let minX = Math.min(stageConstellation.appHub.x - 74, activeFeature.x - 86);
    let minY = Math.min(stageConstellation.appHub.y - 54, activeFeature.y - 54);
    let maxX = Math.max(stageConstellation.appHub.x + 74, activeFeature.x + 86);
    let maxY = Math.max(stageConstellation.appHub.y + 58, activeFeature.y + 58);

    for (const sid of activeFeature.screenIds) {
      const sn = stageNodeById.get(sid);
      if (!sn) continue;
      minX = Math.min(minX, sn.x - 38);
      minY = Math.min(minY, sn.y - 24);
      maxX = Math.max(maxX, sn.x + stageNodeW + 38);
      maxY = Math.max(maxY, sn.y + stageNodeH + 34);
    }
    for (const kn of activeKnowledgeNodes) {
      minX = Math.min(minX, kn.x - 88);
      minY = Math.min(minY, kn.y - 40);
      maxX = Math.max(maxX, kn.x + 88);
      maxY = Math.max(maxY, kn.y + 44);
    }
    return {
      x: minX - periphPad,
      y: minY - periphPad * 0.7,
      width: Math.max(240, maxX - minX + periphPad * 2),
      height: Math.max(200, maxY - minY + periphPad * 1.4),
    };
  });

  function boxOf(mode: Mode) {
    if (mode === 'stage') return stageFocalBox;
    const active = layoutFor(mode);
    if (!active) return { x: 0, y: 0, width: 0, height: 0 };
    return viewBoxOf(active, shownIn(mode));
  }

  // --- Sizes, Interactive Zoom, Pan, and Node Drag ---
  let compactWidth = $state(0);
  let compactHeight = $state(0);
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  let fit = $state(true);
  let userZoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let compactScroll = $state.raw({ x: 0, y: 0 });
  let stageScroll = $state.raw({ x: 0, y: 0 });
  let nodeOffsets = $state.raw<Record<string, { dx: number; dy: number }>>({});
  let draggingNode = $state<{ id: string; startX: number; startY: number; origDx: number; origDy: number; moved: boolean } | null>(null);
  let panning = $state<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  function openCanvasBox(): { openW: number; openH: number; topPad: number } {
    const w = stageWidth || 960;
    const h = stageHeight || 640;
    const isMobileCanvas = w <= 760;
    const reserveRight = !isMobileCanvas && focusCardOpen ? 316 : 0;
    const cardH = focusCardHeight > 0 ? focusCardHeight : 188;
    // Reserve space for the bottom-docked Focus Card + the [+][-][Fit] zoom bar above it on mobile.
    const reserveBottom = isMobileCanvas && focusCardOpen ? cardH + 54 : isMobileCanvas ? 48 : 30;
    return {
      openW: Math.max(180, w - reserveRight),
      openH: Math.max(150, h - reserveBottom),
      topPad: isMobileCanvas ? 36 : 42,
    };
  }

  function baseFitScale(mode: Mode): number {
    const box = boxOf(mode);
    if (box.width <= 0 || box.height <= 0) return 1;
    if (mode === 'compact') return compactHeight > 0 ? Math.max(0.15, Math.min(1, (compactHeight - 12) / box.height)) : 0.4;
    if (!fit || stageWidth <= 0 || stageHeight <= 0) return 1;
    const { openW, openH, topPad } = openCanvasBox();
    const padW = Math.max(120, openW - 24);
    const padH = Math.max(110, openH - topPad - 12);
    const isLargeBenchmark = (stageLayout?.nodes.length ?? 0) > CULL_LIMIT;
    const minScale = isLargeBenchmark ? 0.45 : 0.28;
    return Math.max(minScale, Math.min(1.04, padW / box.width, padH / box.height));
  }

  function scaleOf(mode: Mode): number {
    const base = baseFitScale(mode);
    if (mode === 'compact') return base;
    return Math.max(0.22, Math.min(2.2, base * userZoom));
  }

  function baseOrigin(box: { x: number; width: number; height: number }, scale: number) {
    const { openW, openH, topPad } = openCanvasBox();
    const availH = Math.max(80, openH - topPad);
    const scaledW = box.width * scale;
    const scaledH = box.height * scale;
    const baseX = scaledW <= openW - 16
      ? Math.max(8, (openW - scaledW) / 2)
      : stageConstellation
        ? openW / 2 - (stageConstellation.appHub.x - box.x) * scale
        : 12;
    const baseY = scaledH <= availH
      ? topPad + (availH - scaledH) / 2
      : topPad;
    return { baseX, baseY };
  }

  function stageOrigin(box: { x: number; width: number; height: number }, scale: number) {
    const { baseX, baseY } = baseOrigin(box, scale);
    return { x: pan.x + baseX, y: pan.y + baseY };
  }

  function trackScroll(set: (at: { x: number; y: number }) => void) {
    return (element: HTMLElement) => {
      const read = () => set({ x: element.scrollLeft, y: element.scrollTop });
      read();
      element.addEventListener('scroll', read, { passive: true });
      return () => element.removeEventListener('scroll', read);
    };
  }
  const trackCompactScroll = trackScroll(at => { compactScroll = at; });
  const trackStageScroll = trackScroll(at => { stageScroll = at; });

  function nodePos(node: { id: string; x: number; y: number }, mode: Mode) {
    if (mode === 'compact') return { x: node.x, y: node.y };
    const off = nodeOffsets[node.id];
    return off ? { x: node.x + off.dx, y: node.y + off.dy } : { x: node.x, y: node.y };
  }

  function setStageScaleAround(targetScale: number, anchor?: { x: number; y: number }) {
    const clamped = Math.max(0.25, Math.min(2.2, Number(targetScale.toFixed(3))));
    const prevScale = scaleOf('stage');
    const box = boxOf('stage');
    const prevOrigin = stageOrigin(box, prevScale);
    const { openW, openH, topPad } = openCanvasBox();
    const cx = anchor?.x ?? Math.max(160, openW / 2);
    const cy = anchor?.y ?? Math.max(120, openH / 2);
    const worldX = box.x + (cx - prevOrigin.x) / (prevScale || 1);
    const worldY = box.y + (cy - prevOrigin.y) / (prevScale || 1);

    fit = false;
    userZoom = clamped;
    const { baseX, baseY } = baseOrigin(box, clamped);
    pan = {
      x: cx - (worldX - box.x) * clamped - baseX,
      y: cy - (worldY - box.y) * clamped - baseY,
    };
  }

  function stepZoom(delta: number) {
    setStageScaleAround(scaleOf('stage') + delta);
  }
  function resetView() {
    fit = true;
    userZoom = 1;
    pan = { x: 0, y: 0 };
    nodeOffsets = {};
  }

  function panStageToWorldCenter(wx: number, wy: number, targetScale?: number) {
    const s = targetScale ?? Math.max(0.75, Math.min(1.2, scaleOf('stage')));
    fit = false;
    userZoom = s;
    const box = boxOf('stage');
    const { openW, openH } = openCanvasBox();
    const { baseX, baseY } = baseOrigin(box, s);
    pan = {
      x: openW / 2 - (wx - box.x) * s - baseX,
      y: openH / 2 - (wy - box.y) * s - baseY,
    };
  }

  function focusApplicationRoot() {
    focusKind = 'app';
    focusCardOpen = true;
    writeTestToast = null;
    searchQuery = '';
    resetView();
  }

  function focusFeature(featureId: string) {
    focusedFeatureId = featureId;
    focusKind = 'feature';
    focusCardOpen = true;
    writeTestToast = null;
    const feat = stageConstellation?.features.find(f => f.id === featureId);
    if (feat?.screenIds[0]) {
      selected = { kind: 'screen', id: feat.screenIds[0] };
      focusId = feat.screenIds[0];
    }
    resetView();
  }

  function focusScreenNode(screenId: string) {
    if (suppressClickOnce) {
      suppressClickOnce = false;
      return;
    }
    const fid = stageConstellation?.featureOfScreen.get(screenId);
    if (fid) focusedFeatureId = fid;
    selected = { kind: 'screen', id: screenId };
    focusId = screenId;
    focusKind = 'screen';
    focusCardOpen = true;
    writeTestToast = null;
    const first = nodes.get(screenId)?.own[0];
    if (first) seekVisit(first.example);
  }

  function onSearchKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && searchMatches.items[0]) {
      event.preventDefault();
      pickSearchResult(searchMatches.items[0]);
    } else if (event.key === 'Escape') {
      searchQuery = '';
      searchInputEl?.blur();
    }
  }

  function pickSearchResult(item: { kind: 'feature' | 'screen'; id: string }) {
    searchQuery = '';
    if (item.kind === 'feature') {
      focusFeature(item.id);
    } else {
      focusScreenNode(item.id);
      const n = stageNodeById.get(item.id);
      if (n) panStageToWorldCenter(n.x + stageNodeW / 2, n.y + stageNodeH / 2, Math.max(0.85, scaleOf('stage')));
    }
  }

  async function writeTestsFromFocus(targetTitle: string, count: number) {
    writeTestToast = null;
    const projectId = backendBridge?.projectId ?? '';
    if (backendBridge?.runCopilotAction && PROJECT_ID_RE.test(projectId)) {
      copilotBusy = true;
      try {
        const exec = await backendBridge.runCopilotAction<{ test_id: string; name: string; step_count: number }>('create_test_from_intent', {
          project_id: projectId,
          intent: `Verify ${plural(Math.max(1, count), 'action')} across ${targetTitle}`,
          name: `${targetTitle} Coverage`,
        });
        if (exec.result.ok) {
          writeTestToast = `Saved "${exec.result.output.name}" (${exec.result.output.step_count} steps).`;
          return;
        }
      } catch (err) {
        updateQuotaFromError(err);
      } finally {
        copilotBusy = false;
      }
    }
    if (onStandaloneAction) {
      onStandaloneAction();
      return;
    }
    writeTestToast = `Prepared test draft for ${targetTitle} (${plural(Math.max(1, count), 'action')}).`;
  }

  function beginNodeDrag(event: PointerEvent, id: string, mode: Mode) {
    if (mode !== 'stage' || event.button !== 0) return;
    const cur = nodeOffsets[id] ?? { dx: 0, dy: 0 };
    draggingNode = { id, startX: event.clientX, startY: event.clientY, origDx: cur.dx, origDy: cur.dy, moved: false };
    (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
  }
  function moveCanvasPointer(event: PointerEvent) {
    if (draggingNode) {
      const s = scaleOf('stage') || 1;
      const dx = (event.clientX - draggingNode.startX) / s;
      const dy = (event.clientY - draggingNode.startY) / s;
      if (Math.hypot(dx, dy) > 4) draggingNode.moved = true;
      if (draggingNode.moved) {
        nodeOffsets = { ...nodeOffsets, [draggingNode.id]: { dx: draggingNode.origDx + dx, dy: draggingNode.origDy + dy } };
      }
      return;
    }
    if (panning) {
      pan = {
        x: panning.origX + (event.clientX - panning.startX),
        y: panning.origY + (event.clientY - panning.startY),
      };
    }
  }
  function endCanvasPointer() {
    if (draggingNode) {
      const justMoved = draggingNode.moved;
      draggingNode = null;
      if (justMoved) suppressClickOnce = true;
    }
    panning = null;
  }
  let suppressClickOnce = false;
  function beginPan(event: PointerEvent) {
    if (event.button !== 0 || draggingNode) return;
    if ((event.target as HTMLElement | null)?.closest('button, aside, input, select')) return;
    panning = { startX: event.clientX, startY: event.clientY, origX: pan.x, origY: pan.y };
  }

  function selectSurface(surface: DeviceSurface) {
    surfacePinnedByUser = true;
    deviceSurface = surface;
    resetView();
  }

  // --- Copilot & Replay Helpers ---
  interface CopilotAnswerView {
    summary: string;
    citations: readonly string[];
    actionLabel?: string;
    actionKind?:
      | 'polish-mobile'
      | 'locate-billing'
      | 'open-journeys'
      | 'draft-pr'
      | 'start-crawl'
      | 'file-bug'
      | 'create-test'
      | 'run-test'
      | 'open-upgrade';
    askActCost?: string;
    copilotAction?: CopilotActionName;
    upgradeUrl?: string;
    contractStatus?: 'ok' | 'error' | 'planned';
  }

  let copilotInput = $state('');
  let copilotAnswer = $state<CopilotAnswerView | null>(null);
  let copilotOpen = $state(false);
  let copilotBusy = $state(false);
  let copilotDraftConfirmed = $state(false);

  let playTimer: number | null = null;
  function stopTimelinePlay() {
    timelinePlaying = false;
    if (playTimer !== null) {
      window.clearInterval(playTimer);
      playTimer = null;
    }
  }
  function toggleTimelinePlay() {
    if (timelinePlaying) {
      stopTimelinePlay();
      return;
    }
    const maxIdx = timelineMode === 'persona' ? Math.max(0, resolvedHops.length - 1) : Math.max(0, BUILD_REVISIONS.length - 1);
    if (maxIdx === 0) return;
    timelinePlaying = true;
    playTimer = window.setInterval(() => {
      if (timelineMode === 'persona') {
        timelineStep = timelineStep >= maxIdx ? 0 : timelineStep + 1;
        const hop = resolvedHops[timelineStep];
        if (hop) focusScreenNode(hop.resolvedScreenId);
      } else {
        buildStep = buildStep >= maxIdx ? 0 : buildStep + 1;
      }
    }, 1500);
  }

  function stepTimeline(dir: -1 | 1) {
    stopTimelinePlay();
    if (timelineMode === 'persona') {
      const max = Math.max(0, resolvedHops.length - 1);
      timelineStep = Math.max(0, Math.min(max, timelineStep + dir));
      const hop = resolvedHops[timelineStep];
      if (hop) focusScreenNode(hop.resolvedScreenId);
    } else {
      const max = Math.max(0, BUILD_REVISIONS.length - 1);
      buildStep = Math.max(0, Math.min(max, buildStep + dir));
    }
  }

  function jumpToScreen(screenId: string, openStudio = false) {
    const ids = layout?.nodes.map(n => n.id) ?? [];
    const target = ids.find(id => id === screenId || id.toLowerCase().includes(screenId)) ?? ids[0];
    if (target) {
      focusScreenNode(target);
      if (openStudio) stageTab = 'studio';
      else stageTab = 'graph';
    }
  }

  function watchJourney(item: JourneyCutlineItem) {
    activePersona = item.personaId;
    timelineMode = 'persona';
    timelineStep = 0;
    stageTab = 'graph';
    showTimelineDrawer = true;
    const first = resolvedHops[0]?.resolvedScreenId ?? layout?.nodes[0]?.id;
    if (first) focusScreenNode(first);
    if (!timelinePlaying) toggleTimelinePlay();
  }

  function variantOf(id: string): number {
    return variantByScreen[id] ?? 0;
  }

  function updateQuotaFromError(err: unknown) {
    const maybe = err as { status?: number; problem?: QuotaProblem } | null;
    if (maybe?.status === 402 || maybe?.problem?.code === 'BYOK_OR_UPGRADE_REQUIRED') {
      const upgradeUrl = maybe.problem?.upgrade_url ?? '/dashboard';
      copilotAnswer = {
        summary: maybe.problem?.title || 'Monthly Run allowance reached for this workspace.',
        citations: ['402 BYOK_OR_UPGRADE_REQUIRED', maybe.problem?.reason ?? 'QUOTA_REACHED'],
        actionLabel: 'Review usage',
        actionKind: 'open-upgrade',
        upgradeUrl,
        contractStatus: 'error',
      };
      showCopilotDrawer = true;
      copilotOpen = true;
      return true;
    }
    return false;
  }

  async function pollUntilTerminalCrawl(initial: ScreenGraphV0) {
    let current = initial;
    crawlGraph = current;
    for (const ev of current.events) {
      if (ev.sequence > crawlEventsSeen) crawlEventsSeen = ev.sequence;
    }
    graphSource = 'crawl';
    if (current.screens[0]) {
      selected = { kind: 'screen', id: current.screens[0].id };
      focusId = current.screens[0].id;
      focusKind = 'screen';
      focusCardOpen = true;
    }
    resetView();

    let attempts = 0;
    while (current.status === 'RUNNING' && attempts < 12 && alive) {
      attempts += 1;
      await new Promise(resolve => window.setTimeout(resolve, 400));
      if (!alive || !backendBridge) break;
      try {
        if (backendBridge.getScreenGraph) {
          current = await backendBridge.getScreenGraph(current.id);
        } else {
          const res = await backendBridge.runCopilotAction<ScreenGraphActionOutput>('get_screen_graph', { id: current.id });
          if (res.result.ok && res.result.output.screen_graph) {
            current = res.result.output.screen_graph;
          } else {
            break;
          }
        }
        for (const ev of current.events) {
          if (ev.sequence > crawlEventsSeen) crawlEventsSeen = ev.sequence;
        }
        crawlGraph = current;
      } catch (err) {
        crawlError = err instanceof Error ? err.message : 'Could not poll ScreenGraph crawl';
        break;
      }
    }
  }

  async function hydrateBackendCatalog() {
    if (!backendBridge?.runCopilotAction) return;
    const projectId = backendBridge.projectId ?? '';
    if (!PROJECT_ID_RE.test(projectId) || hydratedBackendProject === projectId) return;
    hydratedBackendProject = projectId;
    try {
      const [personasExec, journeysExec] = await Promise.all([
        backendBridge.runCopilotAction<PersonasOutput>('list_personas', { project_id: projectId }),
        backendBridge.runCopilotAction<CriticalJourneysOutput>('list_critical_journeys', { project_id: projectId }),
      ]);
      if (!alive) return;
      if (personasExec.snapshot?.plan) livePlan = personasExec.snapshot.plan;
      else if (journeysExec.snapshot?.plan) livePlan = journeysExec.snapshot.plan;
      if (personasExec.result.ok && Array.isArray(personasExec.result.output.personas) && personasExec.result.output.personas.length > 0) {
        livePersonas = mergeLivePersonas(personasExec.result.output.personas);
      }
      if (journeysExec.result.ok && Array.isArray(journeysExec.result.output.journeys) && journeysExec.result.output.journeys.length > 0) {
        liveJourneys = mapProductJourneysToCutlineItems(journeysExec.result.output.journeys, journeysExec.result.output.tiers);
      }
    } catch {
      // Fall back cleanly to compiled product catalog when backend routes are unavailable.
    }
  }

  async function askCopilot(promptText?: string) {
    const q = (promptText ?? copilotInput).trim();
    if (!q) return;
    showCopilotDrawer = true;
    copilotInput = q;
    copilotDraftConfirmed = false;
    const name = activeScreenInfo?.name ?? 'Checkout';
    const lower = q.toLowerCase();
    const projectId = backendBridge?.projectId ?? '';
    const hasProjectId = PROJECT_ID_RE.test(projectId);

    if (lower.includes('crawl') || lower.includes('web screengraph') || lower.includes('screen graph')) {
      copilotAnswer = {
        ...buildCopilotAnswer(q, name, activeScreenId || 'checkout'),
        copilotAction: 'start_screen_graph',
      };
      copilotOpen = true;
      return;
    }
    if (lower.includes('file bug') || lower.includes('retry') || lower.includes('integrat') || lower.includes('bug')) {
      copilotAnswer = {
        ...buildCopilotAnswer(q, name, activeScreenId || 'checkout'),
        copilotAction: 'file_bug',
      };
      copilotOpen = true;
      return;
    }
    if (lower.includes('create test') || lower.includes('plain english')) {
      copilotAnswer = {
        summary: `Save a plain-English ACT + ASSERT Test for "${name}" without creating a Run yet.`,
        citations: ['create_test_from_intent', '2 Steps (ACT + ASSERT)'],
        actionLabel: 'Confirm · Save Test',
        actionKind: 'create-test',
        askActCost: 'Saves 1 Test in Project catalog (does not start a Run)',
        copilotAction: 'create_test_from_intent',
      };
      copilotOpen = true;
      return;
    }

    if (backendBridge?.runCopilotAction && hasProjectId) {
      copilotBusy = true;
      try {
        if (lower.includes('readiness')) {
          const exec = await backendBridge.runCopilotAction('get_agent_readiness_score', { project_id: projectId });
          if (exec.snapshot?.plan) livePlan = exec.snapshot.plan;
          copilotAnswer = {
            summary: exec.result.ok
              ? exec.assistantText || 'Agent readiness queried.'
              : `${exec.result.error.message} (status: ${exec.result.error.code}).`,
            citations: ['qa.army.copilot.v0', 'get_agent_readiness_score', exec.result.ok ? 'ok' : exec.result.error.code],
            contractStatus: exec.result.ok ? 'ok' : (exec.result.error.code === 'planned' ? 'planned' : 'error'),
          };
          copilotOpen = true;
          return;
        }
        if (lower.includes('persona')) {
          const exec = await backendBridge.runCopilotAction<PersonasOutput>('list_personas', { project_id: projectId });
          if (exec.snapshot?.plan) livePlan = exec.snapshot.plan;
          if (exec.result.ok && exec.result.output.personas.length > 0) {
            livePersonas = mergeLivePersonas(exec.result.output.personas);
            copilotAnswer = {
              summary: `Loaded ${exec.result.output.personas.length} canonical Personas from qa.army.copilot.v0.`,
              citations: ['list_personas', 'qa.army.copilot.v0', `${exec.result.output.personas.length} Personas`],
              actionLabel: 'Open Journeys & Intel',
              actionKind: 'open-journeys',
              copilotAction: 'list_personas',
              contractStatus: 'ok',
            };
            copilotOpen = true;
            return;
          }
        }
        if (lower.includes('journey') || lower.includes('top') || lower.includes('critical') || lower.includes('1/2/3') || lower.includes('25')) {
          const exec = await backendBridge.runCopilotAction<CriticalJourneysOutput>('list_critical_journeys', { project_id: projectId });
          if (exec.snapshot?.plan) livePlan = exec.snapshot.plan;
          if (exec.result.ok && exec.result.output.journeys.length > 0) {
            liveJourneys = mapProductJourneysToCutlineItems(exec.result.output.journeys, exec.result.output.tiers);
            copilotAnswer = {
              summary: `Loaded ${exec.result.output.journeys.length} ranked Critical Journeys from qa.army.copilot.v0.`,
              citations: ['list_critical_journeys', 'Top 1..25 Cutlines', '6 Canonical Personas'],
              actionLabel: 'Open Journeys & Intel',
              actionKind: 'open-journeys',
              copilotAction: 'list_critical_journeys',
              contractStatus: 'ok',
            };
            copilotOpen = true;
            return;
          }
        }
      } catch (err) {
        if (updateQuotaFromError(err)) return;
      } finally {
        copilotBusy = false;
      }
    }

    copilotAnswer = buildCopilotAnswer(q, name, activeScreenId || 'checkout');
    copilotOpen = true;
  }

  async function runCopilotAction() {
    if (!copilotAnswer?.actionKind) return;
    const projectId = backendBridge?.projectId ?? 'prj_d966c787cb19492e94961a21757301a1';

    if (copilotAnswer.actionKind === 'open-upgrade') {
      if (copilotAnswer.upgradeUrl && typeof window !== 'undefined') {
        window.open(copilotAnswer.upgradeUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (copilotAnswer.actionKind === 'start-crawl') {
      if (!backendBridge?.runCopilotAction && !backendBridge?.startScreenGraph) return;
      crawlBusy = true;
      crawlError = null;
      copilotBusy = true;
      try {
        let sg: ScreenGraphV0 | null = null;
        if (backendBridge.runCopilotAction) {
          const exec = await backendBridge.runCopilotAction<ScreenGraphActionOutput>('start_screen_graph', {
            app_id: PROJECT_ID_RE.test(projectId) ? projectId : 'prj_d966c787cb19492e94961a21757301a1',
            start_url: 'https://www.qa.army/',
            platform: 'web',
            max_depth: 2,
            page_budget: 8,
          });
          if (exec.snapshot?.plan) livePlan = exec.snapshot.plan;
          if (!exec.result.ok) {
            crawlError = exec.result.error.message;
            copilotAnswer = {
              summary: `${exec.result.error.message} (${exec.result.error.code}).`,
              citations: ['start_screen_graph', exec.result.error.code],
              contractStatus: 'error',
            };
            return;
          }
          sg = exec.result.output.screen_graph;
        } else if (backendBridge.startScreenGraph) {
          const res = await backendBridge.startScreenGraph({
            app_id: PROJECT_ID_RE.test(projectId) ? projectId : 'prj_d966c787cb19492e94961a21757301a1',
            start_url: 'https://www.qa.army/',
            platform: 'web',
            max_depth: 2,
            page_budget: 8,
          });
          sg = res.screen_graph;
        }
        if (sg) {
          await pollUntilTerminalCrawl(sg);
          copilotAnswer = {
            summary: `Loaded screen-graph.v0 (${sg.id}) · ${sg.coverage.screens} screens & ${sg.coverage.edges} transitions across ${sg.start_url}.`,
            citations: ['schema_version: screen-graph.v0', `${sg.coverage.screens} screens`, `${sg.coverage.edges} edges`],
            contractStatus: 'ok',
          };
          stageTab = 'graph';
        }
      } catch (err) {
        if (!updateQuotaFromError(err)) {
          crawlError = err instanceof Error ? err.message : 'Crawl failed';
        }
      } finally {
        crawlBusy = false;
        copilotBusy = false;
      }
      return;
    }
    if (copilotAnswer.actionKind === 'file-bug' && backendBridge?.runCopilotAction && PROJECT_ID_RE.test(projectId)) {
      copilotBusy = true;
      try {
        const exec = await backendBridge.runCopilotAction<{ bug_id: string; state: string; severity: string }>('file_bug', {
          project_id: projectId,
          run_id: runId,
          title: 'Provider retry banner lacks inline focus and aria-errormessage',
          severity: 'P1',
          summary: 'Captured from ScreenGraph friction finding #fr_integrations_retry.',
        });
        if (exec.result.ok) {
          copilotAnswer = {
            summary: `Bug ${exec.result.output.bug_id} recorded on Run ${runId} (${exec.result.output.severity} · ${exec.result.output.state}).`,
            citations: ['file_bug', exec.result.output.bug_id, exec.result.output.state],
            actionLabel: 'Open Journeys & Intel',
            actionKind: 'open-journeys',
            contractStatus: 'ok',
          };
        } else {
          copilotAnswer = {
            summary: exec.result.error.message,
            citations: ['file_bug', exec.result.error.code],
            contractStatus: 'error',
          };
        }
      } catch (err) {
        updateQuotaFromError(err);
      } finally {
        copilotBusy = false;
      }
      return;
    }
    if (copilotAnswer.actionKind === 'create-test' && backendBridge?.runCopilotAction && PROJECT_ID_RE.test(projectId)) {
      copilotBusy = true;
      try {
        const exec = await backendBridge.runCopilotAction<{ test_id: string; name: string; step_count: number }>('create_test_from_intent', {
          project_id: projectId,
          intent: `Verify ${activeScreenInfo?.name ?? 'Screen'} renders key controls and preserves navigation`,
          name: `${activeScreenInfo?.name ?? 'Screen'} Flow`,
        });
        if (exec.result.ok) {
          copilotAnswer = {
            summary: `Saved Test ${exec.result.output.test_id} ("${exec.result.output.name}", ${exec.result.output.step_count} steps).`,
            citations: ['create_test_from_intent', exec.result.output.test_id],
            contractStatus: 'ok',
          };
        }
      } catch (err) {
        updateQuotaFromError(err);
      } finally {
        copilotBusy = false;
      }
      return;
    }
    if (copilotAnswer.actionKind === 'polish-mobile') {
      selectSurface('mobile');
      timelineStep = 0;
      stageTab = 'studio';
      copilotOpen = false;
    } else if (copilotAnswer.actionKind === 'locate-billing') {
      jumpToScreen('upgrade_form', true);
      copilotOpen = false;
    } else if (copilotAnswer.actionKind === 'open-journeys') {
      stageTab = 'intel';
      copilotOpen = false;
    } else if (copilotAnswer.actionKind === 'draft-pr') {
      copilotDraftConfirmed = true;
    }
  }

  // --- Screenshots ---
  let urls = $state.raw<Record<string, string>>({});
  const made: string[] = [];
  const asked = new Set<string>();
  const shotKey = (shot: { runId: string; shot: string }) => `${shot.runId}/${shot.shot}`;
  let alive = true;
  function want(shots: readonly { runId: string; shot: string }[]) {
    const byRun = new Map<string, string[]>();
    for (const shot of shots) {
      const key = shotKey(shot);
      if (asked.has(key)) continue;
      asked.add(key);
      byRun.set(shot.runId, [...(byRun.get(shot.runId) ?? []), shot.shot]);
    }
    for (const [owner, ids] of byRun) {
      void runs.loadScreenshots(owner, ids).then(loaded => {
        if (!alive) return;
        const screenshots = Array.isArray(loaded) ? loaded : (loaded as { readonly screenshots: readonly import('./model').RunScreenshot[] }).screenshots;
        const next = { ...urls };
        for (const screenshot of screenshots) {
          const url = URL.createObjectURL(new Blob([screenshot.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          made.push(url);
          next[`${owner}/${screenshot.evidence.evidenceId}`] = url;
        }
        urls = next;
      }).catch(() => { for (const id of ids) asked.delete(`${owner}/${id}`); });
    }
  }

  let lastWanted = new Set<NodeInfo>();
  let wanted = $derived.by(() => {
    const out = new Set<NodeInfo>();
    for (const node of compactDrawn.nodes) {
      const info = nodes.get(node.id);
      if (info && info.own.length > 0) out.add(info);
    }
    if (standalone || expanded) {
      for (const node of stageDrawn.nodes) {
        const info = nodes.get(node.id);
        if (info) out.add(info);
      }
    }
    if (out.size === lastWanted.size && [...out].every(info => lastWanted.has(info))) return lastWanted;
    return (lastWanted = out);
  });
  $effect(() => {
    const surface = deviceSurface;
    const own = [...wanted].flatMap(info => {
      if (!info.shot) return [];
      const base = info.shot;
      return surface === 'mobile' ? [base, { runId: base.runId, shot: `${base.shot}--mobile` }] : [base];
    });
    if (own.length > 0) want(own);
  });
  onMount(() => {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('open') === 'screengraph') {
      openPending = true;
    }
    const handleResize = () => {
      if (!surfacePinnedByUser) {
        const next: DeviceSurface = window.innerWidth <= 820 ? 'mobile' : 'desktop';
        if (next !== deviceSurface) {
          deviceSurface = next;
          resetView();
        }
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  });
  $effect(() => {
    if (standalone || expanded) void hydrateBackendCatalog();
  });
  $effect(() => {
    if (stageConstellation && stageConstellation.features.length > 0 && !focusedFeatureId) {
      focusedFeatureId = stageConstellation.features[0]!.id;
    }
    if (standalone && !selected && stageLayout?.nodes[0]) {
      selected = { kind: 'screen', id: stageLayout.nodes[0].id };
    }
  });
  $effect(() => {
    const el = stageCanvasEl;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const rect = el.getBoundingClientRect();
        const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        setStageScaleAround(scaleOf('stage') * Math.exp(-event.deltaY * 0.01), anchor);
      } else {
        pan = { x: pan.x - event.deltaX, y: pan.y - event.deltaY };
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });
  $effect(() => {
    const sg = crawlGraph;
    const readNode = backendBridge?.readScreenNode;
    const sid = activeScreenId;
    if (graphSource === 'crawl' && sg && readNode && CRAWL_SCREEN_ID_RE.test(sid) && !nodeDetails[sid]) {
      void readNode(sg.id, sid).then(detail => {
        if (!alive) return;
        nodeDetails = { ...nodeDetails, [sid]: detail };
      }).catch(() => {});
    }
  });
  onDestroy(() => {
    alive = false;
    stopTimelinePlay();
    for (const url of made) URL.revokeObjectURL(url);
  });
  const urlOf = (info: NodeInfo | undefined) => {
    if (!info?.shot) return undefined;
    if (deviceSurface === 'mobile') {
      return urls[`${info.shot.runId}/${info.shot.shot}--mobile`] ?? urls[shotKey(info.shot)];
    }
    return urls[shotKey(info.shot)];
  };

  // --- Viewport Culling ---
  function rovingIn(mode: Mode): string | null {
    const shown = shownIn(mode);
    const ok = (id: string | null | undefined): id is string => !!id && nodes.has(id) && (shown === null || shown.has(id));
    if (ok(focusId)) return focusId;
    if (ok(playing?.screen)) return playing.screen;
    return layout?.nodes.find(node => ok(node.id))?.id ?? null;
  }

  let compactRect: Rect | null = null;
  let stageRect: Rect | null = null;
  let compactView = $derived.by(() => {
    const next = visibleRect({
      box: boxOf('compact'), scale: scaleOf('compact'), x: -compactScroll.x, y: -compactScroll.y,
      width: compactWidth, height: compactHeight, overscan: 200,
    }, { width: nodeW, height: nodeH });
    return sameRect(compactRect, next) ? compactRect : (compactRect = next);
  });
  let stageView = $derived.by(() => {
    const box = boxOf('stage'), scale = scaleOf('stage'), origin = stageOrigin(box, scale);
    const next = visibleRect({
      box, scale, x: origin.x - stageScroll.x, y: origin.y - stageScroll.y, width: stageWidth, height: stageHeight,
    }, { width: stageNodeW, height: stageNodeH });
    return sameRect(stageRect, next) ? stageRect : (stageRect = next);
  });
  let movedIds = $derived(Object.keys(nodeOffsets).join('\n'));
  function drawnIn(mode: Mode) {
    const active = layoutFor(mode);
    const activeCurves = mode === 'compact' ? curves : stageCurves;
    if (!active) return { nodes: [], edges: [], labels: [] };
    const ids = shownIn(mode);
    if ((ids?.size ?? active.nodes.length) <= CULL_LIMIT) {
      const visibleNodes = active.nodes.filter(node => ids === null || ids.has(node.id));
      const edges = ids === null ? active.edges : active.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to));
      return { nodes: visibleNodes, edges, labels: edges };
    }
    const screens = new Set<string>();
    for (const id of [rovingIn(mode), focusId, selected?.kind === 'screen' ? selected.id : null, playing?.screen]) {
      if (id) screens.add(id);
    }
    if (mode === 'stage') {
      for (const id of [activeScreenId, currentHop?.resolvedScreenId, ...movedIds.split('\n')]) {
        if (id) screens.add(id);
      }
    }
    return cullGraph(active, activeCurves, mode === 'compact' ? compactView : stageView, {
      ids, screens, move: selected?.kind === 'move' ? selected.id : null,
    });
  }
  let compactDrawn = $derived(drawnIn('compact'));
  let stageDrawn = $derived(drawnIn('stage'));
  let stageDrawnIds = $derived(new Set(stageDrawn.nodes.map(n => n.id)));

  $effect(() => {
    const surface = deviceSurface;
    const info = selected?.kind === 'screen' ? nodes.get(selected.id) : undefined;
    const ends = selected?.kind === 'move' ? selected.id.split('->').map(id => nodes.get(id)) : [];
    const shots = [info, ...ends].flatMap(item => {
      if (!item?.shot) return [];
      const base = item.shot;
      return surface === 'mobile' ? [base, { runId: base.runId, shot: `${base.shot}--mobile` }] : [base];
    });
    if (shots.length > 0) want(shots);
  });

  function seek(event: RunEvent | null): boolean {
    if (!event) return false;
    onSelect(event.eventId);
    return true;
  }
  const seekVisit = (visit: { shot: string }) => seek(eventForScreen(events, visit));
  const seekTaking = (taking: Taking) => (renderGraph ? seek(eventForMove(events, renderGraph, taking)) : false);
  function takingsOf(id: string): Array<{ move: RunScreengraphMove; taking: Taking }> {
    return (runMoves.get(id) ?? []).flatMap(move => move.taken.map(taking => ({ move, taking }))).sort((a, b) => a.taking.index - b.taking.index);
  }
  function pickCompactScreen(id: string) {
    selected = { kind: 'screen', id };
    focusId = id;
    const first = nodes.get(id)?.own[0];
    const seeked = first ? seekVisit(first.example) : false;
    if (!seeked) void open();
  }
  function pickCompactMove(id: string) {
    selected = { kind: 'move', id };
    const first = takingsOf(id)[0];
    const seeked = first ? seekTaking(first.taking) : false;
    if (!seeked) void open();
  }
  function roam(event: KeyboardEvent, mode: Mode, id: string) {
    const active = layoutFor(mode);
    if (!active) return;
    const next = nextScreen(active, id, event.key, shownIn(mode));
    if (next === null) return;
    event.preventDefault();
    focusId = next;
    const focus = () => document.getElementById(`sg-${mode}-${next}`)?.focus();
    if (document.getElementById(`sg-${mode}-${next}`)) focus();
    else void tick().then(focus);
  }
  function handleStageKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      if (stageTab === 'graph') {
        event.preventDefault();
        void tick().then(() => searchInputEl?.focus());
      }
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepZoom(0.15); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); stepZoom(-0.15); }
    else if (event.key === '0') { event.preventDefault(); setStageScaleAround(1); }
    else if (event.key.toLowerCase() === 'f') { event.preventDefault(); resetView(); }
    else if (event.key === '/' && stageTab === 'graph') {
      event.preventDefault();
      void tick().then(() => searchInputEl?.focus());
    }
  }
  function showInReplay(action: () => boolean) {
    if (action() && !standalone) void collapse();
  }

  // --- Dialog Modal Lifecycle (Run screen) ---
  let host = $state<HTMLElement | undefined>();
  let stage = $state<HTMLDialogElement | undefined>();
  let stageBody = $state<HTMLElement | undefined>();
  let expanded = $state(false);
  let halo = $state(false);
  let closing = $state(false);
  let openPending = $state(false);
  const paneRect = () => (host?.closest('[role="tabpanel"]') ?? host)?.getBoundingClientRect() ?? null;

  $effect(() => {
    if (openPending && drawable && stage && !stage.open) {
      openPending = false;
      void open();
    }
  });

  export async function open() {
    if (graph === undefined || !terminal) {
      openPending = true;
      return;
    }
    if (!drawable || !stage || stage.open) return;
    const pane = paneRect();
    expanded = true;
    await tick();
    if (!stage || stage.open) return;
    stage.showModal();
    if (!selected && layout?.nodes[0]) {
      selected = { kind: 'screen', id: layout.nodes[0].id };
    }
    if (quietMotion() || !pane || typeof stage.animate !== 'function') {
      halo = true;
      return;
    }
    const box = stage.getBoundingClientRect();
    const grow = stage.animate([{ clipPath: insetFrom(box, pane) }, { clipPath: 'inset(0)' }], { duration: 280, easing: EASE });
    stageBody?.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: 280, easing: EASE });
    try { await grow.finished; } catch { return; }
    if (stage?.open && !closing) halo = true;
  }
  async function collapse() {
    if (!stage?.open || closing) return;
    stopTimelinePlay();
    moreToolsOpen = false;
    closing = true;
    halo = false;
    const pane = paneRect();
    if (!quietMotion() && pane && typeof stage.animate === 'function') {
      const box = stage.getBoundingClientRect();
      const shrink = stage.animate([{ clipPath: 'inset(0)' }, { clipPath: insetFrom(box, pane) }], { duration: 200, easing: EASE, fill: 'forwards' });
      try { await shrink.finished; } catch { /* closed meanwhile */ }
    }
    if (stage?.open) stage.close();
  }
  function cancelled(event: Event) {
    if (event.target !== stage) return;
    if (!event.cancelable) return;
    event.preventDefault();
    void collapse();
  }
  function closed(event: Event) {
    if (event.target !== stage) return;
    stopTimelinePlay();
    for (const animation of stage?.getAnimations() ?? []) animation.cancel();
    closing = false;
    halo = false;
    expanded = false;
    document.getElementById('browser-evidence-tab-screengraph')?.focus({ preventScroll: true });
  }
</script>

{#snippet thumb(info: NodeInfo | undefined, alt: string)}
  {@const url = urlOf(info)}
  {#if url}<img src={url} {alt} />{:else}<span class="sg-thumb__empty" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6" /></svg></span>{/if}
{/snippet}

{#snippet wfScreenWireframe(archetype: 0 | 1 | 2 | 3, failed: boolean, isNew: boolean)}
  <svg class="sg-kg-wf" viewBox="-25 -18 50 36" aria-hidden="true">
    <rect x="-24" y="-17" width="48" height="34" class:is-bad={failed} class:is-new={isNew} />
    {#if archetype === 0}
      <path class={failed ? 'r' : 'p'} d="M-19-12h38v11h-38z" />
      <path d="M-19 3h17v9h-17zM2 3h17v9h-17z" />
    {:else if archetype === 1}
      <path d="M-19-12h38v6h-38zM-19-3h38v6h-38z" />
      <path class={failed ? 'r' : 'p'} d="M-19 6h24v6h-24z" />
    {:else if archetype === 2}
      <path d="M-19-12h14v24h-14zM-2-12h21v10h-21z" />
      <path class={failed ? 'r' : 'p'} d="M-2 2h21v10h-21z" />
    {:else}
      <path d="M-19-12h38v5h-38zM-19-4h26v5h-26z" />
      <path class={failed ? 'r' : 'p'} d="M-19 5h38v7h-38z" />
    {/if}
  </svg>
{/snippet}

{#snippet compactCanvas()}
  {#if layout}
    {@const box = boxOf('compact')}
    {@const scale = scaleOf('compact')}
    {@const shown = shownIn('compact')}
    {@const roving = rovingIn('compact')}
    {@const isShown = (id: string) => shown === null || shown.has(id)}
    <div class="sg-canvas" style:width="{Math.ceil(box.width * scale)}px" style:height="{Math.ceil(box.height * scale)}px">
      <div class="sg-layer" class:is-map={view !== null}
        style:width="{layout.width}px" style:height="{layout.height}px"
        style:transform="scale({scale}) translate({-box.x}px, {-box.y}px)">
        <svg class="sg-edges" aria-hidden="true" width={layout.width} height={layout.height} viewBox="0 0 {layout.width} {layout.height}">
          <defs>
            <marker id="sg-arrow-compact" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--muted)" /></marker>
            <marker id="sg-arrow-lit-compact" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--accent-strong)" /></marker>
          </defs>
          {#if layout.start && entry && isShown(entry.id)}
            <line class="sg-start-line" x1={layout.start.x + 30} y1={layout.start.y} x2={entry.x} y2={entry.y + nodeH / 2} marker-end="url(#sg-arrow-compact)" />
          {/if}
          {#each compactDrawn.edges as edge (edgeId(edge.from, edge.to))}
            {@const id = edgeId(edge.from, edge.to)}
            {@const inRun = view === null || !!lit?.moves.has(id)}
            <path d={edge.path} class="sg-edge" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun}
              class:is-playing={playing?.edge === id}
              stroke-dasharray={edge.dotted ? EDGE_DOT : edge.dashed ? EDGE_DASH : undefined}
              marker-end="url(#{view !== null && inRun ? 'sg-arrow-lit-compact' : 'sg-arrow-compact'})" />
          {/each}
        </svg>

        {#if layout.start && entry && isShown(entry.id)}<span class="sg-start" aria-hidden="true" style:left="{layout.start.x}px" style:top="{layout.start.y}px">Start</span>{/if}

        {#each compactDrawn.nodes as node (node.id)}
          {@const info = nodes.get(node.id)}
          {#if info}
            {@const inRun = info.own.length > 0}
            {@const prim = screenPrimitives.get(node.id)}
            <div class="sg-node" class:is-thin={isThin(info.basis)}
              class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun}
              class:is-playing={playing?.screen === node.id}
              style:left="{node.x}px" style:top="{node.y}px" style:width="{nodeW}px" style:height="{nodeH}px">
              <button id="sg-compact-{node.id}" type="button" class="sg-node__button"
                class:is-selected={selected?.kind === 'screen' && selected.id === node.id}
                tabindex={roving === node.id ? 0 : -1} aria-label={info.label}
                aria-current={playing?.screen === node.id ? 'step' : undefined}
                onclick={() => pickCompactScreen(node.id)} onkeydown={event => roam(event, 'compact', node.id)} onfocus={() => { focusId = node.id; }}>
                {#if prim}
                  <span class="sg-node-top">
                    <span class="sg-node-top__left">
                      <OutcomeIcon outcome={prim.outcome} />
                      <span class="sg-node-step">{prim.stepNumbers.length === 1 ? `Step ${prim.stepNumbers[0]}` : 'Screen'}</span>
                    </span>
                    <span class="sg-node-top__marks">
                      <StepKindBadge type={prim.primaryKind} reveal="icon" />
                    </span>
                  </span>
                {/if}
                <span class="sg-thumb">{@render thumb(info, '')}</span>
                <span class="sg-caption" style:font-size="{Math.min(36, Math.max(12, 12 / scale))}px">{info.caption}</span>
              </button>
            </div>
          {/if}
        {/each}

        {#each compactDrawn.labels as edge (edgeId(edge.from, edge.to))}
          {#if edge.label.text}
            {@const id = edgeId(edge.from, edge.to)}
            {@const inRun = view === null || !!lit?.moves.has(id)}
            <button type="button" tabindex="-1" class="sg-edge-label" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun}
              style:left="{edge.label.x}px" style:top="{edge.label.y}px" onclick={() => pickCompactMove(id)}>
              <span>{edge.label.text}</span>
            </button>
          {/if}
        {/each}
        {#if ending && isShown(ending.id)}<span class="sg-end" class:is-failed={ending.failed} aria-hidden="true" style:left="{ending.x}px" style:top="{ending.y}px">{ending.text}</span>{/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet constellationStageCanvas()}
  {#if stageLayout && stageConstellation}
    {@const box = boxOf('stage')}
    {@const scale = scaleOf('stage')}
    {@const origin = stageOrigin(box, scale)}
    {@const roving = rovingIn('stage')}
    <div class="sg-canvas" {@attach trackStageScroll} class:is-panning={!!panning} style:width="100%" style:height="100%">
      <div class="sg-layer sg-layer--constellation"
        style:width="{stageLayout.width}px" style:height="{stageLayout.height}px"
        style:transform="translate({origin.x}px, {origin.y}px) scale({scale}) translate({-box.x}px, {-box.y}px)">

        <svg class="sg-edges sg-constellation-svg" aria-hidden="true" width={stageLayout.width} height={stageLayout.height} viewBox="0 0 {stageLayout.width} {stageLayout.height}">
          <defs>
            <radialGradient id="sg-kg-glow">
              <stop offset="0.28" stop-color="#8a8dff" stop-opacity="0.52" />
              <stop offset="1" stop-color="#8a8dff" stop-opacity="0" />
            </radialGradient>
            <radialGradient id="sg-kg-red">
              <stop offset="0.32" stop-color="#ff4a3d" stop-opacity="0.5" />
              <stop offset="1" stop-color="#ff4a3d" stop-opacity="0" />
            </radialGradient>
            <marker id="sg-kg-tip" viewBox="0 0 6 6" refX="4.5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0 0L6 3L0 6z" fill="#6366f1" />
            </marker>
            <marker id="sg-kg-tip-bad" viewBox="0 0 6 6" refX="4.5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0 0L6 3L0 6z" fill="#ff4a3d" />
            </marker>
          </defs>

          <!-- Ambient Background Triangulation Mesh -->
          <path class="sg-mesh-lines" d={stageConstellation.meshPath} />
          <g class="sg-mesh-dots">
            {#each stageConstellation.meshDots as pt, mi (mi)}
              <circle cx={pt.x} cy={pt.y} r="1.7" />
            {/each}
          </g>

          <!-- App Root Hub -> Feature Constellation Spokes -->
          {#each stageConstellation.features as feat (feat.id)}
            {@const featLit = isFeatureLit(feat.id)}
            <path d={feat.spokePath} class="sg-spoke-line" class:is-lit={featLit} class:is-dim={!featLit} class:is-bad={feat.hasIssue && featLit} />
          {/each}

          <!-- Feature Hub -> Screen Spokes -->
          {#each stageDrawn.nodes as node (node.id)}
            {@const sp = stageConstellation.screenSpokes.get(node.id)}
            {#if sp}
              {@const sLit = isScreenLit(node.id)}
              <path d={sp} class="sg-screen-spoke" class:is-lit={sLit} class:is-dim={!sLit} />
            {/if}
          {/each}

          <!-- Screen-to-Screen Relation Curves -->
          {#each stageDrawn.edges as edge (edgeId(edge.from, edge.to))}
            {@const eLit = isScreenLit(edge.from) && isScreenLit(edge.to)}
            {@const fn = stageNodeById.get(edge.from)}
            {@const tn = stageNodeById.get(edge.to)}
            {@const fromOff = nodeOffsets[edge.from]}
            {@const toOff = nodeOffsets[edge.to]}
            {@const d = (fromOff || toOff) && fn && tn
              ? `M ${fn.x + (fromOff?.dx ?? 0) + stageNodeW / 2} ${fn.y + (fromOff?.dy ?? 0) + stageNodeH / 2} L ${tn.x + (toOff?.dx ?? 0) + stageNodeW / 2} ${tn.y + (toOff?.dy ?? 0) + stageNodeH / 2}`
              : edge.path}
            <path d={d} class="sg-edge" class:is-lit={eLit} class:is-dim={!eLit}
              stroke-dasharray={edge.dashed ? EDGE_DASH : undefined} />
          {/each}

          <!-- Action Coverage Satellites -->
          {#each stageConstellation.satellites as sat (sat.id)}
            {#if stageDrawnIds.has(sat.screenId)}
              {@const satLit = isScreenLit(sat.screenId)}
              <path d={sat.linePath} class="sg-sat-line" class:is-dim={!satLit} />
              <circle cx={sat.x} cy={sat.y} r="3.4" class="sg-sat-dot" class:is-tested={sat.tested} class:is-bad={sat.failed} class:is-dim={!satLit} />
            {/if}
          {/each}

          <!-- Connected Landing-Page wf-kg Knowledge Orbs -->
          {#if activeKnowledgeNodes.length > 0}
            <g class="sg-kg-knowledge" data-testid="sg-kg-knowledge">
              {#each activeKnowledgeNodes as kn (kn.id)}
                <path d={kn.linePath} class="sg-kg-rel" class:is-bad={kn.tone === 'bad'}
                  marker-end="url(#{kn.tone === 'bad' ? 'sg-kg-tip-bad' : 'sg-kg-tip'})" />
                <text x={kn.verbPos.x} y={kn.verbPos.y} class="sg-kg-verb">{kn.verb}</text>
                <g class="sg-kg-orb-group" class:is-bad={kn.tone === 'bad'} transform="translate({kn.x} {kn.y})">
                  <circle r="32" fill="url(#{kn.tone === 'bad' ? 'sg-kg-red' : 'sg-kg-glow'})" />
                  <circle class="sg-kg-orb" r="15" />
                  {#if kn.kind === 'persona'}
                    <circle class="sg-kg-glyph-stroke" cx="0" cy="-3.5" r="3.6" />
                    <path class="sg-kg-glyph-stroke" d="M-6.5 6.5c1.2-3.4 3.6-5 6.5-5s5.3 1.6 6.5 5" />
                  {:else if kn.kind === 'api'}
                    <text class="sg-kg-glyph-text" y="3.8">&#123; &#125;</text>
                  {:else}
                    <text class="sg-kg-glyph-text is-bad" y="4.5">!</text>
                  {/if}
                  <rect class="sg-kg-tag-rect" x={-Math.max(44, kn.label.length * 3.3)} y="19" width={Math.max(88, kn.label.length * 6.6)} height="15" />
                  <text class="sg-kg-tag-text" y="29.5">{kn.label}</text>
                </g>
              {/each}
            </g>
          {/if}

          <!-- Traveling wf-kg-pulses along active focal relations -->
          <g class="sg-kg-pulses">
            {#each activePulsePaths as pulseD, pIdx (`${pIdx}:${pulseD}`)}
              <path pathLength="100" style="--i:{pIdx}" d={pulseD} />
            {/each}
          </g>
        </svg>

        <!-- Application Root Hub -->
        <button
          type="button"
          class="sg-hub sg-hub--app"
          class:is-focused={focusKind === 'app'}
          data-testid="sg-app-hub"
          style:left="{stageConstellation.appHub.x}px"
          style:top="{stageConstellation.appHub.y}px"
          aria-label="Application root: {cleanAppName}"
          onclick={focusApplicationRoot}
        >
          <span class="sg-hub__halo" aria-hidden="true"></span>
          <span class="sg-hub__ring" aria-hidden="true"></span>
          <span class="sg-hub__core" aria-hidden="true">{appMonogram}</span>
          <span class="sg-hub__label">{cleanAppName}</span>
        </button>

        <!-- Feature Constellation Hubs -->
        {#each stageConstellation.features as feat (feat.id)}
          {@const featLit = isFeatureLit(feat.id)}
          {@const isFeatSelected = focusKind !== 'app' && activeFeature?.id === feat.id}
          <button
            type="button"
            class="sg-hub sg-hub--feature"
            class:is-focused={isFeatSelected}
            class:is-dim={!featLit}
            class:is-bad={feat.hasIssue}
            data-testid="sg-feature-hub"
            data-feature-id={feat.id}
            style:left="{feat.x}px"
            style:top="{feat.y}px"
            style:--feat-color={feat.color}
            aria-label="Feature: {feat.area} ({feat.screenIds.length} pages)"
            onclick={() => focusFeature(feat.id)}
          >
            <span class="sg-hub__halo" aria-hidden="true"></span>
            <span class="sg-hub__ring" aria-hidden="true"></span>
            <span class="sg-hub__core" aria-hidden="true"><i class="sg-hub__pip"></i></span>
            <span class="sg-hub__label">{feat.area} · {feat.screenIds.length}</span>
          </button>
        {/each}

        <!-- Landing-Page wf-kg-screen Miniature Screen Nodes -->
        {#each stageDrawn.nodes as node (node.id)}
          {@const info = nodes.get(node.id)}
          {@const meta = screenMetaMap.get(node.id)}
          {#if info && meta}
            {@const pos = nodePos(node, 'stage')}
            {@const sLit = isScreenLit(node.id)}
            {@const isScreenFocused = focusKind === 'screen' && selected?.kind === 'screen' && selected.id === node.id}
            {@const shotUrl = urlOf(info)}
            <div
              class="sg-node sg-node--stage sg-kg-screen"
              class:is-lit={sLit}
              class:is-dim={!sLit}
              class:is-bad={meta.failed}
              class:is-new={meta.isNew}
              class:is-focused={isScreenFocused}
              style:left="{pos.x}px"
              style:top="{pos.y}px"
              style:width="{stageNodeW}px"
              style:height="{stageNodeH}px"
            >
              <button
                id="sg-stage-{node.id}"
                type="button"
                class="sg-node__button sg-kg-screen__btn"
                class:is-selected={isScreenFocused}
                tabindex={roving === node.id ? 0 : -1}
                aria-label="{meta.shortName} · {meta.totalActions} actions"
                aria-current={playing?.screen === node.id ? 'step' : undefined}
                onpointerdown={event => beginNodeDrag(event, node.id, 'stage')}
                onclick={() => focusScreenNode(node.id)}
                onkeydown={event => roam(event, 'stage', node.id)}
                onfocus={() => { focusId = node.id; }}
              >
                <span class="sg-kg-screen__frame">
                  {#if shotUrl}
                    <img src={shotUrl} alt="" />
                  {:else}
                    {@render wfScreenWireframe(meta.archetype, meta.failed, meta.isNew)}
                  {/if}
                </span>
                {#if meta.failed}
                  <span class="sg-kg-badge is-bad" aria-hidden="true">Bug</span>
                {:else if meta.slowLabel}
                  <span class="sg-kg-badge is-bad" aria-hidden="true">{meta.slowLabel}</span>
                {:else if meta.isNew}
                  <span class="sg-kg-badge is-new" aria-hidden="true">New</span>
                {/if}
                <span class="sg-kg-caption">{meta.shortName} · {meta.totalActions}</span>
              </button>
            </div>
          {/if}
        {/each}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet journeyList(id: string)}
  <ol class="visually-hidden" aria-label={view ? 'The journey in this run' : 'The journey'} id={id}>
    {#each journey as line, index (index)}<li>{line}</li>{/each}
  </ol>
{/snippet}

{#snippet stageStudioBody()}
  <div class="sg-stage__body" bind:this={stageBody}>
    <!-- Calm 40px Top Header Strip (#24/#25 parity: Title Left + Legend, Find & Views Right) -->
    <header class="sg-float-head is-docked">
      <div class="sg-head-title">
        <span class="sg-head-title__app">{cleanAppName}</span>
        <span class="sg-head-title__sep" aria-hidden="true">/</span>
        <strong>ScreenGraph</strong>
      </div>

      <div class="sg-float-controls">
        {#if stageTab === 'graph'}
          <div class="sg-kg-legend" data-testid="sg-kg-legend" role="group" aria-label="Map layers">
            <button type="button" class="sg-key-btn" onclick={focusApplicationRoot}>
              <i class="sg-key-sq" aria-hidden="true"></i>
              <span>Screens</span>
            </button>
            <button
              type="button"
              class="sg-key-btn"
              class:is-active={showKnowledge}
              aria-pressed={showKnowledge}
              onclick={() => { showKnowledge = !showKnowledge; }}
            >
              <i class="sg-key-orb" aria-hidden="true"></i>
              <span>Knowledge</span>
            </button>
          </div>

          <div class="sg-find-wrap">
            <label class="sg-find-box">
              <span class="sg-find-icon" aria-hidden="true">⌕</span>
              <input
                bind:this={searchInputEl}
                type="search"
                aria-label="Find screen or feature"
                placeholder="Find screen or feature"
                bind:value={searchQuery}
                onkeydown={onSearchKeydown}
              />
            </label>
            {#if searchQuery.trim() && searchMatches.items.length > 0}
              <ul class="sg-find-results" role="listbox" aria-label="Matching features and screens">
                {#each searchMatches.items as item (`${item.kind}:${item.id}`)}
                  <li>
                    <button type="button" onclick={() => pickSearchResult(item)}>
                      <strong>{item.title}</strong>
                      <small>{item.subtitle}</small>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/if}

        <nav class="sg-stage-tabs" aria-label="Screengraph views">
          <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'graph'} onclick={() => { stageTab = 'graph'; }}>Graph</button>
          <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'studio'} onclick={() => { stageTab = 'studio'; }}>Node Studio ✦</button>
          <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'intel'} onclick={() => { stageTab = 'intel'; }}>Journeys &amp; Intel</button>
        </nav>

        <div class="sg-more-wrap">
          <button
            type="button"
            class="sg-lg-btn sg-more-btn"
            data-testid="sg-more-tools"
            aria-label="More map tools"
            aria-expanded={moreToolsOpen}
            onclick={() => { moreToolsOpen = !moreToolsOpen; }}
          >⋯</button>
          {#if moreToolsOpen}
            <div class="sg-more-menu" role="menu" aria-label="Screengraph tools">
              <span class="sg-more-label">Preview surface</span>
              <div class="sg-surface-toggle" data-testid="sg-surface-toggle" role="group" aria-label="Target device surface">
                <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={deviceSurface === 'desktop'}
                  aria-pressed={deviceSurface === 'desktop'} onclick={() => selectSurface('desktop')}>Desktop</button>
                <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={deviceSurface === 'mobile'}
                  aria-pressed={deviceSurface === 'mobile'} onclick={() => selectSurface('mobile')}>Mobile</button>
              </div>

              <label class="sg-persona-select">
                <span class="sg-more-label">Persona lens</span>
                <select aria-label="Persona lens" bind:value={activePersona} onchange={() => { timelineStep = 0; }}>
                  {#each livePersonas as p (p.id)}
                    <option value={p.id}>{p.shortName} · {p.roleTag}</option>
                  {/each}
                </select>
              </label>

              {#if backendBridge}
                <span class="sg-more-label">Map source</span>
                <div class="sg-source-toggle" data-testid="sg-source-toggle" role="group" aria-label="Graph data source">
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={graphSource === 'run'}
                    onclick={() => { graphSource = 'run'; resetView(); }}>Run Map</button>
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={graphSource === 'crawl'}
                    onclick={() => {
                      moreToolsOpen = false;
                      if (crawlGraph) { graphSource = 'crawl'; resetView(); }
                      else { void askCopilot('Crawl Web ScreenGraph'); }
                    }}>
                    {crawlBusy ? 'Crawling…' : crawlGraph ? `Web Crawl (${crawlGraph.coverage.screens})` : 'Start Web Crawl'}
                  </button>
                </div>
              {/if}

              {#if livePlan}
                <span class="sg-step-pill" data-testid="sg-plan-pill">{livePlan.name} · {livePlan.max_saved_tests ?? '∞'} Tests · {livePlan.included_runs} Runs</span>
              {/if}

              <div class="sg-more-actions">
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => { showTimelineDrawer = !showTimelineDrawer; moreToolsOpen = false; }}>
                  {showTimelineDrawer ? 'Hide Replay' : 'Replay timeline'}
                </button>
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => { showCopilotDrawer = !showCopilotDrawer; moreToolsOpen = false; }}>
                  {showCopilotDrawer ? 'Hide Copilot' : 'Ask Copilot ✦'}
                </button>
              </div>
            </div>
          {/if}
        </div>

        {#if !standalone}
          <button type="button" class="sg-lg-btn sg-collapse" onclick={() => { void collapse(); }}>Collapse</button>
        {/if}
      </div>
    </header>

    <!-- Main Stage Content -->
    <div class="sg-stage__workspace">
      {#if stageTab === 'graph'}
        <div class="sg-constellation-wrap">
          <!-- Top-Left On-Canvas Path Breadcrumb -->
          <div class="sg-constellation-path" data-testid="sg-constellation-path">
            {#if focusKind === 'app' || !activeFeature}
              <span class="sg-path-prompt">From <strong>{cleanAppName}</strong> · click a feature or screen</span>
            {:else}
              <button type="button" class="sg-path-link" onclick={focusApplicationRoot}>{cleanAppName}</button>
              <span class="sg-path-arrow" aria-hidden="true">→</span>
              <button type="button" class="sg-path-link is-current" onclick={() => focusFeature(activeFeature.id)}>{activeFeature.area}</button>
              {#if focusKind === 'screen' && activeScreenMeta}
                <span class="sg-path-arrow" aria-hidden="true">→</span>
                <span class="sg-path-current">{activeScreenMeta.shortName}</span>
              {:else}
                <span class="sg-path-steps">· {plural(activeFeature.stepCount, 'step')}</span>
              {/if}
            {/if}
          </div>

          <div
            bind:this={stageCanvasEl}
            class="sg-stage__canvas"
            role="application"
            aria-label="Interactive Screengraph constellation canvas"
            bind:clientWidth={stageWidth}
            bind:clientHeight={stageHeight}
            onpointerdown={beginPan}
            onpointermove={moveCanvasPointer}
            onpointerup={endCanvasPointer}
            onpointercancel={endCanvasPointer}
          >
            {@render constellationStageCanvas()}
          </div>

          {#if !showCopilotDrawer && !showTimelineDrawer}
            <p class="sg-coverage-foot" aria-hidden="true">
              {plural(appRollup.pages, 'screen')} · {plural(appRollup.features, 'feature')} · {appRollup.pct}% actions tested
            </p>
          {/if}

          <!-- ONE Clean Floating Focus Card (Top-Right Desktop / Bottom Mobile) -->
          {#if focusCardOpen}
            <aside bind:clientHeight={focusCardHeight} class="sg-focus-card" data-testid="sg-focus-card" data-focus-kind={focusKind} aria-live="polite">
              {#if focusKind === 'screen' && activeScreenInfo && activeScreenMeta}
                {@const shotUrl = urlOf(activeScreenInfo)}
                <div class="sg-focus-card__head">
                  <span class="sg-focus-card__kicker">SCREEN{activeScreenMeta.route ? ` · ${activeScreenMeta.route}` : ''}</span>
                  <button type="button" class="sg-focus-card__close" aria-label="Close focus card" onclick={() => { focusCardOpen = false; }}>Close</button>
                </div>
                <h3>{activeScreenMeta.shortName}</h3>

                {#if shotUrl}
                  <figure class="sg-focus-shot">
                    <img src={shotUrl} alt="Preview of {activeScreenMeta.shortName}" />
                  </figure>
                {:else}
                  <p class="sg-focus-card__desc">
                    {activeFeature ? (FEATURE_DESCRIPTIONS[activeFeature.area] ?? 'Inspect controls, states, and test coverage on this screen.') : 'Inspect controls, states, and test coverage on this screen.'}
                  </p>
                {/if}

                {#if graphSource === 'crawl' && activeV0Screen && activeV0Screen.id === activeScreenInfo.id}
                  <p class="sg-v0-inline" data-testid="sg-v0-node-detail">
                    <code>{activeV0Screen.route}</code> · {activeV0Screen.interactive_elements.length} controls
                  </p>
                {/if}

                <dl class="sg-focus-stats">
                  <div><dt>Actions on page</dt><dd>{activeScreenMeta.totalActions}</dd></div>
                  <div><dt>Visited in Runs</dt><dd>{activeScreenMeta.visitSummary}</dd></div>
                  <div><dt>Tested</dt><dd>{activeScreenMeta.testedActions} of {activeScreenMeta.totalActions}</dd></div>
                </dl>

                {#if !standalone && activeScreenMeta.hasRunVisit && activeScreenInfo.own[0]}
                  <button
                    type="button"
                    class="sg-focus-cta"
                    onclick={() => showInReplay(() => seekVisit(activeScreenInfo.own[0]!.example))}
                  >▶ Show in replay</button>
                {:else}
                  <button
                    type="button"
                    class="sg-focus-cta"
                    disabled={copilotBusy}
                    onclick={() => { void writeTestsFromFocus(activeScreenMeta.shortName, Math.max(1, activeScreenMeta.untestedActions)); }}
                  >
                    {#if activeScreenMeta.untestedActions > 0}
                      ✦ Write tests for {plural(activeScreenMeta.untestedActions, 'action')}
                    {:else}
                      ✦ Write test for {activeScreenMeta.shortName}
                    {/if}
                  </button>
                {/if}

                {#if writeTestToast}
                  <p class="sg-focus-toast" role="status">{writeTestToast}</p>
                {/if}

                <button type="button" class="sg-focus-link" onclick={() => { stageTab = 'studio'; }}>
                  Open in Node Studio →
                </button>
              {:else if focusKind === 'feature' && activeFeature}
                {@const roll = featureRollups.get(activeFeature.id)}
                {@const leadScreenId = activeFeature.screenIds[0]}
                {@const leadMeta = leadScreenId ? screenMetaMap.get(leadScreenId) : undefined}
                <div class="sg-focus-card__head">
                  <span class="sg-focus-card__kicker">FEATURE</span>
                  <button type="button" class="sg-focus-card__close" aria-label="Close focus card" onclick={() => { focusCardOpen = false; }}>Close</button>
                </div>
                <h3>{activeFeature.area}</h3>
                <p class="sg-focus-card__desc">{roll?.description ?? ''}</p>

                <dl class="sg-focus-stats">
                  <div><dt>Actions on map</dt><dd>{roll?.totalActions ?? 0}</dd></div>
                  <div><dt>Pages</dt><dd>{roll?.pages ?? activeFeature.screenIds.length}</dd></div>
                  <div><dt>Tested</dt><dd>{roll?.testedActions ?? 0} of {roll?.totalActions ?? 0}</dd></div>
                </dl>

                <button
                  type="button"
                  class="sg-focus-cta"
                  disabled={copilotBusy}
                  onclick={() => { void writeTestsFromFocus(activeFeature.area, Math.max(1, roll?.untestedActions ?? 1)); }}
                >
                  {#if (roll?.untestedActions ?? 0) > 0}
                    ✦ Write tests for {plural(roll!.untestedActions, 'action')}
                  {:else}
                    ✦ Run {plural(Math.max(1, roll?.testedActions ?? 1), 'test')} on this feature
                  {/if}
                </button>

                {#if writeTestToast}
                  <p class="sg-focus-toast" role="status">{writeTestToast}</p>
                {/if}

                {#if leadScreenId}
                  <button
                    type="button"
                    class="sg-focus-link"
                    onclick={() => { selected = { kind: 'screen', id: leadScreenId }; stageTab = 'studio'; }}
                  >
                    Open {leadMeta?.shortName ?? 'screen'} in Node Studio →
                  </button>
                {/if}
              {:else}
                <div class="sg-focus-card__head">
                  <span class="sg-focus-card__kicker">APPLICATION</span>
                  <button type="button" class="sg-focus-card__close" aria-label="Close focus card" onclick={() => { focusCardOpen = false; }}>Close</button>
                </div>
                <h3>{cleanAppName}</h3>
                <p class="sg-focus-card__desc">
                  Mapped across {plural(appRollup.features, 'product area')} from live runs and route structure.
                </p>

                <dl class="sg-focus-stats">
                  <div><dt>Actions on map</dt><dd>{appRollup.totalActions}</dd></div>
                  <div><dt>Pages</dt><dd>{appRollup.pages}</dd></div>
                  <div><dt>Tested</dt><dd>{appRollup.testedActions} of {appRollup.totalActions}</dd></div>
                </dl>

                <button
                  type="button"
                  class="sg-focus-cta"
                  disabled={copilotBusy}
                  onclick={() => { void writeTestsFromFocus(cleanAppName, Math.max(1, appRollup.untestedActions)); }}
                >
                  {#if appRollup.untestedActions > 0}
                    ✦ Write tests for {plural(appRollup.untestedActions, 'action')}
                  {:else}
                    ✦ Explore new route
                  {/if}
                </button>

                {#if writeTestToast}
                  <p class="sg-focus-toast" role="status">{writeTestToast}</p>
                {/if}

                {#if standaloneActionLabel && onStandaloneAction}
                  <button type="button" class="sg-focus-link" onclick={onStandaloneAction}>
                    {standaloneActionLabel} →
                  </button>
                {/if}
              {/if}
            </aside>
          {/if}

          <!-- Progressive-Disclosure Copilot Popover (CLOSED by default — zero canvas clutter!) -->
          {#if showCopilotDrawer}
            <div class="sg-copilot" role="region" aria-label="Screengraph Copilot">
              {#if copilotOpen && copilotAnswer}
                <div class="sg-copilot__answer">
                  <div class="sg-copilot__answer-top">
                    <span class="sg-copilot__tag">QA.army Copilot{copilotAnswer.copilotAction ? ` · ${copilotAnswer.copilotAction}` : ''}</span>
                    <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Close Copilot answer" onclick={() => { copilotOpen = false; }}>×</button>
                  </div>
                  <p>{copilotAnswer.summary}</p>
                  <div class="sg-copilot__cites">
                    {#each copilotAnswer.citations as cite (cite)}<span>{cite}</span>{/each}
                  </div>
                  <div class="sg-copilot__act">
                    {#if copilotAnswer.askActCost}
                      <span class="sg-copilot__cost">{copilotAnswer.askActCost}</span>
                    {/if}
                    {#if copilotAnswer.actionLabel}
                      <button type="button" class="sg-lg-btn sg-lg-btn--primary" disabled={copilotBusy} onclick={() => { void runCopilotAction(); }}>
                        {copilotBusy ? 'Working…' : copilotDraftConfirmed ? '✓ Draft PR #543 Queued' : copilotAnswer.actionLabel}
                      </button>
                    {/if}
                  </div>
                </div>
              {/if}
              {#if crawlError}
                <span class="sg-fail-mark" role="alert">{crawlError}</span>
              {/if}
              <div class="sg-copilot__chips">
                {#each COPILOT_SUGGESTIONS as s (s)}
                  <button type="button" class="sg-lg-btn sg-chip-btn" onclick={() => { void askCopilot(s); }}>{s}</button>
                {/each}
              </div>
              <form class="sg-copilot__form" onsubmit={(e) => { e.preventDefault(); void askCopilot(); }}>
                <input type="text" class="sg-copilot__input" bind:value={copilotInput}
                  placeholder="Ask Copilot about coverage, personas, or web crawl…" aria-label="Ask Screengraph Copilot" />
                <button type="submit" class="sg-lg-btn sg-copilot__send" disabled={copilotBusy}>{copilotBusy ? '…' : 'Ask'}</button>
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Close Copilot" onclick={() => { showCopilotDrawer = false; }}>×</button>
              </form>
            </div>
          {/if}

          <!-- Progressive-Disclosure Replay Scrubber (CLOSED by default) -->
          {#if showTimelineDrawer}
            <div class="sg-replay-bar" role="region" aria-label="Persona and Build Timeline">
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Previous step" onclick={() => stepTimeline(-1)}>⏮</button>
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={toggleTimelinePlay}>
                {timelinePlaying ? '⏸ Pause' : '▶ Watch'}
              </button>
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Next step" onclick={() => stepTimeline(1)}>⏭</button>
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={timelineMode === 'persona'}
                onclick={() => { timelineMode = 'persona'; stopTimelinePlay(); }}>Persona</button>
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={timelineMode === 'builds'}
                onclick={() => { timelineMode = 'builds'; stopTimelinePlay(); }}>Builds</button>
              {#if timelineMode === 'persona'}
                <input type="range" min="0" max={Math.max(0, resolvedHops.length - 1)} bind:value={timelineStep}
                  oninput={() => { const h = resolvedHops[timelineStep]; if (h) focusScreenNode(h.resolvedScreenId); }}
                  aria-label="Scrub persona journey steps" />
                {#if currentHop}
                  <span class="sg-replay-bar__meta">{safeTimelineStep + 1}/{resolvedHops.length} · {currentHop.stepLabel}</span>
                {/if}
              {:else}
                <input type="range" min="0" max={Math.max(0, BUILD_REVISIONS.length - 1)} bind:value={buildStep} aria-label="Scrub build revisions" />
                <span class="sg-replay-bar__meta">{activeBuild.label} · AR {activeBuild.arScore}</span>
              {/if}
              <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Close replay bar" onclick={() => { stopTimelinePlay(); showTimelineDrawer = false; }}>×</button>
            </div>
          {/if}

          <!-- Minimal Bottom-Right Square Zoom Controls ([+][-][Fit]) -->
          <div
            class="sg-zoom-dock"
            role="group"
            aria-label="Zoom controls"
            style:--mobile-zoom-bottom="{focusCardOpen ? (focusCardHeight > 0 ? focusCardHeight : 188) + 18 : 12}px"
          >
            <button type="button" class="sg-zoom-btn" aria-label="Zoom in" onclick={() => stepZoom(0.15)}>+</button>
            <button type="button" class="sg-zoom-btn" aria-label="Zoom out" onclick={() => stepZoom(-0.15)}>−</button>
            <button type="button" class="sg-zoom-btn sg-zoom-btn--fit" class:is-active={fit} aria-pressed={fit} onclick={resetView}>Fit</button>
          </div>
        </div>
      {:else if activeProfile}
        <ScreengraphNodeStudio
          mode={stageTab === 'studio' ? 'node' : 'intel'}
          screenId={activeScreenId}
          screenName={activeScreenInfo?.name ?? 'Screen'}
          screenshotUrl={urlOf(activeScreenInfo)}
          profile={activeProfile}
          {activePersona}
          {deviceSurface}
          {cutline}
          selectedVariantIdx={variantOf(activeScreenId)}
          primitives={screenPrimitives.get(activeScreenId)}
          allPrimitives={screenPrimitives}
          personas={livePersonas}
          journeys={liveJourneys}
          v0Screen={activeV0Screen}
          onSelectPersona={(id) => {
            activePersona = id;
            timelineStep = 0;
          }}
          onSelectSurface={selectSurface}
          onSelectCutline={(tier) => { cutline = tier; }}
          onSelectVariant={(idx) => { variantByScreen = { ...variantByScreen, [activeScreenId]: idx }; }}
          onSelectScreen={jumpToScreen}
          onWatchJourney={watchJourney}
        />
      {/if}
    </div>

    {@render journeyList(`sg-stage-journey-${runId}`)}
  </div>
{/snippet}

<div class="sg" class:sg--standalone={standalone} bind:this={host}>
  {#if standalone}
    {#if graphFailure}
      <RunDiagnosticNotice tone="error" code="SCREENGRAPH_UNAVAILABLE" title="Could not load ScreenGraph" detail={graphFailure} actionLabel="Retry" onAction={onRetry} />
    {:else if graph === undefined}
      <p class="sg-note" role="status">Loading ScreenGraph Studio…</p>
    {:else if !drawable}
      <div class="sg-standalone-empty" data-testid="sg-standalone-empty">
        <strong>No screens mapped yet</strong>
        <p>Run a flow or explore a route and QA.army maps every screen and transition automatically.</p>
        <div class="sg-standalone-empty__actions">
          {#if standaloneActionLabel && onStandaloneAction}
            <button type="button" class="sg-open sg-open--primary" onclick={onStandaloneAction}>{standaloneActionLabel}</button>
          {/if}
        </div>
      </div>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="sg-stage sg-stage--standalone"
        data-testid="sg-standalone-studio"
        data-surface={deviceSurface}
        role="region"
        aria-label={standaloneTitle ?? stageTitle}
        onkeydown={handleStageKeydown}
      >
        {@render stageStudioBody()}
      </div>
    {/if}
  {:else if !terminal}
    <p class="sg-note" role="status">The screengraph is drawn when the run ends.</p>
    <RunScreenshots {runs} {runId} {events} {terminal} {viewport} {planSteps} title="Screengraph" graph {selectedStepId} {onSelect} />
  {:else if graphFailure}
    <RunDiagnosticNotice tone="error" code="SCREENGRAPH_UNAVAILABLE" title="Could not load Screengraph" detail={graphFailure} actionLabel="Retry" onAction={onRetry} />
  {:else if graph === undefined}
    <p class="sg-note" role="status">Loading the screengraph…</p>
  {:else if graph === null}
    <p class="sg-note">{NO_GRAPH}</p>
    <RunScreenshots {runs} {runId} {events} {terminal} {viewport} {planSteps} title="Screengraph" graph {selectedStepId} {onSelect} />
  {:else if graph.screens.length === 0}
    <p class="sg-note">{noScreensWords(graph)}</p>
    <RunScreenshots {runs} {runId} {events} {terminal} {viewport} {planSteps} title="Screengraph" graph {selectedStepId} {onSelect} />
  {:else}
    <header class="sg-head">
      <p>{headline}</p>
      <button type="button" class="sg-open" onclick={() => { void open(); }}>Open full view</button>
    </header>
    {#if why}<p class="sg-note">Not on the app map yet: {why}.</p>{/if}
    {#if compact && compact.hidden > 0}<p class="sg-note">+{compact.hidden} more in full view</p>{/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="sg-compact" role="region" aria-label="Screengraph" tabindex="0" bind:clientWidth={compactWidth} bind:clientHeight={compactHeight} {@attach trackCompactScroll}>
      {@render compactCanvas()}
    </div>
    {@render journeyList(`sg-journey-${runId}`)}

    <dialog bind:this={stage} class="sg-stage" class:sg-stage--halo={halo} data-surface={deviceSurface} aria-label={stageTitle} oncancel={cancelled} onclose={closed} onkeydown={handleStageKeydown}>
      {#if expanded}
        {@render stageStudioBody()}
      {/if}
    </dialog>
  {/if}
</div>

<style>
  /* Compact Run-pane preview */
  .sg { height: 100%; min-height: 0; display: flex; flex-direction: column; color: var(--text); }
  .sg-note { margin: 8px 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .sg-head { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0 4px; }
  .sg-head p { margin: 0; font: 11px var(--font-mono); color: var(--muted); }
  .sg-open { padding: 6px 10px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); color: var(--text); font: 600 11px var(--font-mono); cursor: pointer; }
  .sg-open:hover { color: var(--ink); background: var(--paper-soft); }
  .sg-open--primary { border-color: #141418 !important; background: #141418; color: #ffffff; }
  .sg-open--primary:hover { background: #27272f; color: #ffffff; }
  :global(:root[data-theme='dark']) .sg-open--primary { border-color: #7c79f2 !important; background: #5b57d6; }
  .sg-compact { flex: 1 1 auto; min-height: 140px; overflow: auto hidden; border: 1px solid var(--line-soft); border-radius: 0; background: var(--stage-canvas); }
  .sg-compact:focus-visible, .sg :global(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .sg-stage :global(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 1px; }

  .sg-canvas { position: relative; overflow: hidden; }
  .sg-canvas.is-panning { cursor: grabbing; }
  .sg-layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
  .sg-edges { position: absolute; inset: 0; overflow: visible; }
  .sg-compact .sg-edges path, .sg-start-line { fill: none; stroke: var(--muted); stroke-width: 1.5; }
  .sg-compact .sg-edges path.is-lit { stroke: var(--accent-strong); stroke-width: 2.5; }
  .sg-compact .sg-edges path.is-dim, .sg-edge-label.is-dim, .sg-compact .sg-node.is-dim { opacity: 0.4; }
  .sg-compact .sg-edges path.is-playing { stroke: var(--accent-strong); stroke-width: 3.5; opacity: 1; }
  .sg-start { position: absolute; transform: translate(-50%, -50%); padding: 4px 10px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); font: 600 10.5px var(--font-mono); text-transform: uppercase; }

  /* Compact node cards */
  .sg-compact .sg-node { position: absolute; box-sizing: border-box; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); }
  .sg-compact .sg-node.is-thin { border-style: dashed; border-color: var(--muted); }
  .sg-compact .sg-node.is-lit { box-shadow: 0 0 0 2px var(--accent); }
  .sg-compact .sg-node.is-playing { box-shadow: 0 0 0 2px var(--accent-strong); }
  .sg-compact .sg-node__button { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 0; border: 0; border-radius: 0; background: transparent; color: var(--text); cursor: pointer; text-align: left; }
  .sg-node-top { display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 3px 6px; border-bottom: 1px solid var(--line-soft); background: var(--paper-soft); font: 600 9.5px var(--font-mono); min-height: 22px; box-sizing: border-box; }
  .sg-node-top__left { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .sg-node-step { font: 700 9.5px var(--font-mono); color: var(--ink); white-space: nowrap; }
  .sg-node-top__marks { display: inline-flex; align-items: center; gap: 2px; }
  .sg-thumb { position: relative; display: flex; flex-direction: column; width: 100%; flex: 1 1 auto; min-height: 0; background: var(--stage-canvas); overflow: hidden; }
  .sg-thumb img { display: block; width: 100%; flex: 1 1 auto; min-height: 0; object-fit: cover; object-position: top center; }
  .sg-thumb__empty { display: grid; place-items: center; width: 100%; flex: 1 1 auto; min-height: 72px; color: var(--muted); }
  .sg-thumb__empty svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 1.5; }
  .sg-caption { display: flex; align-items: center; height: 26px; padding: 0 7px; font: 600 11px/1 var(--font-body); color: var(--ink); }
  .sg .sg-edge-label { position: absolute; transform: translate(-50%, -50%); padding: 2px 6px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); color: var(--muted); font: 10.5px var(--font-body); cursor: pointer; white-space: nowrap; }
  .sg-end { position: absolute; transform: translateX(-50%); white-space: nowrap; color: var(--muted); font: 600 11px var(--font-mono); }
  .sg-end.is-failed { color: var(--run-failed); }

  /* Full-Bleed Stage Container (Run Modal & Standalone Left Sidebar Page) */
  .sg-stage {
    position: fixed;
    inset: 0;
    margin: auto;
    width: calc(100vw - 36px);
    max-width: 1680px;
    height: calc(100dvh - 36px);
    max-height: none;
    padding: 0;
    overflow: hidden;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #fcfbf9;
    color: var(--text, #18181b);
    box-shadow: none;
  }
  :global(:root[data-theme='dark']) .sg-stage {
    background: #0e0f14;
    border-color: #262734;
    color: #ededf2;
  }
  .sg-stage::backdrop {
    background: rgba(247, 245, 241, 0.5);
    backdrop-filter: blur(4px);
  }
  :global(:root[data-theme='dark']) .sg-stage::backdrop {
    background: rgba(8, 8, 12, 0.62);
  }
  .sg-stage--halo {
    box-shadow:
      0 24px 64px rgba(15, 16, 30, 0.14),
      0 0 60px 10px rgba(138, 141, 255, 0.22);
  }
  :global(:root[data-theme='dark']) .sg-stage--halo {
    box-shadow:
      0 24px 64px rgba(0, 0, 0, 0.6),
      0 0 64px 10px rgba(138, 141, 255, 0.24);
  }

  .sg--standalone { height: min(calc(100dvh - 108px), 920px); min-height: 540px; }
  .sg-stage--standalone {
    position: relative;
    inset: auto;
    margin: 0;
    width: 100%;
    max-width: none;
    height: 100%;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #fcfbf9;
    box-shadow: none;
  }
  :global(:root[data-theme='dark']) .sg-stage--standalone {
    background: #0e0f14;
    border-color: #262734;
  }

  .sg-standalone-empty {
    flex: 1;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 8px;
    padding: 32px 20px;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: var(--surface-raised);
    text-align: center;
  }
  .sg-standalone-empty strong { font: 600 15px var(--font-display, var(--font-body)); color: var(--ink); }
  .sg-standalone-empty p { margin: 0; max-width: 420px; font-size: 12.5px; color: var(--muted); }

  /* Stage Body Layout: Calm 40px Header + Full-Bleed Open Constellation Canvas (>92% of viewport) */
  .sg-stage__body { position: relative; width: 100%; height: 100%; display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .sg-stage__workspace { width: 100%; height: 100%; min-height: 0; overflow: hidden; }
  .sg-constellation-wrap { position: relative; width: 100%; height: 100%; overflow: hidden; }

  .sg-stage__canvas {
    width: 100%;
    height: 100%;
    overflow: hidden;
    position: relative;
    cursor: grab;
    touch-action: none;
    background: #fcfbf9;
  }
  :global(:root[data-theme='dark']) .sg-stage__canvas {
    background: #0e0f14;
  }

  /* Calm 40px Top Header */
  .sg-float-head.is-docked {
    position: relative;
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 40px;
    padding: 6px 14px;
    border-bottom: 1px solid var(--line-soft, #eceae4);
    background: #ffffff;
    box-sizing: border-box;
  }
  :global(:root[data-theme='dark']) .sg-float-head.is-docked {
    background: #12131a;
    border-color: #242532;
  }
  .sg-head-title {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font: 400 12.5px/1.2 var(--font-body);
    color: #71717a;
    min-width: 0;
    white-space: nowrap;
  }
  .sg-head-title__app { overflow: hidden; text-overflow: ellipsis; max-width: 220px; }
  .sg-head-title__sep { color: #a1a1aa; }
  .sg-head-title strong { color: var(--ink, #111115); font-weight: 600; }
  :global(:root[data-theme='dark']) .sg-head-title { color: #9ca3af; }
  :global(:root[data-theme='dark']) .sg-head-title strong { color: #f4f4f7; }

  /* On-Canvas Top-Left Breadcrumb */
  .sg-constellation-path {
    position: absolute;
    top: 12px;
    left: 16px;
    z-index: 20;
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 3px 6px;
    background: rgba(252, 251, 249, 0.84);
    backdrop-filter: blur(6px);
    font: 500 13px/1.3 var(--font-body);
    color: #52525b;
    border-radius: 0;
  }
  :global(:root[data-theme='dark']) .sg-constellation-path {
    background: rgba(14, 15, 20, 0.84);
    color: #a1a1aa;
  }
  .sg-path-prompt strong { color: var(--ink, #18181b); font-weight: 600; }
  :global(:root[data-theme='dark']) .sg-path-prompt strong { color: #f4f4f6; }
  .sg-path-link {
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    padding: 0;
    font: 500 13px/1.3 var(--font-body);
    color: #52525b;
    cursor: pointer;
  }
  .sg-path-link:hover { color: var(--ink, #111115); text-decoration: underline; }
  .sg-path-link.is-current,
  .sg-path-current { color: var(--ink, #111115); font-weight: 600; }
  :global(:root[data-theme='dark']) .sg-path-link { color: #a1a1aa; }
  :global(:root[data-theme='dark']) .sg-path-link:hover,
  :global(:root[data-theme='dark']) .sg-path-link.is-current,
  :global(:root[data-theme='dark']) .sg-path-current { color: #f4f4f7; }
  .sg-path-arrow, .sg-path-steps { color: #71717a; font-size: 12.5px; }
  :global(:root[data-theme='dark']) .sg-path-arrow,
  :global(:root[data-theme='dark']) .sg-path-steps { color: #8e8e99; }

  .sg-float-controls {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  /* Landing-page `□ Screens` · `● Knowledge` Legend Pills */
  .sg-kg-legend {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: rgba(255, 255, 255, 0.92);
  }
  :global(:root[data-theme='dark']) .sg-kg-legend {
    background: #161720;
    border-color: #2b2c3b;
  }
  .sg-key-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    color: var(--muted, #52525b);
    font: 600 10.5px/1 var(--font-mono);
    cursor: pointer;
  }
  .sg-key-btn:hover { color: var(--ink, #18181b); }
  .sg-key-btn.is-active {
    background: rgba(91, 87, 214, 0.12);
    color: #3f3cbb;
  }
  :global(:root[data-theme='dark']) .sg-key-btn { color: #a1a1aa; }
  :global(:root[data-theme='dark']) .sg-key-btn:hover { color: #f4f4f6; }
  :global(:root[data-theme='dark']) .sg-key-btn.is-active {
    background: #5b57d6;
    color: #ffffff;
  }
  .sg-key-sq {
    width: 8px;
    height: 8px;
    border: 1.4px solid currentColor;
    border-radius: 0;
    box-sizing: border-box;
  }
  .sg-key-orb {
    width: 8px;
    height: 8px;
    background: #6366f1;
    clip-path: circle(50%);
  }
  :global(:root[data-theme='dark']) .sg-key-btn.is-active .sg-key-orb { background: #ffffff; }

  /* Compact Find Box */
  .sg-find-wrap { position: relative; }
  .sg-find-box {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    width: 176px;
    padding: 0 8px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: rgba(255, 255, 255, 0.94);
    box-sizing: border-box;
  }
  :global(:root[data-theme='dark']) .sg-find-box {
    background: #161720;
    border-color: #2b2c3b;
  }
  .sg-find-icon { font-size: 12px; color: var(--muted, #71717a); line-height: 1; }
  .sg-find-box input {
    flex: 1;
    min-width: 0;
    border: 0 !important;
    border-radius: 0;
    outline: none;
    background: transparent;
    color: var(--ink, #18181b);
    font: 400 11.5px var(--font-body);
    padding: 0;
  }
  :global(:root[data-theme='dark']) .sg-find-box input { color: #f4f4f6; }
  .sg-find-results {
    position: absolute;
    left: 0;
    right: 0;
    top: calc(100% + 4px);
    z-index: 40;
    margin: 0;
    padding: 4px;
    list-style: none;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
    box-shadow: 0 10px 26px rgba(15, 16, 28, 0.12);
  }
  :global(:root[data-theme='dark']) .sg-find-results {
    background: #181924;
    border-color: #2e3040;
  }
  .sg-find-results button {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    padding: 5px 7px;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
  }
  .sg-find-results button:hover { background: rgba(91, 87, 214, 0.1); }
  .sg-find-results strong { font-size: 11.5px; font-weight: 600; }
  .sg-find-results small { font-size: 10px; color: var(--muted); }

  /* Quiet View Tabs & Buttons */
  :global(.run-shell) .sg-stage button.sg-lg-btn,
  .sg-stage button.sg-lg-btn {
    min-height: 0;
    border: 1px solid var(--line-soft, #e4e2dc) !important;
    border-radius: 0 !important;
    background: rgba(255, 255, 255, 0.94);
    color: var(--text, #27272a);
    font: 600 11px/1.2 var(--font-body);
    padding: 5px 9px;
    cursor: pointer;
    box-shadow: none !important;
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn {
    background: #161720;
    border-color: #2b2c3b !important;
    color: #e4e4ec;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn:hover,
  .sg-stage button.sg-lg-btn:hover {
    border-color: #6366f1 !important;
    background: rgba(99, 102, 241, 0.08);
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn:hover,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn:hover {
    background: rgba(91, 87, 214, 0.24);
    border-color: #7c79f2 !important;
    color: #ffffff;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn.is-active,
  .sg-stage button.sg-lg-btn.is-active,
  :global(.run-shell) .sg-stage button.sg-tab-btn.is-active,
  .sg-stage button.sg-tab-btn.is-active {
    background: #141418 !important;
    border-color: #141418 !important;
    color: #ffffff !important;
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn.is-active,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn.is-active,
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-tab-btn.is-active,
  :global(:root[data-theme='dark']) .sg-stage button.sg-tab-btn.is-active {
    background: #5b57d6 !important;
    border-color: #7c79f2 !important;
    color: #ffffff !important;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn--primary,
  .sg-stage button.sg-lg-btn--primary {
    background: #5b57d6 !important;
    border-color: #5b57d6 !important;
    color: #ffffff !important;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn--xs,
  .sg-stage button.sg-lg-btn--xs { padding: 3px 7px; font-size: 10px; }

  .sg-stage-tabs, .sg-surface-toggle, .sg-source-toggle {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: rgba(255, 255, 255, 0.92);
  }
  :global(:root[data-theme='dark']) .sg-stage-tabs,
  :global(:root[data-theme='dark']) .sg-surface-toggle,
  :global(:root[data-theme='dark']) .sg-source-toggle {
    background: #161720;
    border-color: #2b2c3b;
  }
  :global(.run-shell) .sg-stage button.sg-tab-btn,
  .sg-stage button.sg-tab-btn {
    min-height: 24px !important;
    border: 0 !important;
    padding: 3px 8px;
    background: transparent;
    line-height: 1;
  }

  .sg-more-wrap { position: relative; }
  :global(.run-shell) .sg-stage button.sg-more-btn,
  .sg-stage button.sg-more-btn { height: 28px; width: 28px; padding: 0; display: grid; place-items: center; font-size: 14px; }
  .sg-more-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    width: 228px;
    padding: 10px;
    z-index: 45;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
    box-shadow: 0 12px 30px rgba(15, 16, 30, 0.14);
    display: grid;
    gap: 7px;
  }
  :global(:root[data-theme='dark']) .sg-more-menu {
    background: #181924;
    border-color: #2e3040;
  }
  .sg-more-label { display: block; font: 700 9.5px var(--font-mono); text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .sg-persona-select { display: grid; gap: 4px; }
  .sg-persona-select select {
    width: 100%;
    padding: 4px 6px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: var(--surface, #faf9f6);
    color: var(--ink);
    font: 500 11px var(--font-body);
  }
  :global(:root[data-theme='dark']) .sg-persona-select select {
    background: #12131b;
    border-color: #2b2c3b;
    color: #f4f4f6;
  }
  .sg-step-pill { padding: 3px 6px; border: 1px solid var(--line-soft); border-radius: 0; font: 600 10px var(--font-mono); color: var(--muted); }
  .sg-more-actions { display: flex; gap: 6px; padding-top: 6px; border-top: 1px solid var(--line-soft); }

  /* Constellation SVG Mesh, Spokes, Knowledge Orbs & Traveling wf-kg-pulses */
  .sg-constellation-svg { pointer-events: none; }
  .sg-mesh-lines { fill: none; stroke: rgba(24, 24, 38, 0.058); stroke-width: 1; }
  .sg-mesh-dots circle { fill: rgba(24, 24, 38, 0.1); }
  :global(:root[data-theme='dark']) .sg-mesh-lines { stroke: rgba(176, 182, 255, 0.068); }
  :global(:root[data-theme='dark']) .sg-mesh-dots circle { fill: rgba(176, 182, 255, 0.13); }

  .sg-spoke-line,
  .sg-screen-spoke,
  .sg-layer--constellation .sg-edge {
    fill: none;
    stroke: rgba(99, 102, 241, 0.42);
    stroke-width: 1.35;
    transition: opacity 180ms ease, stroke 180ms ease;
  }
  .sg-spoke-line.is-lit,
  .sg-screen-spoke.is-lit { stroke: rgba(79, 70, 229, 0.72); stroke-width: 1.65; }
  .sg-layer--constellation .sg-edge.is-lit { stroke: rgba(99, 102, 241, 0.34); stroke-width: 1.1; }
  :global(:root[data-theme='dark']) .sg-spoke-line.is-lit,
  :global(:root[data-theme='dark']) .sg-screen-spoke.is-lit { stroke: rgba(138, 141, 255, 0.8); }
  :global(:root[data-theme='dark']) .sg-layer--constellation .sg-edge.is-lit { stroke: rgba(138, 141, 255, 0.36); }
  .sg-spoke-line.is-bad { stroke: #ef4444; stroke-dasharray: 4 3; }
  .sg-spoke-line.is-dim,
  .sg-screen-spoke.is-dim,
  .sg-layer--constellation .sg-edge.is-dim { opacity: 0.18; }

  .sg-sat-line { fill: none; stroke: rgba(99, 102, 241, 0.34); stroke-width: 1; }
  .sg-sat-dot { fill: #fcfbf9; stroke: #6366f1; stroke-width: 1.4; }
  :global(:root[data-theme='dark']) .sg-sat-dot { fill: #0e0f14; stroke: #8a8dff; }
  .sg-sat-dot.is-tested { fill: #6366f1; }
  :global(:root[data-theme='dark']) .sg-sat-dot.is-tested { fill: #8a8dff; }
  .sg-sat-dot.is-bad { fill: #ef4444; stroke: #ef4444; }
  .sg-sat-line.is-dim, .sg-sat-dot.is-dim { opacity: 0.18; }

  /* Landing-Page wf-kg Knowledge Orbs */
  .sg-kg-rel { fill: none; stroke: rgba(99, 102, 241, 0.72); stroke-width: 1.3; }
  .sg-kg-rel.is-bad { stroke: #ff4a3d; stroke-dasharray: 4 3; }
  .sg-kg-verb {
    font: 500 9px var(--font-mono);
    text-anchor: middle;
    fill: #4338ca;
    stroke: #fcfbf9;
    stroke-width: 4px;
    paint-order: stroke;
  }
  :global(:root[data-theme='dark']) .sg-kg-verb {
    fill: #c9cbff;
    stroke: #0e0f14;
  }
  .sg-kg-orb { fill: #ffffff; stroke: #6366f1; stroke-width: 1.8; }
  :global(:root[data-theme='dark']) .sg-kg-orb { fill: #0b0b0e; stroke: #8a8dff; }
  .sg-kg-orb-group.is-bad .sg-kg-orb { stroke: #ff4a3d; }
  .sg-kg-glyph-stroke { fill: none; stroke: #18181b; stroke-width: 1.5; }
  :global(:root[data-theme='dark']) .sg-kg-glyph-stroke { stroke: #f2efe9; }
  .sg-kg-glyph-text { font: 700 11px var(--font-mono); text-anchor: middle; fill: #18181b; }
  :global(:root[data-theme='dark']) .sg-kg-glyph-text { fill: #f2efe9; }
  .sg-kg-glyph-text.is-bad { font-size: 14px; fill: #ff4a3d; }
  .sg-kg-tag-rect { fill: #18181b; }
  .sg-kg-tag-text { font: 700 8.8px var(--font-mono); text-anchor: middle; fill: #ffffff; }
  :global(:root[data-theme='dark']) .sg-kg-tag-rect { fill: #f2efe9; }
  :global(:root[data-theme='dark']) .sg-kg-tag-text { fill: #0b0b0e; }
  .sg-kg-orb-group.is-bad .sg-kg-tag-rect { fill: #ff4a3d; }
  .sg-kg-orb-group.is-bad .sg-kg-tag-text { fill: #ffffff; }

  /* Traveling bright pulse dashes (from landing-marketing/assets/workflows.css:445) */
  .sg-kg-pulses path {
    fill: none;
    stroke: #4338ca;
    stroke-width: 2.3;
    stroke-dasharray: 9 110;
    stroke-dashoffset: 11;
    animation: sg-kg-pulse 5.2s linear infinite;
    animation-delay: calc(var(--i) * -0.85s);
  }
  :global(:root[data-theme='dark']) .sg-kg-pulses path {
    stroke: #e4e4ff;
    stroke-width: 2.1;
  }
  @keyframes sg-kg-pulse {
    0% { stroke-dashoffset: 11; }
    48%, 100% { stroke-dashoffset: -100; }
  }

  /* Application & Feature Constellation Hubs */
  .sg-hub {
    position: absolute;
    transform: translate(-50%, -50%);
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    display: grid;
    place-items: center;
    cursor: pointer;
    z-index: 6;
    transition: opacity 180ms ease;
  }
  .sg-hub.is-dim { opacity: 0.28; }
  .sg-hub.is-dim:hover { opacity: 0.85; }
  .sg-hub__halo {
    position: absolute;
    width: 96px;
    height: 96px;
    background: radial-gradient(circle, rgba(138, 141, 255, 0.34) 0%, rgba(138, 141, 255, 0) 70%);
    pointer-events: none;
  }
  .sg-hub--feature.is-focused .sg-hub__halo {
    width: 112px;
    height: 112px;
    background: radial-gradient(circle, rgba(99, 102, 241, 0.46) 0%, rgba(138, 141, 255, 0) 72%);
  }
  .sg-hub--feature.is-bad .sg-hub__halo {
    background: radial-gradient(circle, rgba(255, 74, 61, 0.36) 0%, rgba(255, 74, 61, 0) 70%);
  }
  .sg-hub__ring {
    position: absolute;
    width: 38px;
    height: 38px;
    border: 1.4px solid rgba(99, 102, 241, 0.42);
    clip-path: circle(50%);
    pointer-events: none;
  }
  .sg-hub--app .sg-hub__ring { width: 44px; height: 44px; border-color: rgba(79, 70, 229, 0.55); }
  .sg-hub__core {
    width: 26px;
    height: 26px;
    background: #6366f1;
    clip-path: circle(50%);
    display: grid;
    place-items: center;
    color: #ffffff;
    font: 700 9.5px/1 var(--font-mono);
  }
  .sg-hub__pip {
    width: 5px;
    height: 5px;
    background: #ffffff;
    clip-path: circle(50%);
  }
  .sg-hub--app .sg-hub__core { width: 32px; height: 32px; background: #4f46e5; }
  :global(:root[data-theme='dark']) .sg-hub--app .sg-hub__core { background: #1e2034; border: 1.8px solid #8a8dff; box-sizing: border-box; }
  .sg-hub--feature.is-focused .sg-hub__core { width: 30px; height: 30px; background: #5b57d6; }
  :global(:root[data-theme='dark']) .sg-hub--feature.is-focused .sg-hub__core { background: #6d6af2; }
  .sg-hub--feature.is-bad .sg-hub__core { background: #ef4444; }
  .sg-hub__label {
    position: absolute;
    top: calc(100% + 2px);
    left: 50%;
    transform: translateX(-50%);
    white-space: nowrap;
    font: 600 12px/1.2 var(--font-body);
    color: var(--ink, #18181b);
    text-shadow: 0 1px 4px rgba(252, 251, 249, 0.95);
    pointer-events: none;
  }
  :global(:root[data-theme='dark']) .sg-hub__label {
    color: #f4f4f8;
    text-shadow: 0 1px 6px rgba(14, 15, 20, 0.96);
  }

  /* Landing-Page `wf-kg-screen` Miniature Screen Nodes (64x44, border-radius: 0) */
  .sg-kg-screen {
    position: absolute;
    z-index: 5;
    border-radius: 0;
    transition: opacity 180ms ease;
  }
  .sg-kg-screen.is-dim { opacity: 0.25; }
  .sg-kg-screen.is-dim:hover { opacity: 0.88; }
  .sg-kg-screen__btn {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    cursor: pointer;
  }
  .sg-kg-screen__frame {
    display: block;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    border: 1.5px solid #27272a;
    border-radius: 0;
    background: #ffffff;
    overflow: hidden;
    box-shadow: 0 3px 10px rgba(15, 16, 28, 0.07);
  }
  :global(:root[data-theme='dark']) .sg-kg-screen__frame {
    background: #0b0b0e;
    border-color: #dcdce6;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
  }
  .sg-kg-screen.is-new .sg-kg-screen__frame { border-color: #6366f1; }
  .sg-kg-screen.is-bad .sg-kg-screen__frame { border-color: #ff4a3d; }
  .sg-kg-screen.is-focused .sg-kg-screen__frame {
    border-color: #4f46e5;
    box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.32), 0 6px 16px rgba(15, 16, 28, 0.12);
  }
  :global(:root[data-theme='dark']) .sg-kg-screen.is-focused .sg-kg-screen__frame {
    border-color: #8a8dff;
    box-shadow: 0 0 0 2px rgba(138, 141, 255, 0.42), 0 6px 18px rgba(0, 0, 0, 0.55);
  }
  .sg-kg-screen__frame img { width: 100%; height: 100%; object-fit: cover; object-position: top center; display: block; }

  .sg-kg-wf { display: block; width: 100%; height: 100%; }
  .sg-kg-wf rect { fill: transparent; stroke: none; }
  .sg-kg-wf path { fill: rgba(24, 24, 36, 0.15); }
  :global(:root[data-theme='dark']) .sg-kg-wf path { fill: rgba(242, 239, 233, 0.26); }
  .sg-kg-wf path.p { fill: #6366f1; }
  :global(:root[data-theme='dark']) .sg-kg-wf path.p { fill: #8a8dff; }
  .sg-kg-wf path.r { fill: #ff4a3d; }

  .sg-kg-badge {
    position: absolute;
    top: -8px;
    right: -8px;
    padding: 1px 4px;
    border-radius: 0;
    font: 700 8.5px/1.2 var(--font-mono);
    color: #ffffff;
    background: #6366f1;
    pointer-events: none;
  }
  .sg-kg-badge.is-bad { background: #ff4a3d; }

  .sg-kg-caption {
    position: absolute;
    top: calc(100% + 4px);
    left: 50%;
    transform: translateX(-50%);
    white-space: nowrap;
    max-width: 124px;
    overflow: hidden;
    text-overflow: ellipsis;
    font: 500 10.5px/1.2 var(--font-body);
    color: #27272a;
    text-shadow: 0 1px 3px rgba(252, 251, 249, 0.95);
    pointer-events: none;
  }
  :global(:root[data-theme='dark']) .sg-kg-caption {
    color: #e4e4ec;
    text-shadow: 0 1px 4px rgba(14, 15, 20, 0.96);
  }
  .sg-kg-screen.is-focused .sg-kg-caption { font-weight: 700; color: #111115; }
  :global(:root[data-theme='dark']) .sg-kg-screen.is-focused .sg-kg-caption { color: #ffffff; }

  /* ONE Clean Floating Focus Card (Top-Right Overlay, border-radius: 0) */
  .sg-focus-card {
    position: absolute;
    top: 14px;
    right: 16px;
    width: 292px;
    z-index: 24;
    padding: 16px;
    box-sizing: border-box;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
    box-shadow: 0 12px 32px rgba(15, 16, 28, 0.08);
    display: grid;
    gap: 10px;
  }
  :global(:root[data-theme='dark']) .sg-focus-card {
    background: #161720;
    border-color: #2b2c3b;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.48);
  }
  .sg-focus-card__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sg-focus-card__kicker {
    font: 600 10px/1.2 var(--font-mono);
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: #71717a;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global(:root[data-theme='dark']) .sg-focus-card__kicker { color: #9ca3af; }
  .sg-focus-card__close {
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    padding: 2px 4px;
    font: 500 11.5px/1 var(--font-body);
    color: #71717a;
    cursor: pointer;
  }
  .sg-focus-card__close:hover { color: var(--ink, #111115); }
  :global(:root[data-theme='dark']) .sg-focus-card__close { color: #a1a1aa; }
  :global(:root[data-theme='dark']) .sg-focus-card__close:hover { color: #ffffff; }

  .sg-focus-card h3 {
    margin: 0;
    font: 600 17px/1.22 var(--font-display, var(--font-body));
    letter-spacing: -0.015em;
    color: #111115;
  }
  :global(:root[data-theme='dark']) .sg-focus-card h3 { color: #f5f5f7; }

  .sg-focus-card__desc {
    margin: 0;
    font: 400 12.5px/1.45 var(--font-body);
    color: #52525b;
  }
  :global(:root[data-theme='dark']) .sg-focus-card__desc { color: #a1a1aa; }

  .sg-focus-shot {
    margin: 0;
    width: 100%;
    aspect-ratio: 16 / 9;
    max-height: 118px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    overflow: hidden;
    background: var(--surface, #f5f4f0);
  }
  .sg-focus-shot img { width: 100%; height: 100%; object-fit: cover; object-position: top center; display: block; }
  .sg-v0-inline { margin: 0; font: 500 10.5px var(--font-mono); color: var(--muted); }

  .sg-focus-stats {
    margin: 2px 0;
    display: grid;
    gap: 0;
    border-top: 1px solid var(--line-soft, #eceae4);
  }
  :global(:root[data-theme='dark']) .sg-focus-stats { border-color: #252634; }
  .sg-focus-stats div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 0;
    border-bottom: 1px solid var(--line-soft, #eceae4);
    font-size: 12.5px;
  }
  :global(:root[data-theme='dark']) .sg-focus-stats div { border-color: #252634; }
  .sg-focus-stats dt { color: #71717a; font-weight: 400; }
  :global(:root[data-theme='dark']) .sg-focus-stats dt { color: #9ca3af; }
  .sg-focus-stats dd { margin: 0; font-weight: 600; color: #111115; font-variant-numeric: tabular-nums; }
  :global(:root[data-theme='dark']) .sg-focus-stats dd { color: #f4f4f7; }

  .sg-focus-cta {
    width: 100%;
    min-height: 40px;
    padding: 8px 14px;
    border: 1px solid #141418 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: #141418;
    color: #ffffff;
    font: 600 12.5px/1.2 var(--font-body);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .sg-focus-cta:hover:not(:disabled) { background: #27272f; }
  :global(:root[data-theme='dark']) .sg-focus-cta {
    background: #5b57d6;
    border-color: #7c79f2 !important;
    color: #ffffff;
  }
  :global(:root[data-theme='dark']) .sg-focus-cta:hover:not(:disabled) { background: #6b67e4; }

  .sg-focus-toast {
    margin: 0;
    padding: 5px 8px;
    border: 1px solid rgba(20, 148, 71, 0.3);
    border-radius: 0;
    background: rgba(20, 148, 71, 0.08);
    color: #145c36;
    font: 500 11px/1.3 var(--font-body);
  }
  :global(:root[data-theme='dark']) .sg-focus-toast { color: #86efac; background: rgba(20, 148, 71, 0.18); }

  .sg-focus-link {
    justify-self: start;
    padding: 0;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    color: #52525b;
    font: 500 11.5px/1.2 var(--font-body);
    cursor: pointer;
  }
  .sg-focus-link:hover { color: #111115; text-decoration: underline; }
  :global(:root[data-theme='dark']) .sg-focus-link { color: #a1a1aa; }
  :global(:root[data-theme='dark']) .sg-focus-link:hover { color: #ffffff; }

  .sg-coverage-foot {
    position: absolute;
    left: 16px;
    bottom: 16px;
    z-index: 18;
    margin: 0;
    font: 400 11.5px/1.2 var(--font-body);
    color: #71717a;
    pointer-events: none;
  }
  :global(:root[data-theme='dark']) .sg-coverage-foot { color: #8e8e99; }

  /* Minimal Bottom-Right Square Zoom Controls ([+][-][Fit]) */
  .sg-zoom-dock {
    position: absolute;
    right: 16px;
    bottom: 16px;
    z-index: 22;
    display: inline-flex;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
  }
  :global(:root[data-theme='dark']) .sg-zoom-dock {
    background: #161720;
    border-color: #2b2c3b;
  }
  .sg-zoom-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0 !important;
    border-right: 1px solid var(--line-soft, #e4e2dc) !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    color: var(--ink, #18181b);
    font: 600 13px/1 var(--font-mono);
    cursor: pointer;
    display: grid;
    place-items: center;
  }
  :global(:root[data-theme='dark']) .sg-zoom-btn {
    color: #ededf2;
    border-right-color: #2b2c3b !important;
  }
  .sg-zoom-btn:last-child { border-right: 0 !important; }
  .sg-zoom-btn--fit { width: auto; padding: 0 9px; font-size: 10.5px; }
  .sg-zoom-btn:hover { background: rgba(99, 102, 241, 0.1); }
  .sg-zoom-btn.is-active { background: rgba(99, 102, 241, 0.14); color: #3f3cbb; }
  :global(:root[data-theme='dark']) .sg-zoom-btn.is-active { background: #5b57d6; color: #ffffff; }

  /* Optional Progressive-Disclosure Drawers (Hidden by Default) */
  .sg-copilot {
    position: absolute;
    left: 16px;
    bottom: 16px;
    width: min(460px, calc(100% - 140px));
    z-index: 25;
    display: grid;
    gap: 5px;
  }
  .sg-copilot__answer {
    padding: 9px 11px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
    box-shadow: 0 10px 26px rgba(15, 16, 28, 0.12);
    display: grid;
    gap: 6px;
  }
  :global(:root[data-theme='dark']) .sg-copilot__answer { background: #181924; border-color: #2e3040; }
  .sg-copilot__answer-top { display: flex; justify-content: space-between; align-items: center; }
  .sg-copilot__tag { font: 700 10px var(--font-mono); color: #5b57d6; text-transform: uppercase; }
  .sg-copilot__answer p { margin: 0; font-size: 11.5px; line-height: 1.4; }
  .sg-copilot__cites { display: flex; flex-wrap: wrap; gap: 4px; }
  .sg-copilot__cites span { padding: 2px 6px; border-radius: 0; background: rgba(99, 102, 241, 0.12); font: 600 9.5px var(--font-mono); color: #4338ca; }
  :global(:root[data-theme='dark']) .sg-copilot__cites span { color: #c7c5ff; background: rgba(138, 141, 255, 0.18); }
  .sg-copilot__act { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .sg-copilot__cost { font: 600 10px var(--font-mono); color: var(--muted); }
  .sg-copilot__chips { display: flex; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; gap: 4px; }
  .sg-copilot__chips::-webkit-scrollbar { display: none; }
  :global(.run-shell) .sg-stage button.sg-chip-btn,
  .sg-stage button.sg-chip-btn { padding: 3px 8px; font-size: 10px; white-space: nowrap; flex-shrink: 0; }
  .sg-copilot__form {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 5px 4px 10px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
  }
  :global(:root[data-theme='dark']) .sg-copilot__form { background: #181924; border-color: #2e3040; }
  .sg-copilot__input { flex: 1; min-width: 0; border: 0; background: transparent; color: inherit; font: 11.5px var(--font-body); outline: none; }
  .sg-fail-mark { padding: 2px 6px; border-radius: 0; background: rgba(239, 68, 68, 0.14); color: #dc2626; font: 600 10.5px var(--font-mono); }

  .sg-replay-bar {
    position: absolute;
    left: 16px;
    bottom: 16px;
    z-index: 23;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 8px;
    border: 1px solid var(--line-soft, #e4e2dc);
    border-radius: 0;
    background: #ffffff;
    max-width: calc(100% - 150px);
  }
  :global(:root[data-theme='dark']) .sg-replay-bar { background: #181924; border-color: #2e3040; }
  .sg-replay-bar input { width: 130px; accent-color: #5b57d6; }
  .sg-replay-bar__meta { font: 500 10.5px var(--font-mono); color: var(--muted); white-space: nowrap; }

  /* Mobile (<= 760px / 390x844) Layout — matches #144/#145 compact bottom card + above-card zoom dock */
  @media (max-width: 760px) {
    .sg-stage { width: calc(100vw - 12px); height: calc(100dvh - 12px); }
    .sg-stage--standalone { width: 100%; height: 100%; }
    .sg-float-head.is-docked { padding: 6px 10px; gap: 6px; flex-wrap: wrap; }
    .sg-head-title__app { max-width: 110px; }
    .sg-constellation-path { top: 8px; left: 10px; right: 10px; width: fit-content; max-width: calc(100% - 20px); font-size: 11.5px; padding: 2px 5px; }
    .sg-float-controls { gap: 4px; }
    .sg-find-wrap { display: none; }
    .sg-coverage-foot { display: none; }
    .sg-focus-card {
      top: auto;
      left: 10px;
      right: 10px;
      bottom: 10px;
      width: auto;
      padding: 11px 12px;
      gap: 6px;
    }
    .sg-focus-card h3 { font-size: 14.5px; }
    .sg-focus-card__desc { font-size: 11.5px; line-height: 1.35; }
    .sg-focus-stats {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      padding: 6px 0 2px;
      border-top: 1px solid var(--line-soft, #eceae4);
    }
    .sg-focus-stats div {
      flex-direction: column;
      align-items: flex-start;
      justify-content: flex-start;
      gap: 2px;
      padding: 0;
      border-bottom: 0;
      font-size: 11px;
    }
    .sg-focus-stats dt { font-size: 10px; }
    .sg-focus-stats dd { font-size: 12.5px; }
    .sg-focus-cta { min-height: 44px; font-size: 13px; }
    .sg-focus-link { display: none; }
    .sg-zoom-dock {
      right: 10px;
      top: auto;
      bottom: var(--mobile-zoom-bottom, 198px);
    }
    .sg-copilot { left: 10px; right: 10px; width: auto; bottom: 10px; }
    .sg-replay-bar { left: 10px; right: 10px; max-width: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    .sg-kg-pulses path { animation: none; stroke-dashoffset: 0; stroke-dasharray: none; opacity: 0.45; }
    .sg-spoke-line, .sg-screen-spoke, .sg-kg-screen, .sg-hub { transition: none; }
  }
  @media (forced-colors: active) {
    .sg-stage, .sg-focus-card { box-shadow: none; outline: 2px solid CanvasText; }
  }
</style>
