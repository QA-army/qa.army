<script lang="ts">
  // The Screengraph tab (spec §8, §9, §18.6): the compact view in the pane, the stage that grows out of it, the detail
  // aside and the fallback notes. Geometry, words and click targets come from screengraph-layout.ts (tested there).
  import { onDestroy, tick } from 'svelte';
  import RunScreenshots from './RunScreenshots.svelte';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import type { RunAppMapView, RunAppMove, RunAppScreen, RunClient, RunEvent, RunScreengraph as Graph, RunScreengraphMove, RunScreengraphScreen } from './model';
  import type { TranscriptPlanStep } from './run-transcript';
  import {
    EDGE_DASH, EDGE_DOT, NODE_HEIGHT, NODE_WIDTH,
    basisWords, compactSubset, coverageWords, drawnIdOf, edgeId, endWords, eventForMove, eventForScreen, highlightRun,
    insetFrom, isThin, journeyWords, layoutAppMap, layoutRunGraph, nextScreen, noScreensWords, notPlacedWhy, screenOfStep,
    screenWords, viewBoxOf,
  } from './screengraph-layout';

  let { runs, runId, events, terminal, selectedStepId, onSelect, graph, graphFailure = null, appMap, appMapFailure = null, onRetry, viewport = null, planSteps = [] }: {
    runs: RunClient; runId: string; events: readonly RunEvent[]; terminal: boolean; selectedStepId: string | null; onSelect: (eventId: string) => void;
    /** undefined while loading; null when the run has none. */
    graph: Graph | null | undefined; graphFailure?: string | null;
    /** undefined while loading; null when the run isn't on a map (or it couldn't be loaded: appMapFailure says why). */
    appMap: RunAppMapView | null | undefined; appMapFailure?: string | null;
    onRetry: () => void; viewport?: { width: number; height: number } | null; planSteps?: readonly TranscriptPlanStep[];
  } = $props();

  type Mode = 'compact' | 'stage';
  type Taking = RunScreengraphMove['taken'][number];
  interface NodeInfo {
    id: string; index: number; name: string; caption: string; basis: RunScreengraphScreen['basis']; setup: boolean;
    own: RunScreengraphScreen[]; app: RunAppScreen | null; positions: number[]; weak: boolean; stays: number;
    shot: { runId: string; shot: string } | null; anchors: string[]; label: string;
  }

  const EASE = 'cubic-bezier(.2,0,0,1)';
  const ANCHOR_CHIPS = 8;
  const NO_GRAPH = "This run has no screengraph. Screens are mapped from the element trees kept with each step; runs from before Screengraph, and runs on other lanes, don't have them. Its screenshots, in order:";
  const FOOTNOTE = "Screens are grouped by the app's element ids, not by pixels: the same layout with different content is one screen. A game's own canvas isn't in the element tree, so different games can share one 'In game' screen. Identity qa-army-tree v1.";

  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const quietMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // --- What is drawn ---
  let drawable = $derived(terminal && !graphFailure && !!graph && graph.screens.length > 0);
  let why = $derived(graph && graph.screens.length > 0 ? notPlacedWhy(graph, appMap ?? null, appMapFailure) : null);
  /** The app map when the run is placed on it; null draws the run's own graph. */
  let view = $derived(graph && appMap && why === null ? appMap : null);
  let layout = $derived(!drawable || !graph ? null : view ? layoutAppMap(view.map) : layoutRunGraph(graph));
  let lit = $derived(view && layout && graph ? highlightRun(layout, view, graph) : null);

  let nodes = $derived.by(() => {
    const out = new Map<string, NodeInfo>();
    if (!graph || !layout) return out;
    const placedOn = new Map<string, RunScreengraphScreen[]>();
    for (const screen of graph.screens) {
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
        id: node.id, index, name, caption: node.id.toUpperCase(),
        basis: app?.basis ?? first?.basis ?? 'testids',
        setup: own.length > 0 && own.every(screen => screen.setupOnly),
        own, app, positions,
        weak: lit?.screens.get(node.id)?.weak ?? false,
        stays: own.reduce((sum, screen) => sum + screen.stays, 0),
        shot: first ? { runId, shot: first.example.shot } : app?.example ? { runId: app.example.runId, shot: app.example.shot } : null,
        anchors: app ? [...app.anchors] : [...new Set(own.flatMap(screen => screen.anchors))].sort(),
        label: screenWords({ index, total, name, positions, onMap: view !== null, runs: app?.runs }),
      });
    });
    return out;
  });

  /** The run's moves on each drawn path (through the placements on the app map). */
  let runMoves = $derived.by(() => {
    const out = new Map<string, RunScreengraphMove[]>();
    for (const move of graph?.moves ?? []) {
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

  /** The screen the replay is on, and the move into it, in drawn ids (a* on the app map). */
  let playing = $derived.by(() => {
    if (!graph || !layout) return null;
    const at = screenOfStep(graph, selectedStepId);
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
    if (!graph || !layout) return null;
    const words = endWords(graph);
    const from = graph.end ? drawnIdOf(view, graph.end.from) : null;
    const node = from === null ? undefined : layout.nodes.find(item => item.id === from);
    return words && node ? { ...words, id: node.id, x: node.x + NODE_WIDTH / 2, y: node.y + NODE_HEIGHT + 24 } : null;
  });
  let journey = $derived(graph ? journeyWords(graph) : []);
  let headline = $derived(!graph ? '' : view && lit
    ? `This run: ${lit.screens.size} of ${plural(view.map.screens.length, 'app screen')} · ${plural(graph.moves.length, 'move')}`
    : `${plural(graph.screens.length, 'screen')} · ${plural(graph.moves.length, 'move')}`);
  let stageTitle = $derived(!graph ? 'Screengraph' : view && lit
    ? `Screengraph · ${plural(view.map.screens.length, 'app screen')} · this run: ${plural(lit.screens.size, 'screen')} · ${plural(graph.moves.length, 'move')}`
    : `Screengraph · ${plural(graph.screens.length, 'screen')} · ${plural(graph.moves.length, 'move')}`);

  function shownIn(mode: Mode): ReadonlySet<string> | null {
    return mode === 'compact' && compact && compact.hidden > 0 ? compact.ids : null;
  }
  function boxOf(mode: Mode) {
    if (!layout) return { x: 0, y: 0, width: 0, height: 0 };
    return viewBoxOf(layout, shownIn(mode));
  }

  // --- Sizes: the compact view fits the pane's height and scrolls sideways; the stage fits or shows 100% ---
  let compactHeight = $state(0);
  let stageWidth = $state(0);
  let stageHeight = $state(0);
  let fit = $state(true);
  function scaleOf(mode: Mode): number {
    const box = boxOf(mode);
    if (box.width <= 0 || box.height <= 0) return 1;
    if (mode === 'compact') return compactHeight > 0 ? Math.max(0.15, Math.min(1, (compactHeight - 12) / box.height)) : 0.4;
    if (!fit || stageWidth <= 0 || stageHeight <= 0) return 1;
    return Math.min(1, stageWidth / box.width, stageHeight / box.height);
  }

  // --- Screenshots: one call for the run's own example shots; other runs' examples load when the aside asks ---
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
          // Evidence hashes are verified by the client before rendering.
          const url = URL.createObjectURL(new Blob([screenshot.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          made.push(url);
          next[`${owner}/${screenshot.evidence.evidenceId}`] = url;
        }
        urls = next;
      }).catch(() => { for (const id of ids) asked.delete(`${owner}/${id}`); });
    }
  }
  $effect(() => {
    const own = [...nodes.values()].flatMap(info => info.own.length > 0 && info.shot ? [info.shot] : []);
    if (own.length > 0) want(own);
  });
  onDestroy(() => { alive = false; for (const url of made) URL.revokeObjectURL(url); });
  const urlOf = (info: NodeInfo | undefined) => (info?.shot ? urls[shotKey(info.shot)] : undefined);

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
  $effect(() => {
    const info = selected?.kind === 'screen' ? nodes.get(selected.id) : undefined;
    const ends = selected?.kind === 'move' ? selected.id.split('->').map(id => nodes.get(id)) : [];
    const shots = [info, ...ends].flatMap(item => (item?.shot ? [item.shot] : []));
    if (shots.length > 0) want(shots);
  });

  function seek(event: RunEvent | null): boolean {
    if (!event) return false;
    onSelect(event.eventId);
    return true;
  }
  const seekVisit = (visit: { shot: string }) => seek(eventForScreen(events, visit));
  const seekTaking = (taking: Taking) => (graph ? seek(eventForMove(events, graph, taking)) : false);
  function takingsOf(id: string): Array<{ move: RunScreengraphMove; taking: Taking }> {
    return (runMoves.get(id) ?? []).flatMap(move => move.taken.map(taking => ({ move, taking }))).sort((a, b) => a.taking.index - b.taking.index);
  }
  /** A click on a screen: its example's evidence.ready (this run's own visit on the app map). */
  function pickScreen(id: string, mode: Mode) {
    selected = { kind: 'screen', id };
    focusId = id;
    const first = nodes.get(id)?.own[0];
    const seeked = first ? seekVisit(first.example) : false;
    // A screen this run never reached has nothing to seek: the full view's aside says what it is.
    if (!seeked && mode === 'compact') void open();
  }
  function pickMove(id: string, mode: Mode) {
    selected = { kind: 'move', id };
    const first = takingsOf(id)[0];
    const seeked = first ? seekTaking(first.taking) : false;
    if (!seeked && mode === 'compact') void open();
  }
  function roam(event: KeyboardEvent, mode: Mode, id: string) {
    if (!layout) return;
    const next = nextScreen(layout, id, event.key, shownIn(mode));
    if (next === null) return;
    event.preventDefault();
    focusId = next;
    document.getElementById(`sg-${mode}-${next}`)?.focus();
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

  /** Opens the full view: the tab's click (Enter, Space), "Open full view", or a compact click with nothing to seek. */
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
    if (quietMotion() || !pane || typeof stage.animate !== 'function') { halo = true; return; }
    const box = stage.getBoundingClientRect();
    const grow = stage.animate([{ clipPath: insetFrom(box, pane) }, { clipPath: 'inset(0)' }], { duration: 280, easing: EASE });
    stageBody?.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 280, easing: EASE });
    try { await grow.finished; } catch { return; }
    // clip-path would clip the shadow, so the halo comes after the grow.
    if (stage?.open && !closing) halo = true;
  }
  async function collapse() {
    if (!stage?.open || closing) return;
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
    // Not cancelable: the browser closes it, and the close event below still resets everything.
    if (!event.cancelable) return;
    event.preventDefault();
    void collapse();
  }
  /** The close event is the source of truth, however the stage closed. */
  function closed(event: Event) {
    if (event.target !== stage) return;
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
  {#if layout}
    {@const box = boxOf(mode)}
    {@const scale = scaleOf(mode)}
    {@const shown = shownIn(mode)}
    {@const roving = rovingIn(mode)}
    {@const isShown = (id: string) => shown === null || shown.has(id)}
    <div class="sg-canvas" style:width="{Math.ceil(box.width * scale)}px" style:height="{Math.ceil(box.height * scale)}px">
      <div class="sg-layer" class:is-map={view !== null} style:width="{layout.width}px" style:height="{layout.height}px" style:transform="scale({scale}) translate({-box.x}px, {-box.y}px)">
        <svg class="sg-edges" aria-hidden="true" width={layout.width} height={layout.height} viewBox="0 0 {layout.width} {layout.height}">
          <defs>
            <marker id="sg-arrow-{mode}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--muted)" /></marker>
            <marker id="sg-arrow-lit-{mode}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" style="fill: var(--accent-strong)" /></marker>
          </defs>
          {#if layout.start && entry && isShown(entry.id)}
            <line class="sg-start-line" x1={layout.start.x + 30} y1={layout.start.y} x2={entry.x} y2={layout.start.y} marker-end="url(#sg-arrow-{mode})" />
          {/if}
          {#each layout.edges as edge (edgeId(edge.from, edge.to))}
            {#if isShown(edge.from) && isShown(edge.to)}
              {@const id = edgeId(edge.from, edge.to)}
              {@const inRun = view === null || !!lit?.moves.has(id)}
              <path d={edge.path} class="sg-edge" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun} class:is-playing={playing?.edge === id} class:is-selected={selected?.kind === 'move' && selected.id === id}
                stroke-dasharray={edge.dotted ? EDGE_DOT : edge.dashed ? EDGE_DASH : undefined}
                marker-end="url(#{view !== null && inRun ? `sg-arrow-lit-${mode}` : `sg-arrow-${mode}`})" />
            {/if}
          {/each}
        </svg>
        {#if layout.start && entry && isShown(entry.id)}<span class="sg-start" aria-hidden="true" style:left="{layout.start.x}px" style:top="{layout.start.y}px">Start</span>{/if}
        {#if layout.unreached.length > 0}
          {@const first = layout.nodes.find(node => node.id === layout?.unreached[0])}
          {#if first && isShown(first.id)}<span class="sg-column-head" aria-hidden="true" style:left="{first.x}px" style:top="{Math.max(4, first.y - 26)}px">Not reached from the start</span>{/if}
        {/if}
        {#each layout.nodes as node (node.id)}
          {#if isShown(node.id)}
            {@const info = nodes.get(node.id)}
            {#if info}
              {@const inRun = info.own.length > 0}
              <div class="sg-node" class:is-thin={isThin(info.basis)} class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun} class:is-playing={playing?.screen === node.id}
                style:left="{node.x}px" style:top="{node.y}px" style:width="{NODE_WIDTH}px" style:height="{NODE_HEIGHT}px">
                <button id="sg-{mode}-{node.id}" type="button" class="sg-node__button" class:is-selected={selected?.kind === 'screen' && selected.id === node.id}
                  tabindex={roving === node.id ? 0 : -1} aria-label={info.label} aria-current={playing?.screen === node.id ? 'step' : undefined}
                  onclick={() => pickScreen(node.id, mode)} onkeydown={event => roam(event, mode, node.id)} onfocus={() => { focusId = node.id; }}>
                  <span class="sg-thumb">{@render thumb(info, '')}</span>
                  <span class="sg-caption" style:font-size={mode === 'compact' ? `${Math.min(36, Math.max(12, 12 / scale))}px` : undefined}>{mode === 'compact' ? info.caption : info.name}</span>
                </button>
                {#if view !== null && inRun}<span class="sg-badge" aria-hidden="true">This run · {info.positions.length}</span>{/if}
                {#if info.setup}<span class="sg-tag sg-tag--node" aria-hidden="true">Setup</span>{/if}
                {#if info.stays > 0 && mode === 'stage'}<span class="sg-stays" aria-hidden="true">{plural(info.stays, 'check')} here</span>{/if}
              </div>
            {/if}
          {/if}
        {/each}
        {#each layout.edges as edge (edgeId(edge.from, edge.to))}
          {#if edge.label.text && isShown(edge.from) && isShown(edge.to)}
            {@const id = edgeId(edge.from, edge.to)}
            {@const inRun = view === null || !!lit?.moves.has(id)}
            <button type="button" tabindex="-1" class="sg-edge-label" class:is-lit={view !== null && inRun} class:is-dim={view !== null && !inRun} class:is-selected={selected?.kind === 'move' && selected.id === id}
              style:left="{edge.label.x}px" style:top="{edge.label.y}px" onclick={() => pickMove(id, mode)}>{edge.label.text}</button>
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
  <h3>{info.name}{#if info.setup} <span class="sg-tag">Setup</span>{/if}</h3>
  <p class="sg-muted">{basisWords(info.basis) ?? "Grouped by the app's element ids"}</p>
  {#if info.weak}<p class="sg-muted">Matched by layout, not exact</p>{/if}
  <figure class="sg-shot">{@render thumb(info, `Example screenshot of ${info.name}`)}</figure>
  {#if info.own.length > 0}
    <h4>Reached at</h4>
    <ul class="sg-list">
      {#each info.own.flatMap(screen => screen.visits) as visit (visit.index)}
        <li><button type="button" onclick={() => seekVisit(visit)}>Step {visit.position} · {visit.title}</button></li>
      {/each}
    </ul>
    <button type="button" class="sg-action" onclick={() => showInReplay(() => seekVisit(info.own[0]!.example))}>Show in replay</button>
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
  <h3>{from?.name ?? fromId} → {to?.name ?? toId}</h3>
  {#if edge}<p class="sg-muted">{edge.label.text}</p>{/if}
  <div class="sg-pair">
    <figure class="sg-shot">{@render thumb(from, `From ${from?.name ?? fromId}`)}<figcaption><button type="button" onclick={() => { selected = { kind: 'screen', id: fromId }; }}>{from?.name ?? fromId}</button></figcaption></figure>
    <figure class="sg-shot">{@render thumb(to, `To ${to?.name ?? toId}`)}<figcaption><button type="button" onclick={() => { selected = { kind: 'screen', id: toId }; }}>{to?.name ?? toId}</button></figcaption></figure>
  </div>
  {#if takings.length > 0}
    <h4>Taken in this run</h4>
    <ul class="sg-list">
      {#each takings as { move, taking } (taking.index)}
        {@const title = graph?.screens.find(screen => screen.id === move.to)?.visits.find(visit => visit.index === taking.index)?.title ?? move.label}
        <li class="sg-taking"><span>Step {taking.position} · {title}{#if taking.untracked > 0} ({plural(taking.untracked, 'step')} not mapped){/if}</span><button type="button" class="sg-action" onclick={() => showInReplay(() => seekTaking(taking))}>Show in replay</button></li>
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

<div class="sg" bind:this={host}>
  {#if !terminal}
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
    <div class="sg-compact" role="region" aria-label="Screengraph" tabindex="0" bind:clientHeight={compactHeight}>
      {@render canvas('compact')}
    </div>
    {@render journeyList(`sg-journey-${runId}`)}

    <dialog bind:this={stage} class="sg-stage" class:sg-stage--halo={halo} aria-label={stageTitle} oncancel={cancelled} onclose={closed}>
      {#if expanded}
        <div class="sg-stage__body" bind:this={stageBody}>
          <button type="button" class="sg-collapse" onclick={() => { void collapse(); }}>Collapse</button>
          <header class="sg-stage__head">
            <h2>{stageTitle}</h2>
            <p class="sg-muted">{coverageWords(graph)}{#if graph.end?.failed && !graph.screens.every(screen => screen.setupOnly)}. The screen at the failed step isn't mapped yet{/if}</p>
            {#if why}<p class="sg-muted">Not on the app map yet: {why}.</p>{/if}
            <ul class="sg-legend" aria-label="Legend">
              <li><svg aria-hidden="true" width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" /></svg>first visit</li>
              <li><svg aria-hidden="true" width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" stroke-dasharray={EDGE_DASH} /></svg>any other move (a revisit, a back or a skip)</li>
              <li><svg aria-hidden="true" width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" stroke-dasharray={EDGE_DOT} /></svg>steps not mapped</li>
              <li><span class="sg-legend__frame" aria-hidden="true"></span>grouped by layout only or kept after a swipe</li>
              {#if view}<li><span class="sg-legend__lit" aria-hidden="true"></span>in this run (badged "This run")</li>{/if}
            </ul>
            <button type="button" class="sg-fit" aria-pressed={fit} onclick={() => { fit = !fit; }}>{fit ? 'Fit' : '100%'}</button>
          </header>
          <div class="sg-stage__main">
            <div class="sg-stage__canvas" bind:clientWidth={stageWidth} bind:clientHeight={stageHeight}>
              {@render canvas('stage')}
            </div>
            <aside class="sg-aside" aria-live="polite" aria-label="Details">
              {#if selected?.kind === 'screen' && nodes.get(selected.id)}
                {@render asideScreen(nodes.get(selected.id)!)}
              {:else if selected?.kind === 'move'}
                {@render asideMove(selected.id)}
              {:else}
                <p class="sg-muted">Pick a screen or a move.</p>
              {/if}
              <p class="sg-footnote">{FOOTNOTE}</p>
            </aside>
          </div>
          {@render journeyList(`sg-stage-journey-${runId}`)}
        </div>
      {/if}
    </dialog>
  {/if}
</div>

<style>
  .sg { height: 100%; min-height: 0; display: flex; flex-direction: column; color: var(--text); }
  .sg-note { margin: 8px 0; color: var(--muted); font-size: 12px; line-height: 1.6; }
  .sg-head { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0 4px; }
  .sg-head p { margin: 0; font: 11px var(--font-mono); color: var(--muted); }
  .sg-open, .sg-fit, .sg-collapse, .sg-action { padding: 6px 10px; background: var(--surface-raised); color: var(--text); font: 600 11px var(--font-mono); cursor: pointer; }
  .sg-open:hover, .sg-fit:hover, .sg-collapse:hover, .sg-action:hover { color: var(--ink); background: var(--paper-soft); }
  .sg-compact { flex: 1 1 auto; min-height: 140px; overflow: auto hidden; border: 1px solid var(--line-soft); background: var(--stage-canvas); }
  .sg-compact:focus-visible, .sg :global(button:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 2px; }

  /* The canvas: an SVG of edges under absolutely placed HTML nodes, scaled from the top left. */
  .sg-canvas { position: relative; overflow: hidden; }
  .sg-layer { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
  .sg-edges { position: absolute; inset: 0; overflow: visible; }
  .sg-edges path, .sg-start-line, .sg-legend line { fill: none; stroke: var(--muted); stroke-width: 1.5; }
  .sg-edges path.is-lit { stroke: var(--accent-strong); stroke-width: 2.5; }
  .sg-edges path.is-dim, .sg-edge-label.is-dim, .sg-node.is-dim { opacity: .4; }
  .sg-edges path.is-playing { stroke: var(--accent-strong); stroke-width: 4; opacity: 1; }
  .sg-edges path.is-selected { stroke: var(--ink); stroke-width: 3; opacity: 1; }
  .sg-start { position: absolute; transform: translate(-50%, -50%); padding: 4px 10px; border: 1px solid var(--line-soft); background: var(--surface-raised); font: 600 11px var(--font-mono); text-transform: uppercase; }
  .sg-column-head { position: absolute; white-space: nowrap; color: var(--muted); font: 11px var(--font-mono); }
  .sg-node { position: absolute; box-sizing: border-box; border: 1px solid var(--line-soft); background: var(--surface-raised); transition: opacity .2s; }
  .sg-node.is-thin { border: 1px dashed var(--muted); }
  .sg-node.is-lit { box-shadow: 0 0 0 2px var(--accent); }
  .sg-node.is-playing { box-shadow: 0 0 0 2px var(--accent), 0 0 0 6px color-mix(in srgb, var(--accent-strong) 45%, transparent); opacity: 1; }
  .sg .sg-node__button { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; padding: 0; background: transparent; color: var(--text); cursor: pointer; text-align: left; }
  .sg .sg-node__button.is-selected { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .sg-thumb { display: block; width: 100%; height: 260px; background: var(--stage-canvas); overflow: hidden; }
  .sg-thumb img, .sg-shot img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .sg-thumb__empty { display: grid; place-items: center; width: 100%; height: 100%; min-height: 96px; color: var(--muted); }
  .sg-thumb__empty svg { width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; }
  .sg-caption { display: block; height: 40px; padding: 4px 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 12px / 32px var(--font-body); }
  .sg-badge, .sg-stays, .sg-tag--node { position: absolute; left: 4px; padding: 2px 5px; font: 600 10px var(--font-mono); pointer-events: none; }
  .sg-badge { top: 4px; background: var(--accent); color: var(--ink); }
  :global(:root[data-theme='dark']) .sg-badge { color: var(--paper); }
  .sg-tag--node { top: 26px; }
  .sg-stays { bottom: 44px; background: var(--surface-raised); color: var(--muted); border: 1px solid var(--line-soft); }
  .sg-tag { display: inline-block; padding: 1px 5px; border: 1px solid var(--line-soft); background: var(--paper-soft); color: var(--muted); font: 600 10px var(--font-mono); text-transform: uppercase; vertical-align: middle; }
  .sg .sg-edge-label { position: absolute; transform: translate(-50%, -50%); max-width: 180px; min-height: 0; padding: 2px 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--surface-raised); color: var(--muted); font: 11px var(--font-body); cursor: pointer; }
  .sg .sg-edge-label.is-lit { color: var(--ink); }
  .sg .sg-edge-label.is-selected { outline: 2px solid var(--accent-strong); outline-offset: 2px; opacity: 1; }
  .sg-end { position: absolute; transform: translateX(-50%); white-space: nowrap; color: var(--muted); font: 600 11px var(--font-mono); }
  .sg-end.is-failed { color: var(--run-failed); }

  /* The stage copies the run popup's box (RunOverlay .run-overlay) and sits over it in the top layer. */
  .sg-stage {
    position: fixed; inset: 0; margin: auto; width: calc(100vw - 64px); max-width: 1920px; height: calc(100dvh - 64px); max-height: none;
    padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--line-soft)); border-radius: 0;
    background: var(--surface); color: var(--text); box-shadow: none; transition: none;
  }
  .sg-stage::backdrop { background: transparent; }
  .sg-stage--halo {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent), 0 0 56px 10px color-mix(in srgb, var(--accent) 26%, transparent), 0 0 140px 40px color-mix(in srgb, var(--accent) 12%, transparent);
    transition: box-shadow 360ms ease-out;
  }
  :global(:root[data-theme='dark']) .sg-stage--halo {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 22%, transparent), 0 0 56px 10px color-mix(in srgb, var(--accent) 34%, transparent), 0 0 140px 40px color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .sg-stage__body { position: relative; height: 100%; display: grid; grid-template-rows: auto minmax(0, 1fr); }
  .sg-collapse { position: absolute; z-index: 2; right: 14px; top: 17px; }
  .sg-stage__head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 16px; padding: 14px 120px 12px 20px; border-bottom: 1px solid var(--line-soft); }
  .sg-stage__head h2 { flex-basis: 100%; margin: 0; font: 700 14px var(--font-body); }
  .sg-stage__head p { margin: 0; }
  .sg-fit { margin-left: auto; }
  .sg-fit[aria-pressed='true'] { outline: 1px solid var(--line-soft); }
  .sg-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; padding: 0; list-style: none; color: var(--muted); font: 11px var(--font-body); }
  .sg-legend li { display: inline-flex; align-items: center; gap: 6px; }
  .sg-legend__frame, .sg-legend__lit { display: inline-block; width: 14px; height: 18px; border: 1px dashed var(--muted); }
  .sg-legend__lit { border: 1px solid var(--line-soft); box-shadow: 0 0 0 2px var(--accent); }
  .sg-stage__main { min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
  .sg-stage__canvas { min-width: 0; min-height: 0; overflow: auto; background: radial-gradient(ellipse at 50% 42%, color-mix(in srgb, var(--accent) 10%, var(--surface)) 0%, var(--surface) 68%); }
  .sg-aside { min-height: 0; overflow: auto; padding: 16px; border-left: 1px solid var(--line-soft); background: var(--surface-raised); font-size: 12px; line-height: 1.5; }
  .sg-aside h3 { margin: 0 0 6px; font: 700 14px var(--font-body); }
  .sg-aside h4 { margin: 14px 0 6px; font: 700 11px var(--font-mono); text-transform: uppercase; color: var(--muted); }
  .sg-aside a { color: var(--text); }
  .sg-muted { color: var(--muted); }
  .sg-shot { margin: 8px 0; height: 260px; background: var(--stage-canvas); border: 1px solid var(--line-soft); }
  .sg-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .sg-pair .sg-shot { height: 220px; display: flex; flex-direction: column; }
  .sg-pair .sg-shot img, .sg-pair .sg-shot .sg-thumb__empty { flex: 1; min-height: 0; }
  .sg-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
  .sg-list button, .sg-pair figcaption button { padding: 4px 6px; background: var(--paper-soft); color: var(--text); font: 12px var(--font-body); text-align: left; cursor: pointer; }
  .sg-taking { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .sg-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; list-style: none; }
  .sg-chips li { padding: 2px 6px; background: var(--paper-soft); border: 1px solid var(--line-soft); font: 10px var(--font-mono); overflow-wrap: anywhere; }
  .sg-footnote { margin-top: 20px; padding-top: 10px; border-top: 1px solid var(--line-soft); color: var(--muted); font-size: 11px; }

  @media (prefers-reduced-motion: reduce) {
    .sg-stage--halo, .sg-node { transition: none; }
  }
  @media (forced-colors: active) {
    .sg-stage, .sg-stage--halo { box-shadow: none; outline: 2px solid CanvasText; }
    .sg-node.is-lit { outline: 2px solid CanvasText; }
    .sg-node.is-playing { outline: 4px solid Highlight; }
  }
</style>
