<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type TestVersion, type WorkspaceView } from '../lib/api';
  import { isTerminal } from '../lib/model';
  import { RunFollower, type Connection } from '../lib/run-follower.svelte';
  import { follow, router, runHref, workspaceHref } from '../lib/router.svelte';
  import RunDetail from '../run-page/run/RunDetail.svelte';
  import RunReceipt from '../run/RunReceipt.svelte';
  import RunFacts from '../run/RunFacts.svelte';
  import { createLocalRunClient, localPageState, localRunMetrics } from '../run-page/local-run';
  import type { RunConnection } from '../run-page/run/model';

  let { runId }: { runId: string } = $props();

  // App keys this page by runId, so a different Run always mounts a fresh follower.
  // svelte-ignore state_referenced_locally
  const follower = new RunFollower(runId);
  let liveNow = $state(Date.now());
  let context = $state<{ view: WorkspaceView | null; test: TestVersion | null; groupId: string | null }>({ view: null, test: null, groupId: null });
  let contextController: AbortController | null = null;
  onMount(() => { follower.start(); });
  onDestroy(() => { follower.stop(); contextController?.abort(); });

  const run = $derived(follower.run);
  const location = $derived(follower.location);
  const client = createLocalRunClient(() => follower.run);
  const isLiveClockActive = $derived(Boolean(run && (run.state === 'running' || run.state === 'unknown')));
  const runStartMs = $derived.by(() => {
    if (!run) return null;
    const started = follower.events.find((event) => event.runId === run.runId && event.type === 'started')?.at ?? run.createdAt;
    const parsed = Date.parse(started);
    return Number.isFinite(parsed) ? parsed : null;
  });
  const liveElapsedMs = $derived(isLiveClockActive && runStartMs !== null ? Math.max(0, liveNow - runStartMs) : undefined);

  // Tick elapsed wall time only while a Run is active and the tab is visible, without re-projecting the transcript.
  $effect(() => {
    if (!isLiveClockActive) return;
    let clock: ReturnType<typeof setInterval> | undefined;
    const stopClock = () => {
      if (clock === undefined) return;
      clearInterval(clock);
      clock = undefined;
    };
    const syncClock = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopClock();
        return;
      }
      liveNow = Date.now();
      if (clock === undefined) {
        clock = setInterval(() => { liveNow = Date.now(); }, 1_000);
      }
    };
    syncClock();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', syncClock);
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', syncClock);
      stopClock();
    };
  });

  // The Test name and Project names are context. Their failure never hides the Run.
  let contextFor = '';
  $effect(() => {
    if (!run) return;
    const key = `${run.workspaceId}/${run.projectId}/${run.admission.testId}@${run.admission.testRevision}`;
    if (key === contextFor) return;
    if (contextFor) context = { view: null, test: null, groupId: null };
    contextFor = key;
    contextController?.abort();
    const controller = new AbortController();
    contextController = controller;
    const { workspaceId, projectId } = run;
    const { testId, testRevision } = run.admission;
    const active = () => !controller.signal.aborted && contextFor === key;
    api.getWorkspace(workspaceId, controller.signal).then(
      (view) => { if (active()) context.view = view; },
      () => {},
    );
    api.getTestVersion(workspaceId, projectId, testId, testRevision, controller.signal).then(
      (test) => { if (active()) context.test = test; },
      () => {},
    );
    api.listTestGroups(workspaceId, projectId, controller.signal).then(
      (groups) => { if (active()) context.groupId = groups.find(group => group.testIds.includes(testId))?.id ?? null; },
      () => {},
    );
  });

  const connection = $derived(({ connecting: 'refreshing', live: 'connected', reconnecting: 'reconnecting', settled: 'connected', stopped: 'connected' } as Record<Connection, RunConnection>)[follower.connection]);
  // Re-project only when the Run snapshot, events, connection, or warning actually change.
  const projected = $derived(localPageState(run, follower.events, run && !isTerminal(run.state) ? Date.now() : 0, connection, follower.warning));
  const page = $derived(follower.failure
    ? { kind: 'error' as const, forbidden: follower.failure.kind === 'denied', message: `${follower.failure.title} ${follower.failure.detail}`, connection, warning: null, run: null, events: [] }
    : projected.page);
  const test = $derived(projected.test ? { ...projected.test, name: context.test?.name ?? projected.test.name } : null);
  const project = $derived(run && context.view ? context.view.projects.find((item) => item.id === run.projectId) ?? null : null);
  const closeHref = $derived(run ? workspaceHref(run.workspaceId, run.projectId, run.admission.testId, 'overview', context.groupId) : workspaceHref());
  const shareUrl = $derived(typeof window === 'undefined' ? null : window.location.href);
  const metrics = $derived(run ? localRunMetrics(run) : undefined);

  // Closing returns to the Test in its Workspace and leaves the Run executing.
  function close() { router.go(closeHref); }
  async function cancel() {
    if (!location) return;
    try { await api.requestCancellation(location); }
    catch (error) { const failure = describeFailure(error, 'cancellation'); throw new Error(`${failure.title} ${failure.detail}`); }
  }
  // A rerun admits the same saved Test revision again through the local API.
  async function rerun() {
    if (!run) return;
    const created = await api.submitRun({ ...run.admission, idempotencyKey: `rerun-${run.runId}-${Date.now()}` });
    router.go(runHref(created.runId));
  }
</script>

<RunDetail {page} {test} {client} {shareUrl} {liveElapsedMs} productName="QA.army" themeStorageKey="qa-army-ui-theme"
  hasRecording={run ? run.admission.engine.adapter.capabilities.includes('replay') || run.replayState === 'ready' : true}
  panels={[{ id: 'console', label: 'Console' }, { id: 'network', label: 'Network' }, { id: 'metrics', label: 'Run facts' }]} {metrics}
  onClose={close} onRefresh={() => follower.refresh()} onCancel={location ? cancel : undefined} onRerun={run ? rerun : undefined}>
  {#snippet details()}
    {#if run}
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href={workspaceHref(run.workspaceId)} onclick={follow}>{context.view?.workspace.name ?? run.workspaceId}</a>
        · <a href={workspaceHref(run.workspaceId, run.projectId)} onclick={follow}>{project?.name ?? run.projectId}</a>
        · <a href={closeHref} onclick={follow}>{test?.name ?? run.admission.testId}</a>
        · <span aria-current="page">{run.runId}</span>
      </nav>
    {/if}
  {/snippet}
  {#snippet summaryExtra()}
    {#if run}
      <RunFacts {run} />
      {#if location}<RunReceipt {run} {location} />{/if}
    {/if}
  {/snippet}
</RunDetail>

<style>
  .crumbs a { color: inherit; }
</style>
