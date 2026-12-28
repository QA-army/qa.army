<script module lang="ts">
  type RunScreengraphModule = typeof import('./RunScreengraph.svelte');
  type RunScreengraphComponentType = RunScreengraphModule['default'];
  let cachedRunScreengraph: RunScreengraphComponentType | null = null;
  let pendingRunScreengraph: Promise<RunScreengraphComponentType> | null = null;

  function loadRunScreengraphComponent(): Promise<RunScreengraphComponentType> {
    if (cachedRunScreengraph) return Promise.resolve(cachedRunScreengraph);
    if (!pendingRunScreengraph) {
      pendingRunScreengraph = import('./RunScreengraph.svelte').then(
        mod => {
          cachedRunScreengraph = mod.default;
          pendingRunScreengraph = null;
          return mod.default;
        },
        error => {
          pendingRunScreengraph = null;
          throw error;
        },
      );
    }
    return pendingRunScreengraph;
  }
</script>
<script lang="ts">
  import ConsolePanel from './ConsolePanel.svelte';
  import NetworkPanel from './NetworkPanel.svelte';
  import RunScreenshots from './RunScreenshots.svelte';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import { onDestroy, tick, untrack } from 'svelte';
  import type { EvidenceResourceStatus } from '@qa-army-platform/contracts';
  import { projectNetworkRequests } from './network-evidence';
  import { mergeCapturedRecords, mergeMetrics } from './run-activity';
  import { isAuthFailure, type RunClient, type RunEvent, type BrowserDebuggerRecord, type BrowserMetrics, type EvidencePanel, type RunMetric, type RunAppMapView, type RunScreengraph as ScreengraphData } from './model';
  import type { TranscriptPlanStep } from './run-transcript';
  const defaultPanels: readonly EvidencePanel[] = [
    { id: 'console', label: 'Console' },
    { id: 'network', label: 'Network' },
    { id: 'screengraph', label: 'Screengraph' },
    { id: 'metrics', label: 'Metrics' },
  ];
  let { runs, runId, terminal, awaitingFinalResult = false, events, selectedStepId, viewport = null, planSteps, onSelect, panels = defaultPanels, suppliedMetrics = null, fallbackMetrics = null, onDebuggerRecords }: {
    runs: RunClient; runId: string; terminal: boolean; awaitingFinalResult?: boolean; events: readonly RunEvent[];
    selectedStepId: string | null; viewport?: { width: number; height: number } | null; planSteps?: readonly TranscriptPlanStep[] | undefined; onSelect: (eventId: string) => void;
    panels?: readonly EvidencePanel[]; suppliedMetrics?: readonly RunMetric[] | null; fallbackMetrics?: readonly RunMetric[] | null;
    /** The console and network lines this panel read, so the transcript can show each step's own logs without reading them again. */
    onDebuggerRecords?: (runId: string, records: { console: readonly BrowserDebuggerRecord[]; network: readonly BrowserDebuggerRecord[] }) => void;
  } = $props();
  type Panel = EvidencePanel['id'];
  type DebuggerPanel = 'console' | 'network';
  let panel = $state<Panel>(
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('open') === 'screengraph'
      ? 'screengraph'
      : 'console',
  );
  let visiblePanel = $derived(panels.some(item => item.id === panel) ? panel : panels[0]?.id ?? 'console');
  let debuggerRecords = $state.raw<Record<DebuggerPanel, readonly BrowserDebuggerRecord[] | null>>({ console: null, network: null });
  $effect(() => {
    const { console: consoleRecords, network } = debuggerRecords;
    const id = runId;
    if (terminal && (consoleRecords !== null || network !== null)) untrack(() => onDebuggerRecords?.(id, { console: consoleRecords ?? [], network: network ?? [] }));
  });
  let debuggerFailures = $state.raw<Record<DebuggerPanel, string | null>>({ console: null, network: null });
  let debuggerEmpty = $state.raw<Record<DebuggerPanel, boolean>>({ console: false, network: false });
  let metricsFailure = $state<string | null>(null);
  let metricsEmpty = $state(false);
  let evidenceRetry = $state(0);
  let networkRows = $derived(projectNetworkRequests(debuggerRecords.network ?? []));
  let records = $derived(visiblePanel === 'console' || visiblePanel === 'network' ? debuggerRecords[visiblePanel] : null);
  let panelFailure = $derived(visiblePanel === 'metrics' ? metricsFailure : visiblePanel === 'console' || visiblePanel === 'network' ? debuggerFailures[visiblePanel] : null);
  let metrics = $state.raw<BrowserMetrics | null>(null);
  let hasProviderCredits = $derived(
    metrics !== null && (metrics.creditsUsed !== null || metrics.browserTimeCreditsUsed !== null || metrics.proxyDataCreditsUsed !== null),
  );
  let effectiveFallbackMetrics = $derived.by<readonly RunMetric[]>(() => {
    const items = [...(fallbackMetrics ?? [])];
    if (debuggerRecords.console !== null) items.push({ label: 'Console logs', value: String(debuggerRecords.console.length) });
    if (debuggerRecords.network !== null) items.push({ label: 'Network requests', value: String(networkRows.length) });
    return items;
  });
  let panelState = $derived.by<EvidenceResourceStatus>(() => {
    if (authorityFailure !== null) return 'unauthorized';
    if (panelFailure !== null) return 'error';
    if (visiblePanel === 'metrics') {
      if (suppliedMetrics?.length || hasProviderCredits) return 'ready';
      if (effectiveFallbackMetrics.length > 0 && (metrics !== null || metricsEmpty || terminal || !activitySupported)) return 'ready';
      if (metricsEmpty) return 'not_captured';
      return !terminal && !activitySupported ? 'live_unsupported' : 'loading';
    }
    if (visiblePanel === 'console' || visiblePanel === 'network') {
      if (debuggerEmpty[visiblePanel]) return 'not_captured';
      if (records !== null) return terminal ? 'ready' : 'live_streaming';
      return !terminal && !activitySupported ? 'live_unsupported' : 'loading';
    }
    if (screengraphFailure || screengraphComponentError) return 'error';
    if (!terminal) return 'awaiting_finalization';
    if (screengraph === undefined || (runs.loadScreengraph && !RunScreengraphComponent)) return 'loading';
    return screengraph === null ? 'not_captured' : 'ready';
  });
  let screengraph = $state.raw<ScreengraphData | null | undefined>(undefined);
  let screengraphFailure = $state<string | null>(null);
  let appMap = $state.raw<RunAppMapView | null | undefined>(undefined);
  let appMapFailure = $state<string | null>(null);
  let RunScreengraphComponent = $state.raw<RunScreengraphComponentType | null>(cachedRunScreengraph);
  let screengraphComponentError = $state<string | null>(null);
  let screengraphView = $state<{ open: () => Promise<void> } | undefined>();
  let screengraphOpenRequest = 0;
  let destroyed = false;
  onDestroy(() => {
    destroyed = true;
    screengraphOpenRequest += 1;
  });
  async function ensureScreengraphComponent(): Promise<RunScreengraphComponentType | null> {
    if (RunScreengraphComponent) return RunScreengraphComponent;
    if (cachedRunScreengraph) {
      RunScreengraphComponent = cachedRunScreengraph;
      screengraphComponentError = null;
      return cachedRunScreengraph;
    }
    screengraphComponentError = null;
    try {
      const component = await loadRunScreengraphComponent();
      if (destroyed) return null;
      RunScreengraphComponent = component;
      screengraphComponentError = null;
      return component;
    } catch (error) {
      if (destroyed) return null;
      screengraphComponentError = error instanceof Error ? error.message : 'The screengraph view could not be loaded.';
      return null;
    }
  }
  $effect(() => {
    if (visiblePanel === 'screengraph' && runs.loadScreengraph && !RunScreengraphComponent && !screengraphComponentError) {
      void ensureScreengraphComponent();
    }
  });
  let updatesPaused = $state(false);
  let activityUnavailable = $state(false);
  let activitySupported = $derived(Boolean(runs.readActivity) && !activityUnavailable);
  let loadedRun: string | null = null;
  let loadedClient: RunClient | null = null;
  let loadedRetry = 0;
  let authorityFailure = $state<string | null>(null);
  let acceptedRevision = -1;
  let hasActivity = $derived(terminal || events.length > 0);
  $effect(() => {
    const client = runs, id = runId, final = terminal, started = hasActivity, hostMetrics = suppliedMetrics;
    const enabled = new Set(panels.map(item => item.id));
    const retry = evidenceRetry;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (loadedRun !== id || loadedClient !== client) {
      loadedRun = id; loadedClient = client; acceptedRevision = -1; authorityFailure = null;
      debuggerRecords = { console: null, network: null }; metrics = null;
      debuggerFailures = { console: null, network: null }; metricsFailure = null;
      debuggerEmpty = { console: false, network: false }; metricsEmpty = false;
      screengraph = undefined; appMap = undefined;
      screengraphFailure = null; appMapFailure = null; updatesPaused = false; activityUnavailable = false;
    }
    if (loadedRetry !== retry) authorityFailure = null;
    loadedRetry = retry;
    debuggerFailures = { console: null, network: null }; metricsFailure = null;
    debuggerEmpty = { console: false, network: false }; metricsEmpty = false;
    updatesPaused = false;
    screengraphFailure = null; appMapFailure = null;
    const isMissingArtifact = (error: unknown): boolean => {
      if (client.accessMode === 'history-only') return false;
      if (!error || typeof error !== 'object' || !('code' in error)) return false;
      const c = String((error as { readonly code?: unknown }).code);
      const msg = error instanceof Error ? error.message : '';
      return c === 'artifact_not_captured'
        || (c === 'unavailable' && /^Captured (?:console|network) evidence is not available\.$/.test(msg));
    };
    const failAll = (message: string) => {
      if (!active) return;
      debuggerFailures = { console: message, network: message };
      metricsFailure = message;
    };
    if (authorityFailure !== null) { failAll(authorityFailure); return; }
    const denyAuthority = (error: unknown): boolean => {
      if (!isAuthFailure(error)) return false;
      const msg = error instanceof Error ? error.message : 'Captured diagnostics are unavailable.';
      active = false;
      if (timer !== undefined) clearTimeout(timer);
      authorityFailure = msg; acceptedRevision = -1;
      debuggerRecords = { console: null, network: null }; metrics = null; updatesPaused = false;
      debuggerFailures = { console: msg, network: msg }; metricsFailure = msg;
      return true;
    };
    const readActivitySnapshot = async () => {
      if (!client.readActivity) return;
      try {
        const snapshot = await client.readActivity(id);
        if (!active) return;
        if (snapshot.runId !== id || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) throw new Error('Activity response does not belong to this Run.');
        if (snapshot.state === 'unavailable') activityUnavailable = true;
        else if (snapshot.state !== 'waiting' && snapshot.revision > acceptedRevision) {
          acceptedRevision = snapshot.revision;
          debuggerRecords = untrack(() => ({ console: mergeCapturedRecords(debuggerRecords.console, snapshot.console), network: mergeCapturedRecords(debuggerRecords.network, snapshot.network) }));
          metrics = untrack(() => mergeMetrics(metrics, snapshot.metrics));
        }
        debuggerFailures = { console: null, network: null }; metricsFailure = null; updatesPaused = false;
      } catch (error) { if (active && !denyAuthority(error)) updatesPaused = true; }
    };
    const poll = async () => {
      await readActivitySnapshot();
      if (active && !activityUnavailable) timer = setTimeout(() => { void poll(); }, 1500);
    };
    const finalize = async () => {
      await readActivitySnapshot();
      if (!active) return;
      const tasks: Promise<void>[] = [];
      for (const type of ['console', 'network'] as const) {
        if (!enabled.has(type)) continue;
        tasks.push(client.loadDebugger(id, type).then(value => {
          if (active) {
            debuggerRecords = untrack(() => ({ ...debuggerRecords, [type]: mergeCapturedRecords(debuggerRecords[type], value) }));
            debuggerFailures = { ...debuggerFailures, [type]: null };
            debuggerEmpty = { ...debuggerEmpty, [type]: false };
          }
        }).catch(error => {
          if (!active || denyAuthority(error)) return;
          if (isMissingArtifact(error)) {
            debuggerRecords = untrack(() => ({ ...debuggerRecords, [type]: debuggerRecords[type] ?? [] }));
            debuggerFailures = { ...debuggerFailures, [type]: null };
            debuggerEmpty = { ...debuggerEmpty, [type]: (debuggerRecords[type]?.length ?? 0) === 0 };
          } else {
            debuggerFailures = { ...debuggerFailures, [type]: error instanceof Error ? error.message : 'Activity is unavailable.' };
          }
        }));
      }
      if (enabled.has('metrics') && !hostMetrics) {
        tasks.push(client.loadMetrics(id).then(value => {
          if (active) { metrics = untrack(() => mergeMetrics(metrics, value)); metricsFailure = null; metricsEmpty = false; }
        }).catch(error => {
          if (!active || denyAuthority(error)) return;
          if (isMissingArtifact(error)) {
            metricsEmpty = true;
            metricsFailure = null;
          } else {
            metricsFailure = error instanceof Error ? error.message : 'Metrics are unavailable.';
          }
        }));
      }
      if (enabled.has('screengraph')) {
        const loadGraph = client.loadScreengraph?.bind(client), loadMap = client.loadAppMap?.bind(client);
        if (!loadGraph) { screengraph = null; appMap = null; }
        else {
          tasks.push(loadGraph(id).then(value => {
            if (!active) return Promise.resolve();
            screengraph = value;
            if (!value || value.screens.length === 0 || !loadMap) { appMap = null; return Promise.resolve(); }
            return loadMap(id).then(view => { if (active) appMap = view; })
              .catch(error => { if (active) { appMap = null; appMapFailure = error instanceof Error ? error.message : 'The app map is unavailable.'; } });
          }).catch(error => {
            if (active) screengraphFailure = error instanceof Error ? error.message : 'The screengraph is unavailable.';
          }));
        }
      }
      await Promise.all(tasks);
    };
    if (client.accessMode === 'history-only') failAll('Captured diagnostics are unavailable in this environment.');
    else if (final) void finalize();
    else if (client.readActivity && (started || enabled.has('console') || enabled.has('network') || (enabled.has('metrics') && !hostMetrics))) void poll();
    return () => { active = false; clearTimeout(timer); };
  });

  async function openPanel(id: Panel) {
    panel = id;
    const requestId = ++screengraphOpenRequest;
    if (id !== 'screengraph') {
      screengraphComponentError = null;
      return;
    }
    if (!runs.loadScreengraph) return;
    const component = await ensureScreengraphComponent();
    if (!component || destroyed || requestId !== screengraphOpenRequest || visiblePanel !== 'screengraph' || !runs.loadScreengraph) return;
    await tick();
    if (destroyed || requestId !== screengraphOpenRequest || visiblePanel !== 'screengraph' || !runs.loadScreengraph) return;
    await screengraphView?.open();
  }
  function keyboard(event: KeyboardEvent, current: Panel) {
    const ids = panels.map(item => item.id);
    const index = ids.indexOf(current);
    const next = event.key === 'Home' ? ids[0] : event.key === 'End' ? ids.at(-1) : event.key === 'ArrowRight' ? ids[(index + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(index - 1 + ids.length) % ids.length] : undefined;
    if (next) {
      event.preventDefault();
      screengraphOpenRequest += 1;
      screengraphComponentError = null;
      panel = next;
      document.getElementById(`browser-evidence-tab-${next}`)?.focus();
    }
  }
</script>
<section class="run-evidence" aria-label="Run diagnostic evidence" data-qa-evidence-panel={visiblePanel} data-qa-evidence-state={panelState}>
  <div class="browser-media__tabs" role="tablist" aria-label="Browser evidence">
    {#each panels as item (item.id)}
      <button id="browser-evidence-tab-{item.id}" role="tab" aria-label={item.label} aria-describedby={item.id === 'console' || item.id === 'network' || (item.id === 'screengraph' && runs.loadScreengraph) ? `browser-evidence-count-${item.id}` : undefined} aria-controls="browser-evidence-panel-{item.id}" aria-selected={visiblePanel === item.id} tabindex={visiblePanel === item.id ? 0 : -1} onclick={() => openPanel(item.id)} onkeydown={event => keyboard(event, item.id)}>
        {item.label}
        {#if item.id === 'console' || item.id === 'network'}<span class="browser-tab-count" aria-hidden="true">{debuggerRecords[item.id] ? item.id === 'network' ? networkRows.length : (debuggerRecords[item.id]?.length ?? 0) : debuggerFailures[item.id] ? '!' : '—'}</span>
        {:else if item.id === 'screengraph' && runs.loadScreengraph}<span class="browser-tab-count" aria-hidden="true">{screengraph ? screengraph.screens.length : screengraphFailure ? '!' : '—'}</span>{/if}
      </button>
    {/each}
  </div>
  {#each panels as item (item.id)}
    {#if item.id === 'console' || item.id === 'network'}
      <span class="visually-hidden" id="browser-evidence-count-{item.id}">{debuggerRecords[item.id] ? `${item.id === 'network' ? networkRows.length : (debuggerRecords[item.id]?.length ?? 0)} captured ${item.id === 'network' ? 'requests' : 'events'}` : debuggerFailures[item.id] ? 'Evidence unavailable' : 'Count not yet available'}</span>
    {:else if item.id === 'screengraph' && runs.loadScreengraph}
      <span class="visually-hidden" id="browser-evidence-count-screengraph">{screengraph ? `${screengraph.screens.length} ${screengraph.screens.length === 1 ? 'screen' : 'screens'} mapped` : screengraphFailure ? 'Screengraph unavailable' : screengraph === null ? 'No screengraph' : 'Count not yet available'}</span>
    {/if}
  {/each}
  {#each panels as item (item.id)}
    <div id="browser-evidence-panel-{item.id}" role="tabpanel" aria-labelledby="browser-evidence-tab-{item.id}" hidden={visiblePanel !== item.id} tabindex={visiblePanel === item.id ? 0 : -1}>
      {#if visiblePanel === item.id}
        {#if !terminal && updatesPaused && item.id !== 'screengraph'}<p role="status">Updates interrupted. Reconnecting…</p>{/if}
        {#if item.id === 'screengraph'}
          {#if runs.loadScreengraph}
            {#if RunScreengraphComponent}
              {#key runId}<RunScreengraphComponent bind:this={screengraphView} {runs} {runId} {events} {terminal} {viewport} planSteps={planSteps ?? []} {selectedStepId} {onSelect} graph={screengraph} graphFailure={screengraphFailure} {appMap} {appMapFailure} onRetry={() => { evidenceRetry += 1; }} />{/key}
            {:else if screengraphComponentError}
              <div class="evidence-notice-wrap">
                <RunDiagnosticNotice
                  tone="error"
                  code="SCREENGRAPH_UNAVAILABLE"
                  title="Could not load Screengraph"
                  detail={screengraphComponentError}
                  actionLabel="Retry"
                  onAction={() => { void ensureScreengraphComponent(); }}
                />
              </div>
            {:else}
              <p role="status">Loading the screengraph…</p>
            {/if}
          {:else}
            <RunScreenshots {planSteps} {runs} {runId} {events} {terminal} {viewport} title="Screengraph" graph {selectedStepId} {onSelect} />
          {/if}
        {:else if panelFailure}
          <div class="evidence-notice-wrap">
            <RunDiagnosticNotice
              tone={authorityFailure ? 'warning' : 'error'}
              code={authorityFailure ? 'UNAUTHORIZED' : 'EVIDENCE_LOAD_FAILED'}
              title={`Could not load ${item.label.toLowerCase()} evidence`}
              detail={panelFailure}
              actionLabel="Retry evidence"
              onAction={() => { evidenceRetry += 1; }}
            />
          </div>
        {:else if item.id === 'metrics'}
          {#if suppliedMetrics?.length}<dl class="browser-metrics">{#each suppliedMetrics as metric, index (index)}<div><dt>{metric.label}</dt><dd>{metric.value}</dd></div>{/each}</dl>
          {:else if hasProviderCredits && metrics}<dl class="browser-metrics"><div><dt>Total credits</dt><dd>{metrics.creditsUsed ?? 'Not reported'}</dd></div><div><dt>Browser time</dt><dd>{metrics.browserTimeCreditsUsed ?? 'Not reported'}</dd></div><div><dt>Proxy data</dt><dd>{metrics.proxyDataCreditsUsed ?? 'Not reported'}</dd></div></dl>
          {:else if effectiveFallbackMetrics.length > 0 && (metrics !== null || metricsEmpty || terminal || !activitySupported)}<dl class="browser-metrics">{#each effectiveFallbackMetrics as metric, index (index)}<div><dt>{metric.label}</dt><dd>{metric.value}</dd></div>{/each}</dl>
          {:else if metricsEmpty}<div class="evidence-notice-wrap"><RunDiagnosticNotice tone="empty" title="No browser metrics recorded" detail="This Run did not report provider credit usage." /></div>
          {:else if !terminal && !activitySupported}<div class="evidence-empty"><strong>{awaitingFinalResult ? 'Final evidence pending' : 'Live activity unavailable'}</strong><p>{awaitingFinalResult ? 'The browser stopped before a final Run result was recorded.' : 'Live counts are not reported. Finalized evidence can be read after the Run finishes.'}</p></div>
          {:else}<p role="status">Loading trusted metrics evidence…</p>{/if}
        {:else if records === null}
          {#if !terminal && !activitySupported}<div class="evidence-empty"><strong>{awaitingFinalResult ? 'Final evidence pending' : 'Live activity unavailable'}</strong><p>{awaitingFinalResult ? 'The browser stopped before a final Run result was recorded.' : 'Live counts are not reported. Finalized evidence can be read after the Run finishes.'}</p></div>
          {:else}<p role="status">{terminal ? `Loading trusted ${item.label.toLowerCase()} evidence…` : 'Waiting for browser activity…'}</p>{/if}
        {:else if item.id === 'network'}<NetworkPanel rows={networkRows} live={!terminal} />
        {:else}<ConsolePanel {records} live={!terminal} />{/if}
      {/if}
    </div>
  {/each}
</section>
<style>
  .run-evidence { height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--surface-raised); }
  .browser-media__tabs { flex-shrink: 0; display: flex; flex-wrap: wrap; margin: 0; padding: 0 8px; border-bottom: 1px solid var(--line-soft); background: var(--paper-soft); }
  .browser-media__tabs button { display: inline-flex; align-items: center; gap: 5px; min-height: 40px; padding: 8px 10px; font: 600 12px var(--font-mono); background: transparent; color: var(--muted); text-transform: uppercase; }
  .browser-media__tabs button[aria-selected='true'] { color: var(--ink); background: var(--surface-raised); }
  .browser-tab-count { font-size: 10px; font-weight: 400; }
  [role='tabpanel']:not([hidden]) { flex: 1; min-height: 0; overflow: auto; padding: 0 12px 12px; }
  [role='tabpanel'] > p { color: var(--muted); font-size: 12px; line-height: 1.6; }
  .evidence-notice-wrap { padding-top: 12px; }
  @media (max-width: 900px) { .run-evidence { height: 364px; min-height: 364px; max-height: 364px; } .browser-media__tabs { padding: 0; flex-wrap: nowrap; } .browser-media__tabs button { flex: 1; min-width: 0; min-height: 44px; padding-inline: 6px; font-size: 11px; } [role='tabpanel']:not([hidden]) { flex: 1; height: 320px; min-height: 0; max-height: 320px; overflow: auto; } }
</style>
