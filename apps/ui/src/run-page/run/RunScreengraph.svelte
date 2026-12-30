<script lang="ts">
  // The Screengraph tab (spec §8, §9, §18.6): compact view in the Run pane + glowing Liquid Glass
  // expanded stage over the Run popup with interactive pan/zoom/drag, Sushi Menu lenses, Bottom Timeline,
  // CopilotKit bar, Knowledge Node Studio & Subtle UI Polish generator, and Journeys & Intel.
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
  import { formatDuration } from './run-detail-model';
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
    CULL_LIMIT,
    DESKTOP_LAYOUT_DIMS,
    EDGE_DASH,
    EDGE_DOT,
    MOBILE_LAYOUT_DIMS,
    NODE_HEIGHT,
    NODE_WIDTH,
    basisWords,
    compactSubset,
    coverageWords,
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
    layoutClusteredStage,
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
    CUTLINE_TIERS,
    DEFAULT_LENS_FLAGS,
    ROLE_META,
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
    /** undefined while loading; null when the run has none. */
    graph: Graph | null | undefined;
    graphFailure?: string | null;
    /** undefined while loading; null when the run isn't on a map (or it couldn't be loaded: appMapFailure says why). */
    appMap: RunAppMapView | null | undefined;
    appMapFailure?: string | null;
    onRetry: () => void;
    viewport?: { width: number; height: number } | null;
    planSteps?: readonly TranscriptPlanStep[];
    /** When true, mounts the full ScreenGraph Studio inline as a standalone page (Left Sidebar ScreenGraph tab). */
    standalone?: boolean;
    standaloneTitle?: string | null;
    standaloneActionLabel?: string | null;
    onStandaloneAction?: (() => void) | null;
  } = $props();

  type Mode = 'compact' | 'stage';
  type StageTab = 'graph' | 'studio' | 'intel';
  type TimelineMode = 'persona' | 'builds';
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

  const EASE = 'cubic-bezier(.2,0,0,1)';
  const ANCHOR_CHIPS = 8;
  const NO_GRAPH = "This run has no screengraph. Screens are mapped from the element trees kept with each step; runs from before Screengraph, and runs on other lanes, don't have them. Its screenshots, in order:";
  const FOOTNOTE = "Screens are grouped by the app's element ids, not by pixels: the same layout with different content is one screen. Identity qa-army-tree v1.";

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

  // --- Live #537/#538/#541 Backend State (hydrates seamlessly when hosted bridge is attached) ---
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

  // --- What is drawn ---
  let drawable = $derived(terminal && !graphFailure && ((!!graph && graph.screens.length > 0) || (graphSource === 'crawl' && !!crawlRunGraph && crawlRunGraph.screens.length > 0)));
  let why = $derived(graphSource === 'crawl' ? null : (graph && graph.screens.length > 0 ? notPlacedWhy(graph, appMap ?? null, appMapFailure) : null));
  /** The app map when the run is placed on it; null draws the run's own graph or crawled v0 graph. */
  let view = $derived(graphSource === 'crawl' ? null : (graph && appMap && why === null ? appMap : null));
  let layout = $derived(!drawable || !renderGraph ? null : view ? layoutAppMap(view.map, activeDims) : layoutRunGraph(renderGraph, activeDims));
  let nodeW = $derived(layout?.nodeWidth ?? activeDims.nodeWidth);
  let nodeH = $derived(layout?.nodeHeight ?? activeDims.nodeHeight);
  let nodeById = $derived(new Map((layout?.nodes ?? []).map(node => [node.id, node])));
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

  // Studio profiles enrich each node with controls, roles, variants, build drift & subtle UI polishes.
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

  /** The run's moves on each drawn path (through the placements on the app map). */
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

  /** The screen the replay is on, and the move into it, in drawn ids. */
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

  // --- Figma Section Cluster State, Semantic Zoom LOD, and Navigator Rail ---
  let lenses = $state<LensFlags>({ ...DEFAULT_LENS_FLAGS });
  let collapsedSections = $state<ReadonlySet<string>>(new Set());
  let navCollapsedSections = $state<ReadonlySet<string>>(new Set());
  let lodMode = $state<'artboards' | 'sections'>('artboards');
  let manualLowZoom = $state(false);
  let navOpen = $state(typeof window !== 'undefined' ? window.innerWidth > 820 : true);
  let navQuery = $state('');
  let navInputEl = $state<HTMLInputElement>();
  let stageCanvasEl = $state<HTMLDivElement>();
  let copilotMinimized = $state(false);

  let areaOfMap = $derived.by(() => {
    const m = new Map<string, string>();
    for (const [id, prof] of profiles) m.set(id, prof.area);
    return m;
  });
  let stageSectionsOnly = $derived(lodMode === 'sections' || manualLowZoom);
  let effectiveLod = $derived<'artboards' | 'sections'>(stageSectionsOnly ? 'sections' : 'artboards');
  let stageClustered = $derived(
    layout && lenses.areas
      ? layoutClusteredStage(layout, areaOfMap, area => AREA_COLORS[area] ?? '#5b5bd6', {
          collapsed: collapsedSections,
          sectionsOnly: stageSectionsOnly,
        })
      : null,
  );
  let stageLayout = $derived(stageClustered ? stageClustered.layout : layout);
  let stageNodeById = $derived(new Map((stageLayout?.nodes ?? []).map(n => [n.id, n])));
  let stageCurves = $derived(stageLayout ? edgeCurves(stageLayout) : []);

  let navSectionTree = $derived.by(() => {
    const q = navQuery.trim().toLowerCase();
    const groups = new Map<string, { id: string; area: string; color: string; items: NodeInfo[] }>();
    for (const node of layout?.nodes ?? []) {
      const info = nodes.get(node.id);
      if (!info) continue;
      const area = areaOfMap.get(node.id) ?? 'Verification';
      if (q && !info.name.toLowerCase().includes(q) && !info.id.toLowerCase().includes(q) && !area.toLowerCase().includes(q)) {
        continue;
      }
      const secId = stageClustered?.sectionOf.get(node.id) ?? `sec:${area.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      let group = groups.get(secId);
      if (!group) {
        group = { id: secId, area, color: AREA_COLORS[area] ?? '#5b5bd6', items: [] };
        groups.set(secId, group);
      }
      group.items.push(info);
    }
    return [...groups.values()];
  });

  function layoutFor(mode: Mode) {
    return mode === 'compact' ? layout : stageLayout;
  }

  function shownIn(mode: Mode): ReadonlySet<string> | null {
    return mode === 'compact' && compact && compact.hidden > 0 ? compact.ids : null;
  }
  function boxOf(mode: Mode) {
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
  /** How far each canvas is scrolled: the compact pane by hand, the stage when focus lands on a screen off to the side. */
  let compactScroll = $state.raw({ x: 0, y: 0 });
  let stageScroll = $state.raw({ x: 0, y: 0 });
  let nodeOffsets = $state.raw<Record<string, { dx: number; dy: number }>>({});
  let draggingNode = $state<{ id: string; startX: number; startY: number; origDx: number; origDy: number; moved: boolean } | null>(null);
  let panning = $state<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  function baseFitScale(mode: Mode): number {
    const box = boxOf(mode);
    if (box.width <= 0 || box.height <= 0) return 1;
    if (mode === 'compact') return compactHeight > 0 ? Math.max(0.15, Math.min(1, (compactHeight - 12) / box.height)) : 0.4;
    if (!fit || stageWidth <= 0 || stageHeight <= 0) return 1;
    const padW = Math.max(120, stageWidth - 28);
    const padH = Math.max(120, stageHeight - 112);
    const fitted = Math.max(0.2, Math.min(1, padW / box.width, padH / box.height));
    const isNarrowViewport = typeof window !== 'undefined' && window.innerWidth <= 520;
    return isNarrowViewport && effectiveLod !== 'sections' ? Math.max(0.52, fitted) : fitted;
  }

  function scaleOf(mode: Mode): number {
    const base = baseFitScale(mode);
    if (mode === 'compact') return base;
    return Math.max(0.2, Math.min(2, base * userZoom));
  }

  /** Where the stage puts the box's top left: centred, then panned. */
  function stageOrigin(box: { width: number }, scale: number) {
    return { x: pan.x + Math.max(12, (stageWidth - box.width * scale) / 2), y: pan.y + 16 };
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
    const clamped = Math.max(0.25, Math.min(2, Number(targetScale.toFixed(3))));
    const prevScale = scaleOf('stage');
    const box = boxOf('stage');
    const prevOrigin = stageOrigin(box, prevScale);
    const cx = anchor?.x ?? Math.max(160, stageWidth / 2);
    const cy = anchor?.y ?? Math.max(120, stageHeight / 2);
    const worldX = box.x + (cx - prevOrigin.x) / (prevScale || 1);
    const worldY = box.y + (cy - prevOrigin.y) / (prevScale || 1);

    fit = false;
    userZoom = clamped;
    const baseCenteredX = Math.max(12, (stageWidth - box.width * clamped) / 2);
    pan = {
      x: cx - (worldX - box.x) * clamped - baseCenteredX,
      y: cy - (worldY - box.y) * clamped - 16,
    };
    if (lodMode === 'artboards') {
      manualLowZoom = clamped < 0.48;
    }
  }

  function stepZoom(delta: number) {
    setStageScaleAround(scaleOf('stage') + delta);
  }
  function resetView() {
    fit = true;
    userZoom = 1;
    manualLowZoom = false;
    pan = { x: 0, y: 0 };
    nodeOffsets = {};
  }

  function setLodMode(next: 'artboards' | 'sections') {
    lodMode = next;
    manualLowZoom = false;
    fit = true;
    userZoom = 1;
    pan = { x: 0, y: 0 };
  }

  function toggleSectionCollapse(secId: string) {
    const next = new Set(collapsedSections);
    if (next.has(secId)) next.delete(secId);
    else next.add(secId);
    collapsedSections = next;
  }

  function toggleNavSection(secId: string) {
    const next = new Set(navCollapsedSections);
    if (next.has(secId)) next.delete(secId);
    else next.add(secId);
    navCollapsedSections = next;
  }

  function panStageToWorldCenter(wx: number, wy: number, targetScale?: number) {
    const s = targetScale ?? Math.max(0.65, Math.min(1.15, scaleOf('stage')));
    fit = false;
    userZoom = s;
    manualLowZoom = false;
    const box = boxOf('stage');
    const baseCenteredX = Math.max(12, (stageWidth - box.width * s) / 2);
    const vw = stageWidth || 800;
    const vh = stageHeight || 520;
    pan = {
      x: vw / 2 - (wx - box.x) * s - baseCenteredX,
      y: vh / 2 - (wy - box.y) * s - 16,
    };
  }

  function focusSectionFrame(secId: string) {
    const frame = stageClustered?.frames.find(f => f.id === secId);
    if (frame) {
      panStageToWorldCenter(frame.x + frame.width / 2, frame.y + frame.height / 2, Math.min(0.95, Math.max(0.55, scaleOf('stage'))));
    }
    if (typeof window !== 'undefined' && window.innerWidth <= 820) navOpen = false;
  }

  function expandOrFocusSection(secId: string) {
    if (lodMode === 'sections' || manualLowZoom) {
      lodMode = 'artboards';
      manualLowZoom = false;
      const next = new Set(collapsedSections);
      next.delete(secId);
      collapsedSections = next;
      void tick().then(() => focusSectionFrame(secId));
      return;
    }
    toggleSectionCollapse(secId);
  }

  function selectFromNavigator(screenId: string) {
    const secId = stageClustered?.sectionOf.get(screenId);
    if (secId && collapsedSections.has(secId)) {
      const next = new Set(collapsedSections);
      next.delete(secId);
      collapsedSections = next;
    }
    if (lodMode === 'sections' || manualLowZoom) {
      lodMode = 'artboards';
      manualLowZoom = false;
    }
    selected = { kind: 'screen', id: screenId };
    focusId = screenId;
    if (typeof window !== 'undefined' && window.innerWidth > 900) asideOpen = true;
    if (typeof window !== 'undefined' && window.innerWidth <= 820) navOpen = false;
    void tick().then(() => {
      const n = stageNodeById.get(screenId);
      if (n) panStageToWorldCenter(n.x + nodeW / 2, n.y + nodeH / 2, Math.max(0.75, Math.min(1.1, scaleOf('stage'))));
    });
  }

  const MINI_W = 132;
  const MINI_H = 84;
  let minimapDragging = false;
  function panFromMinimap(event: PointerEvent) {
    if (!stageLayout) return;
    const svg = event.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    const box = boxOf('stage');
    const worldW = Math.max(1, box.width || stageLayout.width);
    const worldH = Math.max(1, box.height || stageLayout.height);
    const mScale = Math.min(MINI_W / worldW, MINI_H / worldH);
    const wx = box.x + (event.clientX - rect.left) / (mScale || 1);
    const wy = box.y + (event.clientY - rect.top) / (mScale || 1);
    panStageToWorldCenter(wx, wy, scaleOf('stage'));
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
    if ((event.target as HTMLElement | null)?.closest('button')) return;
    panning = { startX: event.clientX, startY: event.clientY, origX: pan.x, origY: pan.y };
  }

  // --- Stage Experience State (Tabs, Persona, Sushi Menu, Bottom Timeline, Copilot, Inspector) ---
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
  let sushiOpen = $state(false);
  let timelineMode = $state<TimelineMode>('persona');
  let timelineStep = $state(0);
  let buildStep = $state(0);
  let timelinePlaying = $state(false);
  let variantByScreen = $state<Record<string, number>>({});
  let asideOpen = $state(typeof window !== 'undefined' ? window.innerWidth > 900 : true);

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

    /** The step kinds of the moves into each screen: the run's first, then the map's. */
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

  function selectSurface(surface: DeviceSurface) {
    surfacePinnedByUser = true;
    deviceSurface = surface;
    resetView();
  }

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
        if (timelineStep >= maxIdx) {
          timelineStep = 0;
        } else {
          timelineStep += 1;
        }
        const hop = resolvedHops[timelineStep];
        if (hop) selected = { kind: 'screen', id: hop.resolvedScreenId };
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
      if (hop) selected = { kind: 'screen', id: hop.resolvedScreenId };
    } else {
      const max = Math.max(0, BUILD_REVISIONS.length - 1);
      buildStep = Math.max(0, Math.min(max, buildStep + dir));
    }
  }

  function jumpToScreen(screenId: string, openStudio = false) {
    const ids = layout?.nodes.map(n => n.id) ?? [];
    const target = ids.find(id => id === screenId || id.toLowerCase().includes(screenId)) ?? ids[0];
    if (target) {
      selected = { kind: 'screen', id: target };
      focusId = target;
      if (openStudio) stageTab = 'studio';
      else asideOpen = true;
    }
  }

  function watchJourney(item: JourneyCutlineItem) {
    activePersona = item.personaId;
    timelineMode = 'persona';
    timelineStep = 0;
    stageTab = 'graph';
    const first = resolvedHops[0]?.resolvedScreenId ?? layout?.nodes[0]?.id;
    if (first) selected = { kind: 'screen', id: first };
    if (!timelinePlaying) toggleTimelinePlay();
  }

  function toggleLens(key: keyof LensFlags) {
    lenses = { ...lenses, [key]: !lenses[key] };
  }

  function variantOf(id: string): number {
    return variantByScreen[id] ?? 0;
  }
  function cycleVariant(id: string, total: number, dir: -1 | 1) {
    const cur = variantOf(id);
    variantByScreen = { ...variantByScreen, [id]: (cur + dir + total) % total };
  }

  let activeScreenId = $derived.by(() => {
    if (selected?.kind === 'screen' && nodes.has(selected.id)) return selected.id;
    if (currentHop && nodes.has(currentHop.resolvedScreenId)) return currentHop.resolvedScreenId;
    return layout?.nodes[0]?.id ?? '';
  });
  let activeScreenInfo = $derived(nodes.get(activeScreenId));
  let activeProfile = $derived(profiles.get(activeScreenId));
  let activeV0Compact = $derived<ScreenNodeV0 | null>(
    crawlGraph?.screens.find(s => s.id === activeScreenId) ?? null,
  );
  let activeV0Screen = $derived<ScreenNodeV0 | ScreenNodeDetailV0 | null>(
    nodeDetails[activeScreenId] ?? activeV0Compact,
  );

  function updateQuotaFromError(err: unknown) {
    const maybe = err as { status?: number; problem?: QuotaProblem } | null;
    if (maybe?.status === 402 || maybe?.problem?.code === 'BYOK_OR_UPGRADE_REQUIRED') {
      const upgradeUrl = maybe.problem?.upgrade_url ?? '/dashboard';
      copilotAnswer = {
        summary: maybe.problem?.title || 'Plan Run or saved Test limit reached. Upgrade to continue.',
        citations: ['402 BYOK_OR_UPGRADE_REQUIRED', maybe.problem?.reason ?? 'QUOTA_REACHED'],
        actionLabel: 'Upgrade',
        actionKind: 'open-upgrade',
        upgradeUrl,
        contractStatus: 'error',
      };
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
      // Fall back cleanly to canonical compiled product catalog when backend routes are unavailable.
    }
  }

  async function askCopilot(promptText?: string) {
    const q = (promptText ?? copilotInput).trim();
    if (!q) return;
    copilotInput = q;
    copilotDraftConfirmed = false;
    const name = activeScreenInfo?.name ?? 'Checkout';
    const lower = q.toLowerCase();
    const projectId = backendBridge?.projectId ?? '';
    const hasProjectId = PROJECT_ID_RE.test(projectId);

    // Mutating actions stop on an Ask-vs-Act confirmation card before executing.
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
        actionLabel: 'Confirm · Save Test (0 Runs)',
        actionKind: 'create-test',
        askActCost: 'Saves 1 Test in Project catalog (does not start a Run)',
        copilotAction: 'create_test_from_intent',
      };
      copilotOpen = true;
      return;
    }

    // Read-only actions invoke qa.army.copilot.v0 live when connected.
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
              summary: `Loaded ${exec.result.output.personas.length} canonical Personas from qa.army.copilot.v0 (${exec.result.output.personas.slice(0, 3).map(p => p.name).join(' · ')}…).`,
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
              summary: `Loaded ${exec.result.output.journeys.length} ranked Critical Journeys across slots ${exec.result.output.slots.join(' / ')} from qa.army.copilot.v0.`,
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
          title: 'Multi-Cloud BYOK provider retry banner lacks inline focus and aria-errormessage',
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
  /** The screens on show: the compact view asks for this run's, the stage for all of them. */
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
    // The same set while the same screens show, so a screenshot that failed to load isn't asked for again on every update.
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

  // --- Selection and the replay ---
  let selected = $state<{ kind: 'screen' | 'move'; id: string } | null>(null);
  let focusId = $state<string | null>(null);
  function rovingIn(mode: Mode): string | null {
    const shown = shownIn(mode);
    const ok = (id: string | null | undefined): id is string => !!id && nodes.has(id) && (shown === null || shown.has(id));
    if (ok(focusId)) return focusId;
    if (ok(playing?.screen)) return playing.screen;
    return layout?.nodes.find(node => ok(node.id))?.id ?? null;
  }

  // --- What each canvas mounts: everything up to CULL_LIMIT screens, then only what its viewport shows ---
  let compactRect: Rect | null = null;
  let stageRect: Rect | null = null;
  // The same rect object while the view stays in its cells, so panning doesn't redo the culling every frame.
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
    }, { width: nodeW, height: nodeH });
    return sameRect(stageRect, next) ? stageRect : (stageRect = next);
  });
  /** Dragged screens stay mounted. One string, so it changes when a drag starts, not as it moves. */
  let movedIds = $derived(Object.keys(nodeOffsets).join('\n'));
  function drawnIn(mode: Mode) {
    const active = layoutFor(mode);
    const activeCurves = mode === 'compact' ? curves : stageCurves;
    const hidden = mode === 'stage' ? stageClustered?.hiddenNodeIds : undefined;
    if (!active) return { nodes: [], edges: [], labels: [] };
    const ids = shownIn(mode);
    if ((ids?.size ?? active.nodes.length) <= CULL_LIMIT) {
      const visibleNodes = active.nodes.filter(node => (ids === null || ids.has(node.id)) && !hidden?.has(node.id));
      const edges = ids === null ? active.edges : active.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to));
      return { nodes: visibleNodes, edges, labels: edges };
    }
    const screens = new Set<string>();
    for (const id of [rovingIn(mode), focusId, selected?.kind === 'screen' ? selected.id : null, playing?.screen]) {
      if (id && !hidden?.has(id)) screens.add(id);
    }
    if (mode === 'stage') {
      for (const id of [activeScreenId, currentHop?.resolvedScreenId, ...movedIds.split('\n')]) {
        if (id && !hidden?.has(id)) screens.add(id);
      }
    }
    const culled = cullGraph(active, activeCurves, mode === 'compact' ? compactView : stageView, {
      ids, screens, move: selected?.kind === 'move' ? selected.id : null,
    });
    return hidden && hidden.size > 0
      ? { ...culled, nodes: culled.nodes.filter(n => !hidden.has(n.id)) }
      : culled;
  }
  let compactDrawn = $derived(drawnIn('compact'));
  let stageDrawn = $derived(drawnIn('stage'));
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
  function pickScreen(id: string, mode: Mode) {
    if (suppressClickOnce) {
      suppressClickOnce = false;
      return;
    }
    selected = { kind: 'screen', id };
    focusId = id;
    if (mode === 'stage' && typeof window !== 'undefined' && window.innerWidth > 900) {
      asideOpen = true;
    }
    const first = nodes.get(id)?.own[0];
    const seeked = first ? seekVisit(first.example) : false;
    if (!seeked && mode === 'compact') void open();
  }
  function pickMove(id: string, mode: Mode) {
    selected = { kind: 'move', id };
    if (mode === 'stage') asideOpen = true;
    const first = takingsOf(id)[0];
    const seeked = first ? seekTaking(first.taking) : false;
    if (!seeked && mode === 'compact') void open();
  }
  function roam(event: KeyboardEvent, mode: Mode, id: string) {
    const active = layoutFor(mode);
    if (!active) return;
    const next = nextScreen(active, id, event.key, shownIn(mode));
    if (next === null) return;
    event.preventDefault();
    focusId = next;
    const focus = () => document.getElementById(`sg-${mode}-${next}`)?.focus();
    // A screen outside the viewport is mounted by becoming the focused one.
    if (document.getElementById(`sg-${mode}-${next}`)) focus();
    else void tick().then(focus);
  }
  function handleStageKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      if (stageTab === 'graph') {
        event.preventDefault();
        navOpen = true;
        void tick().then(() => navInputEl?.focus());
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
      navOpen = true;
      void tick().then(() => navInputEl?.focus());
    }
  }
  function showInReplay(action: () => boolean) {
    if (action()) void collapse();
  }

  // --- The stage: a nested modal dialog over the run popup, grown out of the pane ---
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

  /** Opens the full view: the tab's click, "Open full view", or a compact click with nothing to seek. */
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
    sushiOpen = false;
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

{#snippet canvas(mode: Mode)}
  {@const activeLayout = layoutFor(mode)}
  {@const activeNodeById = mode === 'compact' ? nodeById : stageNodeById}
  {#if activeLayout}
    {@const box = boxOf(mode)}
    {@const scale = scaleOf(mode)}
    {@const shown = shownIn(mode)}
    {@const roving = rovingIn(mode)}
    {@const isShown = (id: string) => shown === null || shown.has(id)}
    {@const drawn = mode === 'compact' ? compactDrawn : stageDrawn}
    {@const origin = stageOrigin(box, scale)}
    <div class="sg-canvas" {@attach mode === 'stage' && trackStageScroll}
      class:is-panning={!!panning}
      style:width={mode === 'compact' ? `${Math.ceil(box.width * scale)}px` : '100%'}
      style:height={mode === 'compact' ? `${Math.ceil(box.height * scale)}px` : '100%'}>
      <div class="sg-layer" class:is-map={view !== null}
        style:width="{activeLayout.width}px" style:height="{activeLayout.height}px"
        style:transform={mode === 'compact'
          ? `scale(${scale}) translate(${-box.x}px, ${-box.y}px)`
          : `translate(${origin.x}px, ${origin.y}px) scale(${scale}) translate(${-box.x}px, ${-box.y}px)`}>

        {#if mode === 'stage' && stageClustered}
          {#each stageClustered.frames as frame (frame.id)}
            {#if frame.collapsed}
              <div
                class="sg-sec-card"
                data-testid="sg-section-card"
                data-section-id={frame.id}
                style:left="{frame.x}px"
                style:top="{frame.y}px"
                style:width="{frame.width}px"
                style:height="{frame.height}px"
                style:--sec-color={frame.color}
              >
                <button
                  type="button"
                  class="sg-sec-card__btn"
                  aria-expanded="false"
                  aria-label="Unfold section {frame.area}"
                  onclick={() => expandOrFocusSection(frame.id)}
                >
                  <span class="sg-sec-card__head">
                    <span class="sg-sec-swatch" style:background={frame.color}></span>
                    <strong>▸ {frame.area}</strong>
                  </span>
                  <span class="sg-sec-card__meta">{plural(frame.screenIds.length, 'screen')} · click to inspect</span>
                </button>
              </div>
            {:else}
              <div
                class="sg-sec-frame"
                data-testid="sg-section-frame"
                data-section-id={frame.id}
                style:left="{frame.x}px"
                style:top="{frame.y}px"
                style:width="{frame.width}px"
                style:height="{frame.height}px"
                style:--sec-color={frame.color}
              >
                <button
                  type="button"
                  class="sg-sec-frame__tab"
                  aria-expanded="true"
                  aria-label="Fold section {frame.area}"
                  onclick={() => toggleSectionCollapse(frame.id)}
                >
                  <span class="sg-sec-swatch" style:background={frame.color}></span>
                  <span>▾ {frame.area}</span>
                  <small>{frame.screenIds.length}</small>
                </button>
              </div>
            {/if}
          {/each}
        {/if}

        <svg class="sg-edges" aria-hidden="true" width={activeLayout.width} height={activeLayout.height} viewBox="0 0 {activeLayout.width} {activeLayout.height}">
          <defs>
            <marker id="sg-arrow-{mode}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--muted)" /></marker>
            <marker id="sg-arrow-lit-{mode}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--accent-strong)" /></marker>
          </defs>
          {#if activeLayout.start && entry && isShown(entry.id)}
            {@const entryP = nodePos(entry, mode)}
            <line class="sg-start-line" x1={activeLayout.start.x + 30} y1={activeLayout.start.y} x2={entryP.x} y2={entryP.y + nodeH / 2} marker-end="url(#sg-arrow-{mode})" />
          {/if}
          {#each drawn.edges as edge (edgeId(edge.from, edge.to))}
            {@const id = edgeId(edge.from, edge.to)}
            {@const inRun = view === null || !!lit?.moves.has(id)}
            {@const fromOff = mode === 'stage' ? nodeOffsets[edge.from] : undefined}
            {@const toOff = mode === 'stage' ? nodeOffsets[edge.to] : undefined}
            {@const fn = activeNodeById.get(edge.from)}
            {@const tn = activeNodeById.get(edge.to)}
            {@const d = (fromOff || toOff) && fn && tn
              ? `M ${fn.x + (fromOff?.dx ?? 0) + nodeW} ${fn.y + (fromOff?.dy ?? 0) + nodeH / 2} C ${fn.x + (fromOff?.dx ?? 0) + nodeW + 60} ${fn.y + (fromOff?.dy ?? 0) + nodeH / 2}, ${tn.x + (toOff?.dx ?? 0) - 60} ${tn.y + (toOff?.dy ?? 0) + nodeH / 2}, ${tn.x + (toOff?.dx ?? 0)} ${tn.y + (toOff?.dy ?? 0) + nodeH / 2}`
              : edge.path}
            <path d={d} class="sg-edge" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun}
              class:is-playing={playing?.edge === id} class:is-selected={selected?.kind === 'move' && selected.id === id}
              stroke-dasharray={edge.dotted ? EDGE_DOT : edge.dashed ? EDGE_DASH : undefined}
              marker-end="url(#{view !== null && inRun ? `sg-arrow-lit-${mode}` : `sg-arrow-${mode}`})" />
          {/each}
          {#if mode === 'stage' && stageClustered}
            {#each stageClustered.bundles as bundle (bundle.id)}
              <path d={bundle.path} class="sg-edge sg-edge--bundle" stroke-dasharray={EDGE_DASH} marker-end="url(#sg-arrow-{mode})" />
              <rect x={bundle.fromPort.x - 3} y={bundle.fromPort.y - 3} width="6" height="6" class="sg-port" />
              <rect x={bundle.toPort.x - 3} y={bundle.toPort.y - 3} width="6" height="6" class="sg-port" />
            {/each}
          {/if}
        </svg>

        {#if activeLayout.start && entry && isShown(entry.id)}<span class="sg-start" aria-hidden="true" style:left="{activeLayout.start.x}px" style:top="{activeLayout.start.y}px">Start</span>{/if}
        {#if activeLayout.unreached.length > 0}
          {@const first = activeLayout.nodes.find(node => node.id === activeLayout?.unreached[0])}
          {#if first && isShown(first.id)}<span class="sg-column-head" aria-hidden="true" style:left="{first.x}px" style:top="{Math.max(4, first.y - 26)}px">Not reached from the start</span>{/if}
        {/if}

        {#each drawn.nodes as node (node.id)}
          {@const info = nodes.get(node.id)}
          {#if info}
            {@const pos = nodePos(node, mode)}
            {@const inRun = info.own.length > 0}
            {@const prof = profiles.get(node.id)}
            {@const prim = screenPrimitives.get(node.id)}
            {@const role = prof ? ROLE_META[prof.role] : ROLE_META.hub}
            {@const isHopTarget = mode === 'stage' && currentHop?.resolvedScreenId === node.id}
            {@const vIdx = variantOf(node.id)}
            <div class="sg-node" class:sg-node--stage={mode === 'stage'} class:is-desktop={deviceSurface === 'desktop'} class:is-mobile={deviceSurface === 'mobile'} class:is-thin={isThin(info.basis)}
              class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun}
              class:is-playing={playing?.screen === node.id || isHopTarget}
              data-surface={deviceSurface}
              style:left="{pos.x}px" style:top="{pos.y}px" style:width="{nodeW}px" style:height="{nodeH}px"
              style:--role-accent={role.accent}
              style:--area-color={prof ? (AREA_COLORS[prof.area] ?? '#6d71ed') : '#6d71ed'}>

              {#if mode === 'stage' && isHopTarget && currentHop}
                <div class="sg-persona-bubble" style:--p-color={persona.color} role="status">
                  <span class="sg-persona-bubble__head">
                    <span class="sg-p-orb" style:background={persona.color}></span>
                    <strong>{persona.shortName}</strong>
                    <span class="sg-hop-status is-{currentHop.status}">{currentHop.stepLabel}</span>
                  </span>
                  <p>{currentHop.thought}</p>
                </div>
              {/if}

              <button id="sg-{mode}-{node.id}" type="button" class="sg-node__button"
                class:is-selected={selected?.kind === 'screen' && selected.id === node.id}
                tabindex={roving === node.id ? 0 : -1} aria-label={info.label}
                aria-current={playing?.screen === node.id ? 'step' : undefined}
                onpointerdown={event => beginNodeDrag(event, node.id, mode)}
                onclick={() => pickScreen(node.id, mode)} onkeydown={event => roam(event, mode, node.id)} onfocus={() => { focusId = node.id; }}>
                {#if prim}
                  <span class="sg-node-top">
                    <span class="sg-node-top__left">
                      <OutcomeIcon outcome={prim.outcome} />
                      <span class="sg-node-step">
                        {#if prim.stepNumbers.length === 1}
                          Step {prim.stepNumbers[0]}
                        {:else if prim.stepNumbers.length > 1}
                          Steps {prim.stepNumbers[0]}–{prim.stepNumbers[prim.stepNumbers.length - 1]}
                        {:else if info.app}
                          Map · {info.app.runs}r
                        {:else}
                          Screen
                        {/if}
                      </span>
                    </span>
                    <span class="sg-node-top__marks">
                      <StepKindBadge type={prim.primaryKind} reveal={mode === 'compact' ? 'icon' : 'full'} />
                      {#if mode === 'stage'}
                        {#each prim.stepKinds.slice(1, 3) as extraKind (extraKind)}
                          <StepKindBadge type={extraKind} reveal="icon" />
                        {/each}
                      {/if}
                    </span>
                  </span>
                {/if}
                <span class="sg-thumb" class:is-desktop={deviceSurface === 'desktop'} class:is-mobile={deviceSurface === 'mobile'}>
                  {#if mode === 'stage'}
                    <span class="sg-thumb-chrome" aria-hidden="true">{deviceSurface === 'mobile' ? '9:41 · Mobile' : '●●● Desktop 1280×720'}</span>
                  {/if}
                  {@render thumb(info, '')}
                  {#if mode === 'stage' && prim?.firstOffsetMs !== null && prim?.firstOffsetMs !== undefined}
                    <span class="sg-node-seek" aria-hidden="true">▶ {formatDuration(prim.firstOffsetMs)}</span>
                  {/if}
                </span>
                <span class="sg-caption" style:font-size={mode === 'compact' ? `${Math.min(36, Math.max(12, 12 / scale))}px` : undefined}>
                  {#if mode === 'compact'}
                    {info.caption}
                  {:else}
                    <span class="sg-caption__name">{info.name}</span>
                    {#if prim?.substepTags.length}
                      <span class="substep-tag">{prim.substepTags[0]}</span>
                    {/if}
                  {/if}
                </span>
              </button>

              {#if mode === 'stage' && prof}
                <div class="sg-node-foot">
                  {#if lenses.variants}
                    <div class="sg-mini-variants">
                      <button type="button" class="sg-lg-btn sg-mini-step" aria-label="Previous state for {info.name}"
                        onclick={(e) => { e.stopPropagation(); cycleVariant(node.id, prof.variants.length, -1); }}>‹</button>
                      <span>{vIdx + 1}/{prof.variants.length}</span>
                      <button type="button" class="sg-lg-btn sg-mini-step" aria-label="Next state for {info.name}"
                        onclick={(e) => { e.stopPropagation(); cycleVariant(node.id, prof.variants.length, 1); }}>›</button>
                    </div>
                  {/if}
                  <span class="sg-ctrl-count">{prof.controls.length} ctrl</span>
                  {#if lenses.ar}<span class="sg-node-ar">AR {prof.arScore}</span>{/if}
                  {#if lenses.drift}<span class="sg-drift-chip">Δ{prof.drift.visualDeltaPct.toFixed(1)}%</span>{/if}
                  {#if lenses.rbac}<span class="sg-rbac-chip">RBAC</span>{/if}
                  {#if lenses.code}<span class="sg-code-chip">Code</span>{/if}
                  <button type="button" class="sg-lg-btn sg-polish-jump" title="Open Knowledge Node Studio"
                    onclick={(e) => { e.stopPropagation(); selected = { kind: 'screen', id: node.id }; stageTab = 'studio'; }}>✦</button>
                </div>
              {/if}

              {#if view !== null && inRun}<span class="sg-badge" aria-hidden="true">This run · {info.positions.length}</span>{/if}
              {#if info.setup}<span class="sg-tag sg-tag--node" aria-hidden="true">Setup</span>{/if}
              {#if info.stays > 0 && mode === 'stage'}<span class="sg-stays" aria-hidden="true">{plural(info.stays, 'check')} here</span>{/if}
              {#if mode === 'stage' && selected?.kind === 'screen' && selected.id === node.id}
                <i class="sg-sel-handle sg-sel-handle--tl" aria-hidden="true"></i>
                <i class="sg-sel-handle sg-sel-handle--tr" aria-hidden="true"></i>
                <i class="sg-sel-handle sg-sel-handle--bl" aria-hidden="true"></i>
                <i class="sg-sel-handle sg-sel-handle--br" aria-hidden="true"></i>
              {/if}
            </div>
          {/if}
        {/each}

        {#if mode === 'stage' && stageClustered}
          {#each stageClustered.bundles as bundle (bundle.id)}
            <span class="sg-bundle-chip" style:left="{bundle.mid.x}px" style:top="{bundle.mid.y}px">{bundle.count} {bundle.count === 1 ? 'move' : 'moves'}</span>
          {/each}
        {/if}

        {#each drawn.labels as edge (edgeId(edge.from, edge.to))}
          {#if edge.label.text}
            {@const id = edgeId(edge.from, edge.to)}
            {@const inRun = view === null || !!lit?.moves.has(id)}
            {@const rawMove = runMoves.get(id)?.[0]?.move ?? mapMoves.get(id)?.[0]?.move ?? 'act'}
            <button type="button" tabindex="-1" class="sg-edge-label" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun} class:is-selected={selected?.kind === 'move' && selected.id === id}
              style:left="{edge.label.x}px" style:top="{edge.label.y}px" onclick={() => pickMove(id, mode)}>
              <StepKindBadge type={moveKindToStepKind(rawMove)} reveal="icon" />
              <span>{edge.label.text}</span>
            </button>
          {/if}
        {/each}
        {#if ending && isShown(ending.id)}<span class="sg-end" class:is-failed={ending.failed} aria-hidden="true" style:left="{ending.x}px" style:top="{ending.y}px">{ending.text}</span>{/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet journeyList(id: string)}
  <ol class="visually-hidden" aria-label={view ? 'The journey in this run' : 'The journey'} id={id}>
    {#each journey as line, index (index)}<li>{line}</li>{/each}
  </ol>
{/snippet}

{#snippet chips(anchors: readonly string[])}
  {#if anchors.length > 0}
    <h4>Identified by</h4>
    <ul class="sg-chips">{#each anchors.slice(0, ANCHOR_CHIPS) as anchor (anchor)}<li>{anchor}</li>{/each}{#if anchors.length > ANCHOR_CHIPS}<li>+{anchors.length - ANCHOR_CHIPS}</li>{/if}</ul>
  {/if}
{/snippet}

{#snippet seen(app: RunAppScreen)}
  <p class="sg-muted">Seen in {plural(app.runs, 'run')}{#if app.firstSeen}; first in <a href="#/runs/{app.firstSeen.runId}">{app.firstSeen.runId}</a>{/if}{#if app.lastSeen}, last in <a href="#/runs/{app.lastSeen.runId}">{app.lastSeen.runId}</a>{/if}.</p>
{/snippet}

{#snippet asideScreen(info: NodeInfo)}
  {@const prof = profiles.get(info.id)}
  {@const prim = screenPrimitives.get(info.id)}
  <div class="sg-aside-head-row">
    <h3>{info.name}{#if info.setup} <span class="sg-tag">Setup</span>{/if}</h3>
    <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Close inspector" onclick={() => { asideOpen = false; }}>×</button>
  </div>
  {#if prim}
    <div class="sg-aside-prims" aria-label="Run Page primitives">
      <span class="sg-aside-outcome"><OutcomeIcon outcome={prim.outcome} /><span>{prim.outcome}</span></span>
      {#each prim.stepKinds as k (k)}
        <StepKindBadge type={k} reveal="full" />
      {/each}
      {#each prim.substepTags as tag (tag)}
        <span class="substep-tag">{tag}</span>
      {/each}
      <span class="sg-surface-pill">{deviceSurface === 'mobile' ? 'Mobile 390×844' : 'Desktop 1280×720'}</span>
    </div>
    {#if prim.judgedFrom}
      <p class="sg-aside-judged">{prim.judgedFrom}</p>
    {/if}
  {/if}
  <p class="sg-muted">{basisWords(info.basis) ?? "Grouped by the app's element ids"} · <code>{info.basis}</code></p>
  {#if info.weak}<p class="sg-muted">Matched by layout, not exact</p>{/if}
  <figure class="sg-shot" class:is-mobile={deviceSurface === 'mobile'}>{@render thumb(info, `Example screenshot of ${info.name}`)}</figure>

  {#if prof}
    <div class="sg-aside-cta-row">
      <button type="button" class="sg-lg-btn sg-aside-studio-btn" onclick={() => { stageTab = 'studio'; }}>
        ✦ Open Node Studio ({prof.controls.length} ctrl · 1/{prof.variants.length})
      </button>
    </div>
  {/if}

  {#if graphSource === 'crawl' && activeV0Screen && activeV0Screen.id === info.id}
    <div class="sg-v0-card" data-testid="sg-v0-node-detail">
      <div class="sg-aside-head-row">
        <span class="sg-eyebrow">screen-graph.v0 Node</span>
        <code>{activeV0Screen.route}</code>
      </div>
      <p class="sg-muted">Fingerprint <code>{activeV0Screen.fingerprint.value.slice(0, 14)}…</code> · {activeV0Screen.interactive_elements.length} controls</p>
      {#if activeV0Screen.model_note}
        <div class="sg-v0-note">
          <strong>{activeV0Screen.model_note.screen_class}</strong> ({Math.round(activeV0Screen.model_note.confidence * 100)}%) — {activeV0Screen.model_note.next_action}
        </div>
      {/if}
      {#if 'elements' in activeV0Screen}
        <p class="sg-muted">
          Collections: {activeV0Screen.elements.items.length} elements · {activeV0Screen.states.items.length} states · {activeV0Screen.journeys.items.length} journeys · {activeV0Screen.personas.items.length} personas
        </p>
      {/if}
    </div>
  {/if}

  {#if info.own.length > 0}
    <h4>Reached at</h4>
    <ul class="sg-list">
      {#each info.own.flatMap(screen => screen.visits) as visit (visit.index)}
        <li><button type="button" onclick={() => seekVisit(visit)}>Step {visit.position} · {visit.title}</button></li>
      {/each}
    </ul>
    <button type="button" class="sg-action sg-lg-btn" onclick={() => showInReplay(() => seekVisit(info.own[0]!.example))}>Show in replay</button>
  {:else}
    <p class="sg-muted">This run didn't reach this screen.</p>
  {/if}
  {#if info.app}{@render seen(info.app)}{/if}
  {@const touching = layout?.edges.filter(edge => edge.from === info.id || edge.to === info.id) ?? []}
  {#if touching.length > 0}
    <h4>Moves</h4>
    <ul class="sg-list">
      {#each touching as edge (edgeId(edge.from, edge.to))}
        {@const other = nodes.get(edge.from === info.id ? edge.to : edge.from)}
        <li><button type="button" onclick={() => { selected = { kind: 'move', id: edgeId(edge.from, edge.to) }; }}>{edge.from === info.id ? `To ${other?.name ?? edge.to}` : `From ${other?.name ?? edge.from}`}: {edge.label.text}</button></li>
      {/each}
    </ul>
  {/if}
  {@render chips(info.anchors)}
{/snippet}

{#snippet asideMove(id: string)}
  {@const [fromId = '', toId = ''] = id.split('->')}
  {@const from = nodes.get(fromId)}
  {@const to = nodes.get(toId)}
  {@const edge = layout?.edges.find(item => edgeId(item.from, item.to) === id)}
  {@const takings = takingsOf(id)}
  <div class="sg-aside-head-row">
    <h3>{from?.name ?? fromId} → {to?.name ?? toId}</h3>
    <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Close inspector" onclick={() => { asideOpen = false; }}>×</button>
  </div>
  {#if edge}<p class="sg-muted">{edge.label.text}</p>{/if}
  <div class="sg-pair">
    <figure class="sg-shot">{@render thumb(from, `From ${from?.name ?? fromId}`)}<figcaption><button type="button" onclick={() => { selected = { kind: 'screen', id: fromId }; }}>{from?.name ?? fromId}</button></figcaption></figure>
    <figure class="sg-shot">{@render thumb(to, `To ${to?.name ?? toId}`)}<figcaption><button type="button" onclick={() => { selected = { kind: 'screen', id: toId }; }}>{to?.name ?? toId}</button></figcaption></figure>
  </div>
  {#if takings.length > 0}
    <h4>Taken in this run</h4>
    <ul class="sg-list">
      {#each takings as { move, taking } (taking.index)}
        {@const title = renderGraph?.screens.find(screen => screen.id === move.to)?.visits.find(visit => visit.index === taking.index)?.title ?? move.label}
        <li class="sg-taking"><span>Step {taking.position} · {title}{#if taking.untracked > 0} ({plural(taking.untracked, 'step')} not mapped){/if}</span><button type="button" class="sg-action sg-lg-btn" onclick={() => showInReplay(() => seekTaking(taking))}>Show in replay</button></li>
      {/each}
    </ul>
  {:else}
    <p class="sg-muted">This run didn't take this move.</p>
  {/if}
  {@const onMap = mapMoves.get(id) ?? []}
  {#if onMap.length > 0}
    <h4>On the app map</h4>
    <ul class="sg-list">{#each onMap as move, index (index)}<li>{move.label || move.move} · seen in {plural(move.runs, 'run')}</li>{/each}</ul>
  {/if}
{/snippet}

{#snippet stageStudioBody()}
  <div class="sg-stage__body" bind:this={stageBody}>
    <!-- Top Aligned Square Studio Header Bar -->
    <header class="sg-topbar">
      <div class="sg-topbar__left">
        {#if stageTab === 'graph'}
          <button
            type="button"
            class="sg-lg-btn sg-lg-btn--xs sg-mobile-nav-btn"
            aria-label={navOpen ? 'Hide section navigator' : 'Show section navigator'}
            aria-pressed={navOpen}
            onclick={() => { navOpen = !navOpen; }}
          >☰</button>
        {/if}
        <div class="sg-brand-pill">
          <span class="sg-halo-dot" aria-hidden="true"></span>
          <span class="sg-topbar__title">{standaloneTitle ?? stageTitle}</span>
        </div>
        <div class="sg-surface-toggle" data-testid="sg-surface-toggle" role="group" aria-label="Target device surface">
          <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={deviceSurface === 'desktop'}
            aria-pressed={deviceSurface === 'desktop'} onclick={() => selectSurface('desktop')}>Desktop</button>
          <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={deviceSurface === 'mobile'}
            aria-pressed={deviceSurface === 'mobile'} onclick={() => selectSurface('mobile')}>Mobile</button>
        </div>
        <label class="sg-persona-select">
          <span class="visually-hidden">Persona lens</span>
          <select bind:value={activePersona} onchange={() => { timelineStep = 0; }}>
            {#each livePersonas as p (p.id)}
              <option value={p.id}>{p.shortName} · {p.roleTag}</option>
            {/each}
          </select>
        </label>
      </div>

      <nav class="sg-stage-tabs" aria-label="Screengraph views">
        <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'graph'} onclick={() => { stageTab = 'graph'; }}>Graph</button>
        <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'studio'} onclick={() => { stageTab = 'studio'; }}>Node Studio ✦</button>
        <button type="button" class="sg-lg-btn sg-tab-btn" class:is-active={stageTab === 'intel'} onclick={() => { stageTab = 'intel'; }}>Journeys &amp; Intel</button>
      </nav>

      <div class="sg-topbar__right">
        <div class="sg-sushi-wrap">
          <button type="button" class="sg-lg-btn sg-sushi-trigger" aria-expanded={sushiOpen} aria-haspopup="true"
            onclick={() => { sushiOpen = !sushiOpen; }}>
            ☰ Lenses
          </button>
          {#if sushiOpen}
            <div class="sg-sushi-menu" role="menu" aria-label="Screengraph lenses and cutlines">
              <span class="sg-sushi-title">Knowledge Lenses</span>
              <div class="sg-sushi-checks">
                <label><input type="checkbox" checked={lenses.areas} onchange={() => toggleLens('areas')} /> Product Areas</label>
                <label><input type="checkbox" checked={lenses.variants} onchange={() => toggleLens('variants')} /> 1/N Variants</label>
                <label><input type="checkbox" checked={lenses.ar} onchange={() => toggleLens('ar')} /> Agent Readiness</label>
                <label><input type="checkbox" checked={lenses.drift} onchange={() => toggleLens('drift')} /> Build Drift</label>
                <label><input type="checkbox" checked={lenses.rbac} onchange={() => toggleLens('rbac')} /> RBAC Guards</label>
                <label><input type="checkbox" checked={lenses.code} onchange={() => toggleLens('code')} /> Code Lineage</label>
              </div>
              <span class="sg-sushi-title">Journey Cutline</span>
              <div class="sg-sushi-tiers">
                {#each CUTLINE_TIERS as tier (tier)}
                  <button type="button" class="sg-lg-btn sg-tier-chip" class:is-active={cutline === tier}
                    onclick={() => { cutline = tier; }}>{tier}</button>
                {/each}
              </div>
              <div class="sg-sushi-actions">
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => { resetView(); sushiOpen = false; }}>Reset Canvas</button>
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => { asideOpen = !asideOpen; sushiOpen = false; }}>
                  {asideOpen ? 'Hide Inspector' : 'Show Inspector'}
                </button>
              </div>
            </div>
          {/if}
        </div>

        {#if standalone}
          {#if standaloneActionLabel && onStandaloneAction}
            <button type="button" class="sg-lg-btn sg-lg-btn--primary" onclick={onStandaloneAction}>{standaloneActionLabel}</button>
          {/if}
        {:else}
          <button type="button" class="sg-lg-btn sg-collapse" onclick={() => { void collapse(); }}>Collapse</button>
        {/if}
      </div>
    </header>

    <!-- Main Stage Viewport -->
    <div class="sg-stage__workspace">
      {#if stageTab === 'graph'}
        <div class="sg-stage__main" class:has-nav={navOpen} class:has-aside={asideOpen}>
          {#if navOpen}
            <nav class="sg-nav-rail" data-testid="sg-nav-rail" aria-label="Screen areas and routes">
              <label class="sg-nav-search">
                <span class="sg-nav-kbd" aria-hidden="true">⌘F</span>
                <input
                  bind:this={navInputEl}
                  type="search"
                  aria-label="Filter screens or areas"
                  placeholder="Filter screens…"
                  bind:value={navQuery}
                />
              </label>
              <div class="sg-nav-list">
                {#each navSectionTree as sec (sec.id)}
                  {@const isSecClosed = navCollapsedSections.has(sec.id)}
                  <div class="sg-nav-group">
                    <div class="sg-nav-group__head">
                      <button
                        type="button"
                        class="sg-nav-chev"
                        aria-label="{isSecClosed ? 'Unfold' : 'Fold'} {sec.area} list"
                        aria-expanded={!isSecClosed}
                        onclick={() => toggleNavSection(sec.id)}
                      >{isSecClosed ? '▸' : '▾'}</button>
                      <button type="button" class="sg-nav-area" onclick={() => focusSectionFrame(sec.id)}>
                        <span class="sg-sec-swatch" style:background={sec.color}></span>
                        <span class="sg-nav-area__name">{sec.area}</span>
                        <small>{sec.items.length}</small>
                      </button>
                    </div>
                    {#if !isSecClosed}
                      <ul class="sg-nav-items">
                        {#each sec.items.slice(0, 80) as item (item.id)}
                          {@const itemPrim = screenPrimitives.get(item.id)}
                          <li>
                            <button
                              type="button"
                              class="sg-nav-item"
                              class:is-selected={selected?.kind === 'screen' && selected.id === item.id}
                              data-outcome={itemPrim?.outcome ?? 'UNEXECUTED'}
                              onclick={() => selectFromNavigator(item.id)}
                            >
                              <i class="sg-nav-dot" aria-hidden="true"></i>
                              <span>{item.name}</span>
                            </button>
                          </li>
                        {/each}
                        {#if sec.items.length > 80}
                          <li class="sg-nav-more">+{sec.items.length - 80} more</li>
                        {/if}
                      </ul>
                    {/if}
                  </div>
                {/each}
                {#if navSectionTree.length === 0}
                  <p class="sg-nav-empty">No screens match.</p>
                {/if}
              </div>
            </nav>
          {/if}

          <div class="sg-stage__canvas-wrap">
            <!-- Compact Legend, LOD & Coverage Strip inside Canvas Top -->
            <div class="sg-canvas-meta">
              <button
                type="button"
                class="sg-lg-btn sg-lg-btn--xs"
                data-testid="sg-nav-toggle"
                aria-pressed={navOpen}
                onclick={() => { navOpen = !navOpen; }}
              >{navOpen ? '▾ Areas' : '▸ Areas'}</button>
              <span class="sg-muted">
                {#if graphSource === 'crawl' && crawlGraph}
                  {crawlGraph.coverage.screens} screens · {crawlGraph.coverage.edges} edges · depth {crawlGraph.coverage.depth_reached} · {crawlEventsSeen} events
                {:else if renderGraph}
                  {coverageWords(renderGraph)}{#if renderGraph.end?.failed && !renderGraph.screens.every(screen => screen.setupOnly)} · Failed step flagged{/if}
                {/if}
              </span>
              <div class="sg-lod-toggle" data-testid="sg-lod-toggle" role="group" aria-label="Semantic zoom level">
                <button
                  type="button"
                  class="sg-lg-btn sg-lg-btn--xs"
                  class:is-active={effectiveLod === 'sections'}
                  aria-pressed={effectiveLod === 'sections'}
                  onclick={() => setLodMode('sections')}
                >Sections</button>
                <button
                  type="button"
                  class="sg-lg-btn sg-lg-btn--xs"
                  class:is-active={effectiveLod === 'artboards'}
                  aria-pressed={effectiveLod === 'artboards'}
                  onclick={() => setLodMode('artboards')}
                >Artboards</button>
              </div>
              {#if backendBridge}
                <div class="sg-source-toggle" data-testid="sg-source-toggle" role="group" aria-label="Graph data source">
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={graphSource === 'run'}
                    onclick={() => { graphSource = 'run'; resetView(); }}>Run Map</button>
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={graphSource === 'crawl'}
                    onclick={() => {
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
              {#if crawlError}
                <span class="sg-fail-mark" role="alert">{crawlError}</span>
              {/if}
              <ul class="sg-legend" aria-label="Legend">
                <li><svg aria-hidden="true" width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" /></svg>first visit</li>
                <li><svg aria-hidden="true" width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke-dasharray={EDGE_DASH} /></svg>revisit</li>
                {#if view}<li><span class="sg-legend__lit" aria-hidden="true"></span>this run</li>{/if}
              </ul>
              {#if !asideOpen}
                <button type="button" class="sg-lg-btn sg-lg-btn--xs" onclick={() => { asideOpen = true; }}>Inspector</button>
              {/if}
            </div>

            <!-- Pan / Zoom / Drag Surface -->
            <div bind:this={stageCanvasEl} class="sg-stage__canvas" role="application" aria-label="Interactive Screengraph canvas" bind:clientWidth={stageWidth} bind:clientHeight={stageHeight}
              onpointerdown={beginPan} onpointermove={moveCanvasPointer} onpointerup={endCanvasPointer} onpointercancel={endCanvasPointer}>
              {@render canvas('stage')}
            </div>

            <!-- Interactive Bottom-Left Live Minimap -->
            {#if stageLayout && stageLayout.nodes.length > 0}
              {@const mBox = boxOf('stage')}
              {@const mScale = Math.min(MINI_W / Math.max(1, mBox.width || stageLayout.width), MINI_H / Math.max(1, mBox.height || stageLayout.height))}
              {@const sScale = scaleOf('stage') || 1}
              {@const sOrigin = stageOrigin(mBox, sScale)}
              {@const vx = Math.max(0, (-sOrigin.x / sScale) * mScale)}
              {@const vy = Math.max(0, (-sOrigin.y / sScale) * mScale)}
              {@const vw = Math.max(8, Math.min(MINI_W, ((stageWidth || 800) / sScale) * mScale))}
              {@const vh = Math.max(8, Math.min(MINI_H, ((stageHeight || 520) / sScale) * mScale))}
              <svg
                class="sg-minimap"
                data-testid="sg-minimap"
                width={MINI_W}
                height={MINI_H}
                viewBox="0 0 {MINI_W} {MINI_H}"
                role="img"
                aria-label="Screengraph minimap"
                onpointerdown={(e) => { minimapDragging = true; (e.currentTarget as SVGSVGElement).setPointerCapture?.(e.pointerId); panFromMinimap(e); }}
                onpointermove={(e) => { if (minimapDragging) panFromMinimap(e); }}
                onpointerup={() => { minimapDragging = false; }}
                onpointercancel={() => { minimapDragging = false; }}
              >
                {#if stageClustered}
                  {#each stageClustered.frames as frame (frame.id)}
                    <rect
                      x={(frame.x - mBox.x) * mScale}
                      y={(frame.y - mBox.y) * mScale}
                      width={Math.max(3, frame.width * mScale)}
                      height={Math.max(3, frame.height * mScale)}
                      class="sg-mini-frame"
                    />
                  {/each}
                {/if}
                <rect x={vx} y={vy} width={vw} height={vh} class="sg-mini-view" />
              </svg>
            {/if}

            <!-- Floating Dockable CopilotKit Compact Bar -->
            <div class="sg-copilot" class:is-minimized={copilotMinimized} role="region" aria-label="Screengraph Copilot">
              {#if copilotMinimized}
                <button type="button" class="sg-lg-btn sg-copilot__restore" onclick={() => { copilotMinimized = false; }}>
                  ✦ Copilot
                </button>
              {:else}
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

                <div class="sg-copilot__chips">
                  {#each COPILOT_SUGGESTIONS as s (s)}
                    <button type="button" class="sg-lg-btn sg-chip-btn" onclick={() => { void askCopilot(s); }}>{s}</button>
                  {/each}
                </div>
                <form class="sg-copilot__form" onsubmit={(e) => { e.preventDefault(); void askCopilot(); }}>
                  <input type="text" class="sg-copilot__input" bind:value={copilotInput}
                    placeholder="Ask Copilot about failures, personas, or UI polish…" aria-label="Ask Screengraph Copilot" />
                  <button type="submit" class="sg-lg-btn sg-copilot__send" disabled={copilotBusy}>{copilotBusy ? '…' : 'Ask'}</button>
                  <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Minimize Copilot bar" onclick={() => { copilotMinimized = true; }}>−</button>
                </form>
              {/if}
            </div>
          </div>

          {#if asideOpen}
            <aside class="sg-aside" aria-live="polite" aria-label="Details">
              {#if selected?.kind === 'screen' && nodes.get(selected.id)}
                {@render asideScreen(nodes.get(selected.id)!)}
              {:else if selected?.kind === 'move'}
                {@render asideMove(selected.id)}
              {:else}
                <p class="sg-muted">Pick a screen or move to inspect its receipt, controls, and Studio polish.</p>
              {/if}
              <p class="sg-footnote">{FOOTNOTE}</p>
            </aside>
          {/if}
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

    <!-- Compact Bottom Timeline & Zoom Bar -->
    <footer class="sg-timeline" aria-label="Persona and Build Timeline">
      <div class="sg-timeline__play">
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Previous step" onclick={() => stepTimeline(-1)}>⏮</button>
        <button type="button" class="sg-lg-btn sg-lg-btn--xs sg-watch-btn" onclick={toggleTimelinePlay}>
          {timelinePlaying ? '⏸ Pause' : '▶ Watch'}
        </button>
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Next step" onclick={() => stepTimeline(1)}>⏭</button>
      </div>

      <div class="sg-timeline__modes" role="group" aria-label="Timeline mode">
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={timelineMode === 'persona'}
          onclick={() => { timelineMode = 'persona'; stopTimelinePlay(); }}>Persona</button>
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={timelineMode === 'builds'}
          onclick={() => { timelineMode = 'builds'; stopTimelinePlay(); }}>Builds</button>
      </div>

      <div class="sg-timeline__scrub">
        {#if timelineMode === 'persona'}
          <input type="range" min="0" max={Math.max(0, resolvedHops.length - 1)} bind:value={timelineStep}
            oninput={() => { const h = resolvedHops[timelineStep]; if (h) selected = { kind: 'screen', id: h.resolvedScreenId }; }}
            aria-label="Scrub persona journey steps" />
          <span class="sg-timeline__caption">
            {#if currentHop}
              <strong>{safeTimelineStep + 1}/{resolvedHops.length}</strong>
              <span class="sg-hop-name">{currentHop.stepLabel}</span>
              {#if currentHop.status === 'failed'}<span class="sg-fail-mark">▲ Fail</span>{/if}
            {/if}
          </span>
        {:else}
          <input type="range" min="0" max={Math.max(0, BUILD_REVISIONS.length - 1)} bind:value={buildStep}
            aria-label="Scrub build revisions" />
          <span class="sg-timeline__caption">
            <strong>{activeBuild.label}</strong>
            <span>· Δ {activeBuild.driftCount} · AR {activeBuild.arScore}</span>
          </span>
        {/if}
      </div>

      <div class="sg-timeline__zoom">
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Zoom out" onclick={() => stepZoom(-0.15)}>−</button>
        <span class="sg-zoom-readout">{Math.round(scaleOf('stage') * 100)}%</span>
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" aria-label="Zoom in" onclick={() => stepZoom(0.15)}>+</button>
        <button type="button" class="sg-lg-btn sg-lg-btn--xs" class:is-active={fit} aria-pressed={fit} onclick={resetView}>Fit</button>
      </div>
    </footer>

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
        data-lod={effectiveLod}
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
    <!-- Keyboard users must be able to scroll a wide map. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div class="sg-compact" role="region" aria-label="Screengraph" tabindex="0" bind:clientWidth={compactWidth} bind:clientHeight={compactHeight} {@attach trackCompactScroll}>
      {@render canvas('compact')}
    </div>
    {@render journeyList(`sg-journey-${runId}`)}

    <dialog bind:this={stage} class="sg-stage" class:sg-stage--halo={halo} data-surface={deviceSurface} data-lod={effectiveLod} aria-label={stageTitle} oncancel={cancelled} onclose={closed} onkeydown={handleStageKeydown}>
      {#if expanded}
        {@render stageStudioBody()}
      {/if}
    </dialog>
  {/if}
</div>

<style>
  /* Compact pane preserves square QA.army rules verbatim */
  .sg { height: 100%; min-height: 0; display: flex; flex-direction: column; color: var(--text); }
  .sg-note { margin: 8px 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .sg-head { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0 4px; }
  .sg-head p { margin: 0; font: 11px var(--font-mono); color: var(--muted); }
  .sg-open, .sg-action { padding: 6px 10px; background: var(--surface-raised); color: var(--text); font: 600 11px var(--font-mono); cursor: pointer; }
  .sg-open:hover, .sg-action:hover { color: var(--ink); background: var(--paper-soft); }
  .sg-compact { flex: 1 1 auto; min-height: 140px; overflow: auto hidden; border: 1px solid var(--line-soft); background: var(--stage-canvas); }
  .sg-compact:focus-visible, .sg :global(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .sg-stage :global(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 1px; }

  /* Canvas geometry & edges */
  .sg-canvas { position: relative; overflow: hidden; }
  .sg-canvas.is-panning { cursor: grabbing; }
  .sg-layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
  .sg-edges { position: absolute; inset: 0; overflow: visible; }
  .sg-edges path, .sg-start-line, .sg-legend line { fill: none; stroke: var(--muted); stroke-width: 1.5; }
  .sg-edges path.is-lit { stroke: var(--accent-strong); stroke-width: 2.5; }
  .sg-edges path.is-dim, .sg-edge-label.is-dim, .sg-node.is-dim { opacity: .4; }
  .sg-edges path.is-playing { stroke: var(--accent-strong); stroke-width: 3.5; opacity: 1; }
  .sg-edges path.is-selected { stroke: var(--ink); stroke-width: 3; opacity: 1; }
  .sg-start { position: absolute; transform: translate(-50%, -50%); padding: 4px 10px; border: 1px solid var(--line-soft); background: var(--surface-raised); font: 600 10.5px var(--font-mono); text-transform: uppercase; }
  .sg-column-head { position: absolute; white-space: nowrap; color: var(--muted); font: 11px var(--font-mono); }

  /* Compact vs Stage Screen Cards */
  .sg-node { position: absolute; box-sizing: border-box; border: 1px solid var(--line-soft); background: var(--surface-raised); transition: opacity .2s, box-shadow .2s; }
  .sg-node--stage {
    border-radius: 0;
    border: 1px solid color-mix(in srgb, var(--line-soft) 75%, var(--role-accent, #6d71ed) 25%);
    background: rgba(255, 255, 255, 0.9);
    box-shadow: 0 6px 20px rgba(15, 16, 30, 0.06);
    cursor: grab;
  }
  .sg-node--stage.is-mobile {
    border-radius: 0;
  }
  :global(:root[data-theme='dark']) .sg-node--stage { background: rgba(26, 26, 34, 0.92); }
  .sg-node.is-thin { border-style: dashed; border-color: var(--muted); }
  .sg-node.is-lit { box-shadow: 0 0 0 2px var(--accent); }
  .sg-node.is-playing { box-shadow: 0 0 0 2px var(--accent-strong), 0 0 0 6px color-mix(in srgb, var(--accent) 32%, transparent); opacity: 1; }
  .sg .sg-node__button { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 0; background: transparent; color: var(--text); cursor: pointer; text-align: left; }
  .sg-node--stage .sg-node__button { padding-bottom: 24px; border-radius: 0 !important; overflow: hidden; }
  .sg-node--stage.is-mobile .sg-node__button { border-radius: 0 !important; }
  .sg .sg-node__button.is-selected { outline: 2px solid var(--accent-strong); outline-offset: 2px; }

  .sg-node-top {
    display: flex; align-items: center; justify-content: space-between; gap: 4px;
    padding: 3px 6px; border-bottom: 1px solid color-mix(in srgb, var(--line-soft) 70%, transparent);
    background: rgba(247, 245, 241, 0.78); font: 600 9.5px var(--font-mono);
    min-height: 24px; box-sizing: border-box;
  }
  .sg-node-top__left { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
  .sg-node-step { font: 700 9.5px var(--font-mono); color: var(--ink); white-space: nowrap; }
  .sg-node-top__marks { display: inline-flex; align-items: center; gap: 2px; min-width: 0; flex-shrink: 0; }
  .sg-node-top :global(.step-kind-badge) { padding: 2px 4px; font-size: 8.5px; }
  .sg-node-top :global(.step-kind-badge svg) { width: 13px; height: 13px; flex-basis: 13px; }
  .sg-node.is-mobile .sg-node-top { padding: 3px 5px; }
  .sg-node.is-mobile .sg-node-top__marks :global(.step-kind-badge:nth-child(n + 2)) { display: none; }
  .sg-node-ar { color: #145c36; white-space: nowrap; }

  .sg-thumb { position: relative; display: flex; flex-direction: column; width: 100%; flex: 1 1 auto; min-height: 0; background: var(--stage-canvas); overflow: hidden; }
  .sg-thumb-chrome {
    flex: 0 0 auto; height: 14px; padding: 0 6px;
    display: flex; align-items: center; justify-content: space-between;
    font: 600 8px var(--font-mono); color: var(--muted);
    background: rgba(247, 245, 241, 0.88);
    border-bottom: 1px solid color-mix(in srgb, var(--line-soft) 55%, transparent);
  }
  .sg-thumb.is-mobile .sg-thumb-chrome { justify-content: center; background: rgba(242, 240, 236, 0.94); }
  .sg-thumb img { display: block; width: 100%; flex: 1 1 auto; min-height: 0; object-fit: cover; object-position: top center; }
  .sg-shot img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top center; }
  .sg-node-seek {
    position: absolute; right: 5px; bottom: 5px; z-index: 2;
    padding: 1px 5px; border-radius: 0;
    background: rgba(11, 11, 14, 0.78); color: #ffffff;
    font: 600 8.5px var(--font-mono); pointer-events: none;
  }
  .sg-thumb__empty { display: grid; place-items: center; width: 100%; flex: 1 1 auto; min-height: 76px; color: var(--muted); }
  .sg-thumb__empty svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; }
  .sg-caption {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    height: 30px; padding: 0 7px; font: 600 11px/1 var(--font-body); color: var(--ink);
  }
  .sg-caption__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .sg-node-foot {
    position: absolute; left: 0; right: 0; bottom: 0; height: 24px;
    display: flex; align-items: center; justify-content: space-between; gap: 3px;
    padding: 0 5px; border-top: 1px solid color-mix(in srgb, var(--line-soft) 75%, transparent);
    background: rgba(255, 255, 255, 0.92); border-radius: 0;
    font: 600 9px var(--font-mono); color: var(--muted); white-space: nowrap; overflow: hidden;
  }
  .sg-node.is-mobile .sg-node-foot { font-size: 8px; gap: 2px; padding: 0 4px; border-radius: 0; }
  .sg-node.is-mobile .sg-node-foot .sg-node-ar { display: none; }
  .sg-node.is-mobile .sg-badge { top: 44px; }
  .sg-mini-variants { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; }
  .sg-ctrl-count { color: var(--text); white-space: nowrap; }
  .sg-drift-chip { color: #b45309; }
  .sg-rbac-chip { color: #4338ca; }
  .sg-code-chip { color: #0f766e; }

  /* Persona Live Thought Bubble anchored above node during replay */
  .sg-persona-bubble {
    position: absolute; left: 50%; bottom: calc(100% + 10px); transform: translateX(-50%);
    width: 218px; padding: 7px 9px; border-radius: 0;
    background: rgba(255, 255, 255, 0.96); backdrop-filter: blur(12px);
    border: 1px solid color-mix(in srgb, var(--p-color, #6d71ed) 48%, var(--line-soft));
    box-shadow: 0 8px 24px rgba(15, 16, 30, 0.14);
    z-index: 5; pointer-events: none;
  }
  .sg-persona-bubble__head { display: flex; align-items: center; gap: 5px; font-size: 10px; margin-bottom: 3px; }
  .sg-p-orb { width: 7px; height: 7px; border-radius: 0; flex-shrink: 0; }
  .sg-hop-status { margin-left: auto; font: 600 9px var(--font-mono); text-transform: uppercase; color: #145c36; }
  .sg-hop-status.is-friction { color: #b45309; }
  .sg-hop-status.is-failed { color: var(--run-failed); }
  .sg-persona-bubble p { margin: 0; font-size: 10.5px; line-height: 1.3; color: var(--text); }

  .sg-badge, .sg-stays, .sg-tag--node { position: absolute; left: 4px; padding: 2px 5px; font: 600 9.5px var(--font-mono); pointer-events: none; }
  .sg-badge { top: 28px; background: var(--accent); color: var(--ink); border-radius: 0; }
  :global(:root[data-theme='dark']) .sg-badge { color: var(--paper); }
  .sg-tag--node { top: 50px; }
  .sg-stays { bottom: 60px; left: 6px; background: rgba(255, 255, 255, 0.92); color: var(--muted); border: 1px solid var(--line-soft); border-radius: 0; }
  .sg-tag { display: inline-block; padding: 1px 5px; border: 1px solid var(--line-soft); background: var(--paper-soft); color: var(--muted); font: 600 10px var(--font-mono); text-transform: uppercase; vertical-align: middle; }
  .sg .sg-edge-label {
    position: absolute; transform: translate(-50%, -50%);
    display: inline-flex; align-items: center; gap: 4px;
    max-width: 196px; min-height: 0; padding: 2px 6px 2px 3px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    background: var(--surface-raised); color: var(--muted); font: 10.5px var(--font-body); cursor: pointer;
    border-radius: 0; border: 1px solid color-mix(in srgb, var(--line-soft) 70%, transparent);
  }
  .sg .sg-edge-label :global(.step-kind-badge) { padding: 1px 2px; }
  .sg .sg-edge-label :global(.step-kind-badge svg) { width: 12px; height: 12px; flex-basis: 12px; }
  .sg .sg-edge-label span:last-child { overflow: hidden; text-overflow: ellipsis; }
  .sg .sg-edge-label.is-lit { color: var(--ink); }
  .sg .sg-edge-label.is-selected { outline: 2px solid var(--accent-strong); outline-offset: 2px; opacity: 1; }
  .sg-end { position: absolute; transform: translateX(-50%); white-space: nowrap; color: var(--muted); font: 600 11px var(--font-mono); }
  .sg-end.is-failed { color: var(--run-failed); }

  /* Slightly-curved Liquid Glass Expanded Stage with Glowing Halo over the Run Page */
  .sg-stage {
    position: fixed;
    inset: 0;
    margin: auto;
    width: calc(100vw - 40px);
    max-width: 1680px;
    height: calc(100dvh - 40px);
    max-height: none;
    padding: 0;
    overflow: hidden;
    border: 1px solid color-mix(in srgb, var(--accent-strong) 42%, var(--line-soft));
    border-radius: 0;
    background: rgba(247, 245, 241, 0.92);
    backdrop-filter: blur(22px) saturate(150%);
    -webkit-backdrop-filter: blur(22px) saturate(150%);
    color: var(--text);
    box-shadow: none;
    transition: none;
  }
  :global(:root[data-theme='dark']) .sg-stage {
    background: rgba(18, 18, 24, 0.94);
    border-color: rgba(138, 141, 255, 0.36);
  }
  .sg-stage::backdrop {
    background: rgba(247, 245, 241, 0.42);
    backdrop-filter: blur(4px);
  }
  :global(:root[data-theme='dark']) .sg-stage::backdrop {
    background: rgba(10, 10, 15, 0.56);
  }
  .sg-stage--halo {
    box-shadow:
      0 0 0 1px rgba(109, 113, 237, 0.28),
      0 18px 48px rgba(15, 16, 30, 0.14),
      0 0 68px 14px rgba(138, 141, 255, 0.36),
      0 0 160px 44px rgba(138, 141, 255, 0.18);
    transition: box-shadow 360ms ease-out;
  }
  :global(:root[data-theme='dark']) .sg-stage--halo {
    box-shadow:
      0 0 0 1px rgba(138, 141, 255, 0.32),
      0 20px 60px rgba(0, 0, 0, 0.55),
      0 0 72px 14px rgba(138, 141, 255, 0.38),
      0 0 160px 44px rgba(138, 141, 255, 0.2);
  }

  /* Scoped Liquid Glass Button Overrides inside .sg-stage ONLY (does not affect .run-shell outside) */
  :global(.run-shell) .sg-stage button.sg-lg-btn,
  .sg-stage button.sg-lg-btn {
    min-height: 0;
    border: 1px solid var(--line-soft) !important;
    border-radius: 0 !important;
    background: rgba(255, 255, 255, 0.78);
    color: var(--text);
    font: 600 11px/1.2 var(--font-body);
    padding: 5px 10px;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(15, 16, 30, 0.04) !important;
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn {
    background: rgba(34, 34, 44, 0.85);
    border-color: rgba(255, 255, 255, 0.15) !important;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn:hover,
  .sg-stage button.sg-lg-btn:hover {
    border-color: var(--accent-strong) !important;
    background: color-mix(in srgb, var(--accent) 10%, #ffffff);
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn.is-active,
  .sg-stage button.sg-lg-btn.is-active {
    background: color-mix(in srgb, var(--accent) 16%, #ffffff) !important;
    border-color: var(--accent-strong) !important;
    color: var(--ink) !important;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn--primary,
  .sg-stage button.sg-lg-btn--primary {
    background: linear-gradient(180deg, #7f83f8, #6367e8) !important;
    border-color: #5b5fe0 !important;
    color: #ffffff !important;
  }
  :global(.run-shell) .sg-stage button.sg-lg-btn--xs,
  .sg-stage button.sg-lg-btn--xs { padding: 3px 7px; font-size: 10px; border-radius: 0 !important; }
  :global(.run-shell) .sg-stage button.sg-mini-step,
  .sg-stage button.sg-mini-step,
  :global(.run-shell) .sg-stage button.sg-polish-jump,
  .sg-stage button.sg-polish-jump { padding: 1px 4px; font-size: 9.5px; border-radius: 0 !important; line-height: 1.1; flex-shrink: 0; }
  :global(.run-shell) .sg-stage button.sg-polish-jump,
  .sg-stage button.sg-polish-jump { color: var(--accent-strong); }

  .sg-stage__body { position: relative; height: 100%; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }

  /* Compact 44px Topbar */
  .sg-topbar {
    position: relative; z-index: 40;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 12px; border-bottom: 1px solid var(--line-soft);
    background: rgba(255, 255, 255, 0.72); backdrop-filter: blur(14px);
    min-height: 44px; box-sizing: border-box;
  }
  :global(:root[data-theme='dark']) .sg-topbar { background: rgba(24, 24, 30, 0.78); }
  .sg-topbar__left, .sg-topbar__right, .sg-stage-tabs { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .sg-brand-pill { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
  .sg-halo-dot { width: 8px; height: 8px; border-radius: 0; background: var(--accent-strong); box-shadow: 0 0 10px var(--accent-strong); flex-shrink: 0; }
  .sg-topbar__title { font: 700 12px var(--font-body); color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 340px; }
  .sg-persona-select select {
    padding: 4px 8px; border: 1px solid var(--line-soft); border-radius: 0;
    background: rgba(255, 255, 255, 0.85); color: var(--text); font: 600 11px var(--font-body);
  }
  .sg-stage-tabs, .sg-surface-toggle, .sg-source-toggle { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 0; background: rgba(247, 245, 241, 0.85); border: 1px solid var(--line-soft); flex-shrink: 0; }
  .sg-canvas-meta .sg-step-pill { padding: 2px 6px; border: 1px solid var(--line-soft); border-radius: 0; background: rgba(255, 255, 255, 0.85); font: 600 10px var(--font-mono); color: var(--muted); }
  .sg-v0-card { margin: 8px 0; padding: 8px; border-radius: 0; border: 1px solid color-mix(in srgb, var(--accent-strong) 34%, var(--line-soft)); background: rgba(244, 245, 255, 0.72); display: grid; gap: 4px; }
  .sg-v0-note { padding: 4px 6px; border-radius: 0; background: rgba(255, 255, 255, 0.86); font-size: 10.5px; color: var(--ink); border: 1px solid var(--line-soft); }
  :global(.run-shell) .sg-stage button.sg-tab-btn,
  .sg-stage button.sg-tab-btn { min-height: 26px !important; border: 0 !important; box-shadow: none !important; padding: 4px 10px; border-radius: 0 !important; background: transparent; line-height: 1; }

  /* Sushi Menu Popover */
  .sg-sushi-wrap { position: relative; }
  .sg-sushi-menu {
    position: absolute; right: 0; top: calc(100% + 6px); width: 224px; padding: 10px; z-index: 30;
    border-radius: 0; border: 1px solid color-mix(in srgb, var(--accent-strong) 30%, var(--line-soft));
    background: rgba(255, 255, 255, 0.96); backdrop-filter: blur(18px);
    box-shadow: 0 12px 30px rgba(15, 16, 30, 0.14); display: grid; gap: 7px;
  }
  .sg-sushi-title { font: 700 9.5px var(--font-mono); text-transform: uppercase; color: var(--muted); }
  .sg-sushi-checks { display: grid; gap: 5px; font-size: 11px; }
  .sg-sushi-checks label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
  .sg-sushi-tiers { display: flex; flex-wrap: wrap; gap: 4px; }
  :global(.run-shell) .sg-stage button.sg-tier-chip, .sg-stage button.sg-tier-chip { padding: 2px 6px; font-size: 10px; }
  .sg-sushi-actions { display: flex; justify-content: space-between; gap: 6px; padding-top: 6px; border-top: 1px solid var(--line-soft); }

  /* Workspace & Main Graph Split (3-Zone Figma Studio: Navigator Rail + Infinite Canvas + Inspector) */
  .sg-stage__workspace { min-height: 0; height: 100%; overflow: hidden; display: grid; grid-template-rows: minmax(0, 1fr); }
  .sg-stage__main { position: relative; height: 100%; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  .sg-stage__main.has-nav { grid-template-columns: 196px minmax(0, 1fr); }
  .sg-stage__main.has-aside { grid-template-columns: minmax(0, 1fr) 296px; }
  .sg-stage__main.has-nav.has-aside { grid-template-columns: 196px minmax(0, 1fr) 296px; }
  .sg-stage__canvas-wrap { position: relative; height: 100%; min-width: 0; min-height: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .sg-canvas-meta {
    display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px;
    padding: 5px 10px; border-bottom: 1px solid color-mix(in srgb, var(--line-soft) 75%, transparent);
    background: var(--surface-raised, rgba(255, 255, 255, 0.82)); font: 10.5px var(--font-body);
  }
  .sg-stage__canvas {
    width: 100%; height: 100%; min-width: 0; min-height: 180px; overflow: hidden; position: relative; cursor: grab; touch-action: none;
    background-color: var(--stage-canvas, var(--surface, #f7f5f1));
    background-image: radial-gradient(circle, color-mix(in srgb, var(--ink, #18181b) 18%, transparent) 1px, transparent 1.2px);
    background-size: 18px 18px;
  }

  /* Legend */
  .sg-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 0 0 0 auto; padding: 0; list-style: none; color: var(--muted); font: 10.5px var(--font-body); }
  .sg-legend li { display: inline-flex; align-items: center; gap: 5px; }
  .sg-legend__lit { display: inline-block; width: 12px; height: 12px; border-radius: 0; border: 1px solid var(--line-soft); box-shadow: 0 0 0 2px var(--accent); }

  /* Floating CopilotKit Bar — shifted clear of bottom-left 132×84 Minimap */
  .sg-copilot {
    position: absolute;
    left: 156px;
    right: 12px;
    bottom: 10px;
    transform: none;
    width: auto;
    max-width: 540px;
    margin-inline: auto;
    z-index: 15;
    display: grid;
    gap: 4px;
  }
  .sg-copilot__answer {
    padding: 9px 11px; border-radius: 0;
    background: rgba(255, 255, 255, 0.95); backdrop-filter: blur(18px);
    border: 1px solid color-mix(in srgb, var(--accent-strong) 36%, var(--line-soft));
    box-shadow: 0 10px 28px rgba(15, 16, 30, 0.12); display: grid; gap: 6px;
  }
  .sg-copilot__answer-top { display: flex; justify-content: space-between; align-items: center; }
  .sg-copilot__tag { font: 700 10px var(--font-mono); color: var(--accent-strong); text-transform: uppercase; }
  .sg-copilot__answer p { margin: 0; font-size: 11.5px; line-height: 1.4; color: var(--ink); }
  .sg-copilot__cites { display: flex; flex-wrap: wrap; gap: 4px; }
  .sg-copilot__cites span { padding: 2px 6px; border-radius: 0; background: rgba(138, 141, 255, 0.12); font: 600 9.5px var(--font-mono); color: #4338ca; }
  .sg-copilot__act { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .sg-copilot__cost { font: 600 10px var(--font-mono); color: var(--muted); }

  .sg-copilot__chips {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
    justify-content: flex-start;
    gap: 4px;
  }
  .sg-copilot__chips::-webkit-scrollbar { display: none; }
  :global(.run-shell) .sg-stage button.sg-chip-btn,
  .sg-stage button.sg-chip-btn { padding: 3px 8px; font-size: 10px; border-radius: 0 !important; background: rgba(255, 255, 255, 0.86); white-space: nowrap; flex-shrink: 0; }
  .sg-copilot__form {
    display: flex; align-items: center; gap: 6px; padding: 4px 5px 4px 10px;
    border-radius: 0; background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(16px);
    border: 1px solid color-mix(in srgb, var(--accent-strong) 30%, var(--line-soft));
    box-shadow: 0 6px 20px rgba(15, 16, 30, 0.08);
  }
  .sg-copilot__input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--ink); font: 11.5px var(--font-body); outline: none; }
  :global(.run-shell) .sg-stage button.sg-copilot__send, .sg-stage button.sg-copilot__send { padding: 4px 10px; border-radius: 0 !important; }

  /* Right Inspector */
  .sg-aside { min-height: 0; overflow: auto; padding: 12px; border-left: 1px solid var(--line-soft); background: rgba(255, 255, 255, 0.84); font-size: 11.5px; line-height: 1.45; }
  .sg-aside-head-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .sg-aside-prims { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 6px 0; }
  .sg-aside-outcome { display: inline-flex; align-items: center; gap: 4px; font: 700 10px var(--font-mono); color: var(--ink); }
  .sg-surface-pill { padding: 1px 6px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--paper-soft); font: 600 9.5px var(--font-mono); color: var(--muted); }
  .sg-aside-judged { margin: 4px 0; padding: 4px 7px; border-left: 2px solid var(--accent-strong); background: rgba(138, 141, 255, 0.08); font: 500 10px var(--font-mono); color: var(--text); }
  .sg-aside h3 { margin: 0; font: 700 13px var(--font-body); color: var(--ink); }
  .sg-aside h4 { margin: 12px 0 5px; font: 700 10px var(--font-mono); text-transform: uppercase; color: var(--muted); }
  .sg-aside a { color: var(--text); }
  .sg-aside-cta-row { margin: 6px 0 8px; }
  :global(.run-shell) .sg-stage button.sg-aside-studio-btn, .sg-stage button.sg-aside-studio-btn { width: 100%; justify-content: center; background: color-mix(in srgb, var(--accent) 13%, #fff); border-color: color-mix(in srgb, var(--accent-strong) 40%, var(--line-soft)) !important; color: #3639b5; }
  .sg-muted { color: var(--muted); margin: 3px 0; }
  .sg-shot { margin: 8px 0; width: 100%; aspect-ratio: 16 / 9; height: auto; max-height: 180px; background: var(--stage-canvas); border: 1px solid var(--line-soft); border-radius: 0; overflow: hidden; }
  .sg-shot.is-mobile { width: 132px; aspect-ratio: 390 / 844; max-height: 286px; margin: 8px auto; border-radius: 0; border-width: 2px; }
  .sg-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .sg-pair .sg-shot { height: 180px; display: flex; flex-direction: column; }
  .sg-pair .sg-shot img, .sg-pair .sg-shot .sg-thumb__empty { flex: 1; min-height: 0; }
  .sg-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
  .sg-list button, .sg-pair figcaption button { padding: 4px 6px; background: var(--paper-soft); color: var(--text); font: 11px var(--font-body); text-align: left; cursor: pointer; border-radius: 0; }
  .sg-taking { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .sg-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
  .sg-chips li { padding: 2px 6px; background: var(--paper-soft); border: 1px solid var(--line-soft); border-radius: 0; font: 9.5px var(--font-mono); overflow-wrap: anywhere; }
  .sg-footnote { margin-top: 16px; padding-top: 8px; border-top: 1px solid var(--line-soft); color: var(--muted); font-size: 10.5px; }

  /* Bottom Timeline Bar */
  .sg-timeline {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    min-height: 38px; padding: 5px 12px; border-top: 1px solid var(--line-soft);
    background: rgba(255, 255, 255, 0.82); backdrop-filter: blur(16px); box-sizing: border-box;
  }
  .sg-timeline__play, .sg-timeline__modes, .sg-timeline__zoom { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .sg-timeline__scrub { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; }
  .sg-timeline__scrub input { flex: 1; min-width: 60px; accent-color: var(--accent-strong); }
  .sg-timeline__caption { display: inline-flex; align-items: center; gap: 5px; font: 500 10.5px var(--font-mono); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }
  .sg-fail-mark { padding: 1px 5px; border-radius: 0; background: rgba(196, 51, 51, 0.14); color: var(--run-failed); font-weight: 700; }
  .sg-zoom-readout { font: 600 10px var(--font-mono); color: var(--muted); min-width: 34px; text-align: center; }

  /* Standalone Left-Sidebar Studio Mode */
  .sg--standalone { height: min(calc(100dvh - 116px), 900px); min-height: 540px; }
  .sg-stage--standalone {
    position: relative;
    inset: auto;
    margin: 0;
    width: 100%;
    max-width: none;
    height: 100%;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: var(--surface, #f7f5f1);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: none;
  }
  :global(:root[data-theme='dark']) .sg-stage--standalone {
    background: var(--surface, #121218);
    border-color: var(--line-soft, #2b2b36);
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
  .sg-open--primary {
    border: 1px solid #5b5bd6 !important;
    border-radius: 0;
    background: #5b5bd6;
    color: #ffffff;
  }
  .sg-open--primary:hover { background: #4e4ec8; color: #ffffff; }

  /* Figma Section Cluster Frames & Semantic Zoom Summary Cards */
  .sg-sec-frame {
    position: absolute;
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--sec-color, #5b5bd6) 34%, var(--line-soft));
    border-radius: 0;
    background: color-mix(in srgb, var(--sec-color, #5b5bd6) 4%, var(--surface-raised, #ffffff));
    pointer-events: none;
  }
  :global(:root[data-theme='dark']) .sg-sec-frame {
    background: color-mix(in srgb, var(--sec-color, #5b5bd6) 7%, rgba(22, 22, 30, 0.72));
  }
  .sg-sec-frame__tab {
    position: absolute;
    left: -1px;
    top: -1px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    border: 1px solid color-mix(in srgb, var(--sec-color, #5b5bd6) 38%, var(--line-soft)) !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: var(--surface-raised, #ffffff);
    color: var(--ink);
    font: 700 10px/1 var(--font-mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
    pointer-events: auto;
  }
  .sg-sec-frame__tab small { color: var(--muted); font-weight: 500; }
  .sg-sec-swatch { width: 7px; height: 7px; flex: none; border-radius: 0; }
  .sg-sec-card {
    position: absolute;
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--sec-color, #5b5bd6) 45%, var(--line-soft));
    border-radius: 0;
    background: var(--surface-raised, #ffffff);
    overflow: hidden;
  }
  .sg-sec-card__btn {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: flex-start;
    gap: 5px;
    padding: 0 16px;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    overflow: hidden;
  }
  .sg-sec-card__head { display: inline-flex; align-items: center; gap: 7px; width: 100%; overflow: hidden; }
  .sg-sec-card__head strong { font: 700 12px/1.2 var(--font-mono); letter-spacing: 0.05em; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-sec-card__meta { font: 500 11px/1.2 var(--font-body); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%; }

  .sg-edge--bundle { stroke-width: 2.2 !important; stroke: var(--accent-strong) !important; }
  .sg-port { fill: var(--surface-raised, #ffffff); stroke: var(--accent-strong, #5b5bd6); stroke-width: 1.2; }
  .sg-bundle-chip {
    position: absolute;
    transform: translate(-50%, -50%);
    padding: 2px 7px;
    border: 1px solid var(--accent-strong);
    border-radius: 0;
    background: var(--surface-raised);
    color: var(--ink);
    font: 600 10px/1.2 var(--font-mono);
    white-space: nowrap;
    pointer-events: none;
  }
  .sg-sel-handle {
    position: absolute;
    width: 6px;
    height: 6px;
    background: var(--surface-raised, #ffffff);
    border: 1px solid var(--accent-strong, #5b5bd6);
    border-radius: 0;
    pointer-events: none;
    z-index: 4;
  }
  .sg-sel-handle--tl { left: -4px; top: -4px; }
  .sg-sel-handle--tr { right: -4px; top: -4px; }
  .sg-sel-handle--bl { left: -4px; bottom: -4px; }
  .sg-sel-handle--br { right: -4px; bottom: -4px; }

  /* Left Collapsible Figma Navigator Rail */
  .sg-mobile-nav-btn { display: none; }
  .sg-lod-toggle {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: var(--paper-soft, rgba(247, 245, 241, 0.85));
    flex-shrink: 0;
  }
  .sg-nav-rail {
    min-height: 0;
    height: 100%;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    border-right: 1px solid var(--line-soft);
    background: var(--surface-raised, #ffffff);
    overflow: hidden;
  }
  .sg-nav-search {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 8px;
    border-bottom: 1px solid var(--line-soft);
    background: var(--surface, #fafafa);
  }
  .sg-nav-kbd { font: 500 10px var(--font-mono); color: var(--muted); }
  .sg-nav-search input {
    flex: 1;
    min-width: 0;
    border: 0 !important;
    outline: none;
    background: transparent;
    color: var(--ink);
    font: 400 11.5px var(--font-body);
    padding: 0;
  }
  .sg-nav-list { overflow-y: auto; padding: 4px 0; }
  .sg-nav-group { border-bottom: 1px solid var(--line-soft); padding: 3px 0; }
  .sg-nav-group:last-child { border-bottom: 0; }
  .sg-nav-group__head { display: flex; align-items: center; }
  .sg-nav-chev,
  .sg-nav-area,
  .sg-nav-item {
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    --control-border-color: transparent;
    background: transparent;
    color: var(--ink);
    cursor: pointer;
  }
  .sg-nav-chev { width: 22px; height: 24px; padding: 0; color: var(--muted); font-size: 11px; }
  .sg-nav-area {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px 0 0;
    font: 700 10px/1 var(--font-mono);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    text-align: left;
  }
  .sg-nav-area__name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-nav-area small { color: var(--muted); font-weight: 500; }
  .sg-nav-items { list-style: none; margin: 0; padding: 0; }
  .sg-nav-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    padding: 2px 8px 2px 24px;
    font: 400 11.5px/1.25 var(--font-body);
    text-align: left;
  }
  .sg-nav-item span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sg-nav-item.is-selected { background: color-mix(in srgb, var(--accent-strong, #5b5bd6) 14%, transparent); font-weight: 600; }
  .sg-nav-dot { width: 6px; height: 6px; flex: none; background: #079447; }
  .sg-nav-item[data-outcome='FAILED'] .sg-nav-dot,
  .sg-nav-item[data-outcome='ERROR'] .sg-nav-dot { background: #c4372d; }
  .sg-nav-item[data-outcome='UNEXECUTED'] .sg-nav-dot { background: transparent; border: 1px solid var(--muted); }
  .sg-nav-more, .sg-nav-empty { margin: 0; padding: 4px 12px; font-size: 11px; color: var(--muted); }

  /* Interactive Bottom-Left Minimap */
  .sg-minimap {
    position: absolute;
    left: 10px;
    bottom: 10px;
    z-index: 12;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: var(--surface-raised, rgba(255, 255, 255, 0.92));
    cursor: crosshair;
    touch-action: none;
  }
  .sg-mini-frame { fill: color-mix(in srgb, var(--ink) 12%, transparent); stroke: var(--line-soft); }
  .sg-mini-view { fill: color-mix(in srgb, var(--accent-strong, #5b5bd6) 14%, transparent); stroke: var(--accent-strong, #5b5bd6); stroke-width: 1.2; }

  .sg-copilot.is-minimized {
    left: auto;
    right: 12px;
    transform: none;
    width: auto;
    max-width: none;
    margin-inline: 0;
  }

  /* Dark Mode Token Parity */
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn:hover,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn:hover {
    background: rgba(91, 87, 214, 0.24);
    border-color: #7c79f2 !important;
    color: #f5f5f7;
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-lg-btn.is-active,
  :global(:root[data-theme='dark']) .sg-stage button.sg-lg-btn.is-active,
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-tab-btn.is-active,
  :global(:root[data-theme='dark']) .sg-stage button.sg-tab-btn.is-active {
    background: #5b57d6 !important;
    border-color: #7c79f2 !important;
    color: #ffffff !important;
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-chip-btn,
  :global(:root[data-theme='dark']) .sg-stage button.sg-chip-btn {
    background: rgba(28, 28, 38, 0.92);
    color: var(--text);
  }
  :global(:root[data-theme='dark']) :global(.run-shell) .sg-stage button.sg-aside-studio-btn,
  :global(:root[data-theme='dark']) .sg-stage button.sg-aside-studio-btn {
    background: rgba(91, 87, 214, 0.22);
    border-color: #7c79f2 !important;
    color: #c7c5ff;
  }
  :global(:root[data-theme='dark']) .sg-copilot__cites span {
    background: rgba(138, 141, 255, 0.18);
    color: #b8b5ff;
  }
  :global(:root[data-theme='dark']) .sg-node-ar { color: #4ade80; }
  :global(:root[data-theme='dark']) .sg-drift-chip { color: #fbbf24; }
  :global(:root[data-theme='dark']) .sg-rbac-chip { color: #a5b4fc; }
  :global(:root[data-theme='dark']) .sg-code-chip { color: #5eead4; }
  :global(:root[data-theme='dark']) .sg-node-top,
  :global(:root[data-theme='dark']) .sg-thumb-chrome,
  :global(:root[data-theme='dark']) .sg-node-foot,
  :global(:root[data-theme='dark']) .sg-canvas-meta,
  :global(:root[data-theme='dark']) .sg-canvas-meta .sg-step-pill,
  :global(:root[data-theme='dark']) .sg-v0-card,
  :global(:root[data-theme='dark']) .sg-v0-note,
  :global(:root[data-theme='dark']) .sg-stays,
  :global(:root[data-theme='dark']) .sg-aside,
  :global(:root[data-theme='dark']) .sg-timeline,
  :global(:root[data-theme='dark']) .sg-nav-rail,
  :global(:root[data-theme='dark']) .sg-minimap,
  :global(:root[data-theme='dark']) .sg-sushi-menu,
  :global(:root[data-theme='dark']) .sg-copilot__answer,
  :global(:root[data-theme='dark']) .sg-copilot__form,
  :global(:root[data-theme='dark']) .sg-persona-bubble,
  :global(:root[data-theme='dark']) .sg-persona-select select {
    background: var(--surface-raised, #1b1b24);
    border-color: var(--line-soft, #2c2c38);
    color: var(--text);
  }
  :global(:root[data-theme='dark']) .sg-stage-tabs,
  :global(:root[data-theme='dark']) .sg-surface-toggle,
  :global(:root[data-theme='dark']) .sg-source-toggle,
  :global(:root[data-theme='dark']) .sg-lod-toggle {
    background: var(--surface, #13131a);
    border-color: var(--line-soft, #2c2c38);
  }

  /* Mobile (390px / <= 820px) Alignment */
  @media (max-width: 820px) {
    .sg-stage { width: calc(100vw - 12px); height: calc(100dvh - 12px); border-radius: 0; }
    .sg-topbar { flex-wrap: wrap; padding: 7px 9px; gap: 6px; }
    .sg-topbar__left { flex: 1 1 auto; min-width: 0; gap: 4px; flex-wrap: wrap; align-items: center; }
    .sg-topbar__right { gap: 5px; flex-shrink: 0; }
    .sg-topbar__title { max-width: 82px; font-size: 10px; }
    :global(.run-shell) .sg-stage button.sg-lg-btn { min-height: 28px !important; }
    :global(.run-shell) .sg-stage .sg-surface-toggle button.sg-tab-btn { min-height: 24px !important; padding: 3px 7px; font-size: 10px; }
    :global(.run-shell) .sg-stage button.sg-mini-step,
    :global(.run-shell) .sg-stage button.sg-polish-jump { min-height: 16px !important; }
    .sg-persona-select select { max-width: 96px; height: 28px; font-size: 10px; padding: 2px 4px; }
    .sg-stage-tabs { order: 3; width: 100%; justify-content: space-between; }
    .sg-stage-tabs button.sg-tab-btn { flex: 1; text-align: center; font-size: 10.5px; }
    .sg-stage__canvas-wrap { grid-template-rows: minmax(0, 1fr); }
    .sg-stage--standalone { width: 100%; height: 100%; }
    .sg-mobile-nav-btn { display: inline-flex; }
    .sg-stage__main.has-nav,
    .sg-stage__main.has-aside,
    .sg-stage__main.has-nav.has-aside { grid-template-columns: 1fr; }
    .sg-stage__main.has-aside,
    .sg-stage__main.has-nav.has-aside { grid-template-rows: minmax(0, 1fr) 210px; }
    .sg-nav-rail { position: absolute; z-index: 26; left: 0; top: 0; bottom: 0; width: 204px; box-shadow: 2px 0 0 var(--line-soft); }
    .sg-minimap { display: none; }
    .sg-aside { border-left: 0; border-top: 1px solid var(--line-soft); padding: 10px; }
    .sg-canvas-meta { display: none; }
    .sg-copilot__chips { display: none; }
    .sg-copilot { left: 8px; right: 8px; width: auto; max-width: none; margin-inline: 0; bottom: 8px; }
    .sg-timeline { flex-wrap: wrap; padding: 6px 8px; gap: 6px; }
    .sg-timeline__scrub { order: 4; width: 100%; }
    .sg-timeline__zoom { margin-left: auto; }
  }

  @media (prefers-reduced-motion: reduce) {
    .sg-stage--halo, .sg-node { transition: none; }
  }
  @media (forced-colors: active) {
    .sg-stage, .sg-stage--halo { box-shadow: none; outline: 2px solid CanvasText; }
    .sg-node.is-lit { outline: 2px solid CanvasText; }
    .sg-node.is-playing { outline: 4px solid Highlight; }
  }
</style>
