<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type TestVersion, type WorkspaceView } from '../lib/api';
  import { isTerminal } from '../lib/model';
  import { RunFollower, type Connection } from '../lib/run-follower.svelte';
  import { follow, router, runHref, workspaceHref } from '../lib/router.svelte';
  import RunDetail from '../run-page/run/RunDetail.svelte';
  import RunReceipt from '../run/RunReceipt.svelte';
  import RunDisclosure from '../components/RunDisclosure.svelte';
  import { createLocalRunClient, localPageState, localRunMetrics } from '../run-page/local-run';
  import type { RunConnection } from '../run-page/run/model';

  let { runId }: { runId: string } = $props();

  // App keys this page by runId, so a different Run always mounts a fresh follower.
  // svelte-ignore state_referenced_locally
  const follower = new RunFollower(runId);
  let now = $state(Date.now());
  let context = $state<{ view: WorkspaceView | null; test: TestVersion | null; groupId: string | null }>({ view: null, test: null, groupId: null });
  const clock = setInterval(() => { now = Date.now(); }, 1_000);
  onMount(() => { follower.start(); });
  onDestroy(() => { follower.stop(); clearInterval(clock); });

  const run = $derived(follower.run);
  const location = $derived(follower.location);
  const client = createLocalRunClient(() => follower.run);

  // The Test name and Project names are context. Their failure never hides the Run.
  let contextFor = '';
  $effect(() => {
    if (!run) return;
    const key = `${run.workspaceId}/${run.projectId}/${run.admission.testId}@${run.admission.testRevision}`;
    if (key === contextFor) return;
    contextFor = key;
    const { workspaceId, projectId } = run;
    const { testId, testRevision } = run.admission;
    Promise.allSettled([api.getWorkspace(workspaceId), api.listTests(workspaceId, projectId), api.listTestGroups(workspaceId, projectId)]).then(([view, tests, groups]) => {
      if (contextFor !== key) return;
      const test = tests.status === 'fulfilled' ? tests.value.find((item) => item.id === testId && item.revision === testRevision) ?? null : null;
      const groupId = groups.status === 'fulfilled' ? groups.value.find(group => group.testIds.includes(testId))?.id ?? null : null;
      context = { groupId, view: view.status === 'fulfilled' ? view.value : null, test };
    });
  });

  const connection = $derived(({ connecting: 'refreshing', live: 'connected', reconnecting: 'reconnecting', settled: 'connected', stopped: 'connected' } as Record<Connection, RunConnection>)[follower.connection]);
  // The local follower re-reads the Run each poll; the clock only advances the live header.
  const projected = $derived(localPageState(run, follower.events, run && !isTerminal(run.state) ? now : 0, connection, follower.warning));
  const page = $derived(follower.failure
    ? { kind: 'error' as const, forbidden: follower.failure.kind === 'denied', message: `${follower.failure.title} ${follower.failure.detail}`, connection, warning: null, run: null, events: [] }
    : projected.page);
  const test = $derived(projected.test ? { ...projected.test, name: context.test?.name ?? projected.test.name } : null);
  const project = $derived(run && context.view ? context.view.projects.find((item) => item.id === run.projectId) ?? null : null);
  const closeHref = $derived(run ? workspaceHref(run.workspaceId, run.projectId, run.admission.testId, 'overview', context.groupId) : workspaceHref());
  const shareUrl = $derived(typeof window === 'undefined' ? null : window.location.href);
  const metrics = $derived(run ? localRunMetrics(run) : undefined);

  const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;
  // Pinned is not used: only a recorded supply says what the worker received.
  const memoryStatus = $derived.by(() => {
    if (!run?.suppliedMemory) return `${run?.admission.memoryRevisions.length ?? 0} pinned · use not recorded`;
    const skills = run.suppliedMemory.filter((item) => item.kind === 'hermes_skill').length;
    const facts = run.suppliedMemory.length - skills;
    return [facts || !skills ? count(facts, 'fact') : '', skills ? count(skills, 'skill') : ''].filter(Boolean).join(' · ');
  });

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

<RunDetail {page} {test} {client} {shareUrl} productName="QA.army" themeStorageKey="qa-army-ui-theme"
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
      {#if run.admission.memoryRevisions.length}
        <RunDisclosure title={run.suppliedMemory ? 'Memory used' : 'Project Memory'}>
          {#snippet status()}{memoryStatus}{/snippet}
          <div class="memory-supply">
            {#if run.suppliedMemory}
              {#each run.suppliedMemory as fact (`${fact.id}@${fact.revision}`)}
                <p class="memory-fact"><span class="mono">{fact.kind === 'hermes_skill' ? 'Hermes skill · ' : ''}{fact.id} · revision {fact.revision}</span><span>{fact.text}</span></p>
              {/each}
              <p class="small muted">Supplied to this Run’s worker</p>
            {:else}
              {#each run.admission.memoryRevisions as pin (`${pin.id}@${pin.revision}`)}
                <p class="mono">{pin.id} · revision {pin.revision}</p>
              {/each}
              <p class="small muted">Pinned at admission. Worker supply has not been recorded.</p>
            {/if}
          </div>
        </RunDisclosure>
      {/if}
      {#if location}<RunReceipt {run} {location} />{/if}
    {/if}
  {/snippet}
</RunDetail>

<style>
  .crumbs a { color: inherit; }
  .memory-supply { display: grid; gap: 8px; font-size: 12px; }
  .memory-supply p { margin: 0; overflow-wrap: anywhere; }
  .memory-fact { display: grid; gap: 4px; font-size: 13px; }
</style>
