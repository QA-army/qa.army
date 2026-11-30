<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type TestVersion, type WorkspaceView } from '../lib/api';
  import { formatDuration, formatTime, isTerminal, runDuration, runLabel, shortDigest, type Label } from '../lib/model';
  import { RunFollower, type Connection } from '../lib/run-follower.svelte';
  import { follow, router, workspaceHref } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';
  import RunSteps from '../run/RunSteps.svelte';
  import RunEvidence from '../run/RunEvidence.svelte';
  import RunMedia from '../run/RunMedia.svelte';
  import RunReceipt from '../run/RunReceipt.svelte';
  import RunEvents from '../run/RunEvents.svelte';
  import RunLogs from '../run/RunLogs.svelte';
  import RunOverlay from '../run/RunOverlay.svelte';
  import RunSummary from '../run/RunSummary.svelte';

  let { runId }: { runId: string } = $props();

  // App keys this page by runId, so a different Run always mounts a fresh follower.
  // svelte-ignore state_referenced_locally
  const follower = new RunFollower(runId);
  let heading = $state<HTMLElement | null>(null);
  let now = $state(Date.now());
  let selectedEvidence = $state<string | null>(null);
  let context = $state<{ view: WorkspaceView | null; test: TestVersion | null; groupId: string | null; problem: string | null }>({ view: null, test: null, groupId: null, problem: null });
  let cancel = $state<{ state: 'idle' | 'sending' | 'sent'; error: string | null }>({ state: 'idle', error: null });
  const clock = setInterval(() => { now = Date.now(); }, 1_000);

  onMount(() => { follower.start(); });
  onDestroy(() => { follower.stop(); clearInterval(clock); });

  // Replacing the loading or error heading can leave keyboard focus on the body.
  $effect(() => {
    if (heading && document.activeElement === document.body) heading.focus();
  });

  const run = $derived(follower.run);
  const location = $derived(follower.location);

  // Read the Test definition and Project names for context. Their failure never hides the Run.
  let contextFor = '';
  $effect(() => {
    if (!run) return;
    const key = `${run.workspaceId}/${run.projectId}/${run.admission.testId}@${run.admission.testRevision}`;
    if (key === contextFor) return;
    contextFor = key;
    const { workspaceId, projectId } = run;
    const { testId, testRevision } = run.admission;
    Promise.allSettled([api.getWorkspace(workspaceId), api.listTests(workspaceId, projectId), api.listTestGroups(workspaceId, projectId)]).then(([view, tests, groups]) => {
      const test = tests.status === 'fulfilled' ? tests.value.find((item) => item.id === testId && item.revision === testRevision) ?? null : null;
      const problem = tests.status === 'rejected' ? describeFailure(tests.reason, 'the saved Test').title
        : test ? null : `Saved Test ${testId} revision ${testRevision} is not listed for this Project.`;
      if (contextFor !== key) return;
      const groupId = groups.status === 'fulfilled' ? groups.value.find(group => group.testIds.includes(testId))?.id ?? null : null;
      context = { groupId, view: view.status === 'fulfilled' ? view.value : null, test, problem };
    });
  });

  const project = $derived(run && context.view ? context.view.projects.find((item) => item.id === run.projectId) ?? null : null);
  const title = $derived(context.test?.name ?? run?.admission.testId ?? 'Run');
  const terminal = $derived(run ? isTerminal(run.state) : false);
  const cancelRequested = $derived(cancel.state === 'sent' || follower.events.some((event) => event.type === 'cancel_requested'));

  $effect(() => { document.title = `${title}${run ? ` · ${runLabel(run.state).text}` : ''} · QA.army`; });

  const connectionLabel = (value: Connection): Label => ({
    connecting: { text: 'Connecting', tone: 'progress' },
    live: { text: 'Following', tone: 'progress' },
    reconnecting: { text: 'Reconnecting', tone: 'warning' },
    settled: { text: 'Up to date', tone: 'neutral' },
    stopped: { text: 'Stopped', tone: 'neutral' },
  } as const)[value];

  // Two independent resizable splits, both in percent:
  // columns = left column (transcript, summary, receipt) share of the workbench width;
  // rows = media share of the right column height (media above evidence and diagnostics).
  type Axis = 'columns' | 'rows';
  const SPLITS = {
    columns: { initial: 45, min: 25, max: 65 },
    rows: { initial: 55, min: 30, max: 85 },
  } as const;
  let split = $state<Record<Axis, number>>({ columns: SPLITS.columns.initial, rows: SPLITS.rows.initial });
  let layout = $state<HTMLElement | null>(null);
  let dragging = $state<Axis | null>(null);
  const clamp = (axis: Axis, value: number) => Math.round(Math.min(SPLITS[axis].max, Math.max(SPLITS[axis].min, value)));

  function onDividerDown(axis: Axis, event: PointerEvent) {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    target.focus();
    dragging = axis;
  }

  function onDividerMove(axis: Axis, event: PointerEvent) {
    // The right column's rows span the full layout height, so both axes measure the layout box.
    if (dragging !== axis || !layout) return;
    const rect = layout.getBoundingClientRect();
    const size = axis === 'columns' ? rect.width : rect.height;
    const offset = axis === 'columns' ? event.clientX - rect.left : event.clientY - rect.top;
    if (size > 0) split[axis] = clamp(axis, (offset / size) * 100);
  }

  function onDividerUp(event: PointerEvent) {
    if (!dragging) return;
    dragging = null;
    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
  }

  // Arrow keys follow the divider's motion: Left/Up shrink the first pane, Right/Down grow it.
  function onDividerKey(axis: Axis, event: KeyboardEvent) {
    const step = event.shiftKey ? 10 : 2;
    const value = split[axis];
    const next = ({
      ArrowLeft: value - step,
      ArrowUp: value - step,
      ArrowRight: value + step,
      ArrowDown: value + step,
      Home: SPLITS[axis].min,
      End: SPLITS[axis].max,
      Enter: SPLITS[axis].initial,
    } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    split[axis] = clamp(axis, next);
  }

  type Panel = 'evidence' | 'logs' | 'events';
  const panels: readonly { id: Panel; label: string }[] = [
    { id: 'evidence', label: 'Evidence' }, { id: 'logs', label: 'Logs' }, { id: 'events', label: 'Events' },
  ];
  let panel = $state<Panel>('evidence');
  function panelKey(event: KeyboardEvent, index: number) {
    const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? panels.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = panels[(next + panels.length) % panels.length]!;
    panel = target.id;
    document.getElementById(`run-panel-tab-${target.id}`)?.focus();
  }
  function selectEvidence(id: string) {
    selectedEvidence = id;
    panel = 'evidence';
    document.getElementById('run-evidence')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // Seeking needs a finalized replay this page can play now; older Runs carry no offsets and never seek.
  let seek = $state<{ ms: number; version: number } | null>(null);
  const canSeek = $derived(Boolean(run && terminal && run.replayState === 'ready' && run.replay?.url && !(run.replay.expiresAt && Date.parse(run.replay.expiresAt) <= now)));
  function seekReplay(ms: number) { seek = { ms, version: (seek?.version ?? 0) + 1 }; }
  const duration = $derived(run ? runDuration(run, follower.events, now) : null);
  const closeHref = $derived(run ? workspaceHref(run.workspaceId, run.projectId, run.admission.testId, 'overview', context.groupId) : workspaceHref());
  // Closing returns to the Test in its Workspace and leaves the Run executing.
  function close() { router.go(closeHref); }

  async function requestCancel() {
    if (!location || cancel.state === 'sending') return;
    cancel = { state: 'sending', error: null };
    try {
      await api.requestCancellation(location);
      cancel = { state: 'sent', error: null };
      follower.refresh();
    } catch (error) {
      const failure = describeFailure(error, 'cancellation');
      cancel = { state: 'idle', error: `${failure.title} ${failure.detail}` };
    }
  }
</script>

<RunOverlay title={`${title} · Run`} onClose={close}>
<main id="main" class="run" aria-labelledby="run-title">
  {#if follower.failure}
    <h1 id="run-title" tabindex="-1" bind:this={heading} class="mono small">Run {runId}</h1>
    <Notice kind={follower.failure.kind} title={follower.failure.title} detail={follower.failure.detail} onRetry={() => follower.start()}>
      <a class="button" href={workspaceHref()} onclick={follow}>Open Workspace</a>
    </Notice>
  {:else if !run || !location}
    <h1 id="run-title" tabindex="-1" bind:this={heading} class="visually-hidden">Run {runId}</h1>
    <Notice kind="loading" title="Resolving this Run…" detail={`Locating ${runId} in a Workspace you can read.`} />
  {:else}
    <header class="head">
      <div class="head__identity">
        <span class="dot dot--{runLabel(run.state).tone}" aria-hidden="true"></span>
        <div>
          <h1 id="run-title" tabindex="-1" bind:this={heading}>{title}</h1>
          <p class="mono muted"><time datetime={run.createdAt}>{formatTime(run.createdAt)}</time> · Test revision {run.admission.testRevision} · attempt {run.attemptId} · candidate {shortDigest(run.admission.candidate.revision, 12)} · {run.admission.engine.adapter.name} {run.admission.engine.adapter.target}</p>
          <nav class="crumbs" aria-label="Breadcrumb">
            <ol>
              <li><a href={workspaceHref(run.workspaceId)} onclick={follow}>{context.view?.workspace.name ?? run.workspaceId}</a></li>
              <li><a href={workspaceHref(run.workspaceId, run.projectId)} onclick={follow}>{project?.name ?? run.projectId}</a></li>
              <li><a href={closeHref} onclick={follow}>{title}</a></li>
              <li aria-current="page" class="mono">{run.runId}</li>
            </ol>
          </nav>
          {#if context.problem}<p class="small muted">{context.problem} Step URLs come from the Run record only.</p>{/if}
        </div>
      </div>
      <div class="head__actions">
        <span role="status" aria-live="polite"><StatusBadge size="sm" label={connectionLabel(follower.connection)} prefix="Updates" /></span>
        <StatusBadge label={runLabel(run.state)} prefix="Run verdict" />
        {#if duration !== null}<strong class="duration" class:duration--live={!terminal} title="Wall time, including queue and setup">{formatDuration(duration)}</strong>{/if}
        {#if !terminal}
          <button class="button button--danger" type="button" onclick={requestCancel} disabled={cancel.state === 'sending' || cancelRequested}>
            {cancel.state === 'sending' ? 'Requesting…' : cancelRequested ? 'Cancellation requested' : 'Stop Run'}
          </button>
        {/if}
        <button class="button button--quiet" type="button" onclick={() => follower.refresh()}>Refresh</button>
      </div>
    </header>
    {#if cancel.error}<p class="banner banner--error" role="alert">{cancel.error}</p>{/if}
    {#if cancelRequested && !terminal}<p class="banner" role="status">Cancellation was requested. The Run stays {runLabel(run.state).text.toLowerCase()} until the worker confirms it; a verdict recorded first is kept.</p>{/if}
    {#if follower.warning}<p class="banner banner--warning" role="status">{follower.warning}</p>{/if}

    <!-- DOM order is the narrow reading order: replay, transcript and summary, then evidence, logs
         and events. On desktop the grid places the transcript across every row, so it and the right
         column (replay | row divider | diagnostics) size and scroll independently. -->
    <div
      class="layout"
      class:layout--dragging-columns={dragging === 'columns'}
      class:layout--dragging-rows={dragging === 'rows'}
      bind:this={layout}
      style:--columns={`minmax(0, ${split.columns}fr) 16px minmax(0, ${100 - split.columns}fr)`}
      style:--rows={`minmax(0, ${split.rows}fr) 16px minmax(0, ${100 - split.rows}fr)`}
    >
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="pane pane--media" class:replay-first={terminal && run.replayState === 'ready' && run.replay && !run.live} id="run-media" role="region" aria-label="Live View and replay" tabindex="0">
        <RunMedia {run} {now} {seek} />
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div class="pane pane--left" id="run-left" role="region" aria-label="Transcript, summary and receipt" tabindex="0">
        <RunSteps {run} test={context.test} origin={project?.origin ?? null} durationMs={duration} {selectedEvidence} onSelectEvidence={selectEvidence} onSeek={canSeek ? seekReplay : null} />
        <RunSummary {run} {now} durationMs={duration} {selectedEvidence} onSelectEvidence={selectEvidence}>
          <RunReceipt {run} {location} />
        </RunSummary>
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="divider divider--columns"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-controls="run-left run-media run-evidence"
        aria-label="Resize transcript column and media column"
        aria-valuemin={SPLITS.columns.min}
        aria-valuemax={SPLITS.columns.max}
        aria-valuenow={split.columns}
        aria-valuetext={`Transcript column ${split.columns}%, media column ${100 - split.columns}%`}
        title="Drag, or use Left and Right arrow keys, to resize. Enter resets."
        onkeydown={(event) => onDividerKey('columns', event)}
        onpointerdown={(event) => onDividerDown('columns', event)}
        onpointermove={(event) => onDividerMove('columns', event)}
        onpointerup={onDividerUp}
        onpointercancel={onDividerUp}
        ondblclick={() => { split.columns = SPLITS.columns.initial; }}
      ></div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="divider divider--rows"
        role="separator"
        tabindex="0"
        aria-orientation="horizontal"
        aria-controls="run-media run-evidence"
        aria-label="Resize media and evidence"
        aria-valuemin={SPLITS.rows.min}
        aria-valuemax={SPLITS.rows.max}
        aria-valuenow={split.rows}
        aria-valuetext={`Media ${split.rows}%, evidence and diagnostics ${100 - split.rows}%`}
        title="Drag, or use Up and Down arrow keys, to resize. Enter resets."
        onkeydown={(event) => onDividerKey('rows', event)}
        onpointerdown={(event) => onDividerDown('rows', event)}
        onpointermove={(event) => onDividerMove('rows', event)}
        onpointerup={onDividerUp}
        onpointercancel={onDividerUp}
        ondblclick={() => { split.rows = SPLITS.rows.initial; }}
      ></div>
      <div class="pane pane--evidence" id="run-evidence" role="region" aria-label="Evidence, logs and events">
        <div class="tabs" role="tablist" aria-label="Run diagnostics">
          {#each panels as item, index (item.id)}
            <button id="run-panel-tab-{item.id}" type="button" role="tab" aria-selected={panel === item.id} aria-controls="run-panel-{item.id}" tabindex={panel === item.id ? 0 : -1} onclick={() => { panel = item.id; }} onkeydown={(event) => panelKey(event, index)}>
              {item.label}<span class="tabs__count">{item.id === 'evidence' ? run.evidence.length : item.id === 'events' ? follower.events.length : ''}</span>
            </button>
          {/each}
        </div>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="tabpanel" id="run-panel-{panel}" role="tabpanel" aria-labelledby="run-panel-tab-{panel}" tabindex="0">
          {#if panel === 'evidence'}<RunEvidence {run} selected={selectedEvidence} onSelect={(id) => { selectedEvidence = id; }} />
          {:else if panel === 'logs'}<RunLogs {run} />
          {:else}<RunEvents events={follower.events} lastSequence={run.lastSequence} />{/if}
        </div>
      </div>
    </div>
  {/if}
</main>
</RunOverlay>

<style>
  /* The workbench fills the Run surface; the layout takes the height under the header. */
  .run { display: flex; flex-direction: column; gap: 12px; box-sizing: border-box; height: 100%; padding: 16px 24px; }
  .run > :global(*) { flex: none; }
  .small { font-size: 13px; }
  .crumbs ol { display: flex; flex-wrap: wrap; gap: 4px 8px; margin: 0; padding: 0; list-style: none; font-size: 13px; }
  .crumbs li + li::before { content: '/'; margin-right: 8px; color: var(--muted); }
  .crumbs a { color: var(--muted); }
  .crumbs a:hover { color: var(--ink); }
  .crumbs [aria-current] { color: var(--ink); font-size: 12px; }
  .head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 24px; padding: 0 56px 12px 0; border-bottom: 1px solid var(--line-soft); }
  .head__identity { display: grid; grid-template-columns: 10px minmax(0, 1fr); align-items: start; gap: 12px; min-width: 0; flex: 1 1 420px; }
  .head__identity > div { display: grid; gap: 4px; min-width: 0; }
  .head__identity h1 { font-size: 22px; overflow-wrap: anywhere; }
  .dot { width: 10px; height: 10px; margin-top: 8px; background: var(--muted); }
  .dot--success { background: var(--success); }
  .dot--error { background: var(--error); }
  .dot--progress { background: var(--progress); }
  .dot--warning { background: var(--warning); }
  .head__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .duration { color: var(--ink); font: 600 14px / 1 var(--font-mono); }
  .duration--live { color: var(--success); }
  .banner { padding: 10px 14px; background: var(--progress-surface); color: var(--progress-ink); font-size: 14px; }
  .banner--warning { background: var(--warning-surface); color: var(--warning); }
  .banner--error { background: var(--error-surface); color: var(--error); }
  /* Left column: transcript, summary, receipt in one pane spanning every row.
     Right column: media | row divider | evidence and diagnostics. Each pane scrolls on its own,
     so neither column's height leaves a dead band in the other. The min-height keeps panes usable
     on short windows; the page scrolls instead of crushing them. */
  .run > .layout {
    flex: 1 1 0;
    min-height: 480px;
    display: grid;
    grid-template-columns: var(--columns, minmax(0, 45fr) 16px minmax(0, 55fr));
    grid-template-rows: var(--rows, minmax(0, 55fr) 16px minmax(0, 45fr));
    grid-template-areas: "left cols media" "left cols rows" "left cols evidence";
  }
  .layout--dragging-columns { cursor: col-resize; user-select: none; }
  .layout--dragging-rows { cursor: row-resize; user-select: none; }
  .pane { display: grid; align-content: start; gap: 16px; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }
  .pane:focus-visible { outline-offset: -2px; }
  .pane--left { grid-area: left; }
  .pane--media { grid-area: media; }
  .pane--evidence { grid-area: evidence; display: flex; flex-direction: column; gap: 0; border: 1px solid var(--line-soft); background: var(--surface-raised); }
  .pane--left { gap: 0; border: 1px solid var(--line-soft); background: var(--surface-raised); }
  .pane--left > :global(.panel) { border-width: 1px 0 0; }
  .tabs { position: sticky; top: 0; z-index: 1; display: flex; gap: 0; border-bottom: 1px solid var(--line-soft); background: var(--surface-raised); }
  .tabs button { min-height: 40px; padding: 8px 14px; border: 0; box-shadow: inset 0 -2px 0 transparent; background: transparent; color: var(--muted); font: 600 11px / 1.4 var(--font-mono); letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; }
  .tabs button[aria-selected='true'] { color: var(--ink); box-shadow: inset 0 -2px 0 var(--primary); }
  .tabs button:hover { color: var(--ink); }
  .tabs__count { margin-left: 6px; color: var(--muted); }
  .tabpanel { min-height: 0; }
  .tabpanel > :global(.panel) { border: 0; }
  .divider { position: relative; touch-action: none; }
  .divider::before, .divider::after { content: ''; position: absolute; background: var(--line-soft); }
  .divider--columns { grid-area: cols; cursor: col-resize; }
  .divider--columns::before { top: 0; bottom: 0; left: 7px; width: 2px; }
  .divider--columns::after { top: 50%; left: 4px; width: 8px; height: 32px; margin-top: -16px; }
  .divider--rows { grid-area: rows; cursor: row-resize; }
  .divider--rows::before { left: 0; right: 0; top: 7px; height: 2px; }
  .divider--rows::after { left: 50%; top: 4px; width: 32px; height: 8px; margin-left: -16px; }
  .divider:hover::before, .divider:hover::after,
  .divider:focus-visible::before, .divider:focus-visible::after,
  .layout--dragging-columns .divider--columns::before, .layout--dragging-columns .divider--columns::after,
  .layout--dragging-rows .divider--rows::before, .layout--dragging-rows .divider--rows::after { background: var(--focus); }
  .divider:focus-visible { outline-offset: 0; }
  .replay-first :global(.media__part[aria-labelledby="replay-heading"]) { order: -1; }
  @media (min-width: 901px) {
    .pane--media { container-type: size; }
    .pane--media :global(video) { max-height: clamp(110px, calc(100cqh - 9rem), 60vh); }
  }
  @media (max-width: 900px) {
    /* Compact: page flow in DOM order (media, transcript, summary and receipt, evidence and diagnostics). */
    .run { height: auto; padding: 12px 16px 48px; }
    .head { padding-right: 48px; }
    .tabs button { min-height: 44px; }
    .head { align-items: start; }
    .run > .layout { display: grid; flex: none; grid-template-columns: minmax(0, 1fr); grid-template-rows: none; grid-template-areas: none; gap: 16px; min-height: 0; }
    .pane { grid-area: auto; overflow: visible; scrollbar-gutter: auto; }
    .divider { display: none; }
  }
</style>
