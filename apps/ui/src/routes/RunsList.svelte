<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type RunSummary } from '../lib/api';
  import { formatTime, isTerminal, runLabel, shortDigest } from '../lib/model';
  import { follow, runHref, workspaceHref } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';

  const PAGE_SIZE = 50;

  let { workspaceId, projectId, testId, testName, testNames, onRuns, onRefresh }: {
    workspaceId: string; projectId: string; testId: string | null; testName: string | null;
    testNames: ReadonlyMap<string, string>;
    onRuns?: (rows: RunSummary[] | null) => void;
    onRefresh?: () => void;
  } = $props();

  type Load =
    | { state: 'loading' }
    | { state: 'ready'; runs: RunSummary[]; hasMore: boolean; at: Date }
    | { state: 'failed'; failure: ReturnType<typeof describeFailure>; previous: RunSummary[] | null };

  let load = $state<Load>({ state: 'loading' });
  let busy = $state(false);
  let loadingMore = $state(false);
  let moreError = $state<ReturnType<typeof describeFailure> | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let pendingVisiblePoll = false;
  let alive = true;
  let activeFilterKey = '';

  const compareRuns = (a: RunSummary, b: RunSummary) =>
    b.createdAt.localeCompare(a.createdAt) || a.runId.localeCompare(b.runId);

  function mergeRuns(fresh: readonly RunSummary[], existing: readonly RunSummary[]): RunSummary[] {
    const byId = new Map<string, RunSummary>();
    for (const run of existing) byId.set(run.runId, run);
    for (const run of fresh) byId.set(run.runId, run);
    return [...byId.values()].sort(compareRuns);
  }

  function schedulePoll(runs: readonly RunSummary[]) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!alive || !runs.some((run) => !isTerminal(run.state))) {
      pendingVisiblePoll = false;
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      pendingVisiblePoll = true;
      return;
    }
    pendingVisiblePoll = false;
    timer = setTimeout(() => { void refresh({ keepOlder: true }); }, 4_000);
  }

  function handleVisibilityChange() {
    if (!alive || typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (timer) {
        clearTimeout(timer);
        timer = null;
        pendingVisiblePoll = true;
      }
      return;
    }
    if (document.visibilityState === 'visible' && pendingVisiblePoll) {
      pendingVisiblePoll = false;
      void refresh({ keepOlder: true });
    }
  }

  async function refresh(options: { keepOlder?: boolean; manual?: boolean } = {}) {
    if (busy || loadingMore) return;
    busy = true;
    moreError = null;
    if (timer) { clearTimeout(timer); timer = null; }
    if (options.manual) onRefresh?.();
    const myController = new AbortController();
    controller = myController;
    const previous = load.state === 'ready' ? load.runs : load.state === 'failed' ? load.previous : null;
    const priorHasMore = load.state === 'ready' ? load.hasMore : false;
    try {
      const page = await api.listRunSummaries(
        workspaceId,
        projectId,
        { limit: PAGE_SIZE + 1, ...(testId ? { testId } : {}) },
        myController.signal,
      );
      if (!alive || myController.signal.aborted) return;
      const pageHasMore = page.length > PAGE_SIZE;
      const fresh = pageHasMore ? page.slice(0, PAGE_SIZE) : page;
      const keepOlder = Boolean(options.keepOlder && previous && previous.length > PAGE_SIZE);
      const runs = keepOlder ? mergeRuns(fresh, previous!) : fresh;
      const hasMore = keepOlder ? (priorHasMore || pageHasMore) : pageHasMore;
      load = { state: 'ready', runs, hasMore, at: new Date() };
      onRuns?.(runs);
      schedulePoll(runs);
    } catch (error) {
      if (!alive || myController.signal.aborted) return;
      onRuns?.(null);
      load = { state: 'failed', failure: describeFailure(error, 'Runs'), previous };
    } finally {
      if (controller === myController) controller = null;
      busy = false;
    }
  }

  async function loadMore() {
    if (busy || loadingMore || load.state !== 'ready' || !load.hasMore) return;
    const oldest = load.runs.at(-1);
    if (!oldest) return;
    loadingMore = true;
    moreError = null;
    const myController = new AbortController();
    controller = myController;
    try {
      const page = await api.listRunSummaries(
        workspaceId,
        projectId,
        { limit: PAGE_SIZE + 1, before: `${oldest.createdAt}|${oldest.runId}`, ...(testId ? { testId } : {}) },
        myController.signal,
      );
      if (!alive || myController.signal.aborted || load.state !== 'ready') return;
      const hasMore = page.length > PAGE_SIZE;
      const nextSlice = hasMore ? page.slice(0, PAGE_SIZE) : page;
      const runs = mergeRuns(nextSlice, load.runs);
      load = { state: 'ready', runs, hasMore, at: new Date() };
      onRuns?.(runs);
      schedulePoll(runs);
    } catch (error) {
      if (!alive || myController.signal.aborted) return;
      moreError = describeFailure(error, 'older Runs');
    } finally {
      if (controller === myController) controller = null;
      loadingMore = false;
    }
  }

  $effect(() => {
    const key = `${workspaceId}\0${projectId}\0${testId ?? ''}`;
    if (key === activeFilterKey) return;
    activeFilterKey = key;
    if (controller) { controller.abort(); controller = null; }
    if (timer) { clearTimeout(timer); timer = null; }
    busy = false;
    loadingMore = false;
    moreError = null;
    pendingVisiblePoll = false;
    load = { state: 'loading' };
    void refresh({ keepOlder: false });
  });

  onMount(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  onDestroy(() => {
    alive = false;
    if (controller) { controller.abort(); controller = null; }
    if (timer) { clearTimeout(timer); timer = null; }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  const rows = $derived(load.state === 'ready' ? load.runs : []);
  const title = (run: RunSummary) => testNames.get(`${run.testId}@${run.testRevision}`) ?? run.testId;
  const stepCount = (run: RunSummary) =>
    run.totalSteps ? `${run.reportedSteps}/${run.totalSteps} steps reported` : 'No steps reported yet';
</script>

<section class="panel" aria-labelledby="runs-heading">
  <div class="panel__head">
    <div class="runs__title">
      <h3 id="runs-heading">Runs</h3>
      {#if testId}
        <p class="small">Runs of <strong>{testName ?? testId}</strong> · <a href={workspaceHref(workspaceId, projectId)} onclick={follow}>All Runs</a></p>
      {/if}
    </div>
    <div class="runs__actions">
      {#if load.state === 'ready'}<span class="muted small" aria-live="polite">Updated {formatTime(load.at)}</span>{/if}
      <button class="button" type="button" onclick={() => void refresh({ keepOlder: true, manual: true })} disabled={busy || loadingMore}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
  </div>
  <div class="panel__body">
    {#if load.state === 'loading'}
      <Notice kind="loading" title="Loading Runs…" />
    {:else if load.state === 'failed'}
      <Notice kind={load.failure.kind} title={load.failure.title} detail={load.failure.detail} onRetry={() => void refresh({ keepOlder: false, manual: true })}>
        {#if load.previous}<p class="muted small">The list below is not shown because it may be out of date. Retry to read current statuses.</p>{/if}
      </Notice>
    {:else if rows.length === 0}
      <Notice kind="empty" title={testId ? 'No Runs of this Test yet.' : 'No Runs in this Project yet.'} detail="Choose Run Test on a saved Test to start one." />
    {:else}
      <table class="runs">
        <caption class="visually-hidden">Runs, newest first</caption>
        <thead><tr><th scope="col">Status</th><th scope="col">Test</th><th scope="col">Candidate</th><th scope="col">Created</th></tr></thead>
        <tbody>
          {#each rows as run (run.runId)}
            <tr>
              <td class="runs__status"><StatusBadge size="sm" label={runLabel(run.state)} prefix="Run status" /></td>
              <td class="runs__test">
                <a href={runHref(run.runId)} onclick={follow}>{title(run)}</a>
                <span class="mono muted">Revision {run.testRevision}</span>
                <span class="muted small">{stepCount(run)}</span>
              </td>
              <td class="runs__candidate mono" title={run.candidate.revision}>{shortDigest(run.candidate.revision, 10)}</td>
              <td class="runs__time"><time datetime={run.createdAt}>{formatTime(run.createdAt)}</time></td>
            </tr>
          {/each}
        </tbody>
      </table>
      {#if moreError}
        <div class="runs__more-error">
          <Notice kind={moreError.kind} title={moreError.title} detail={moreError.detail} onRetry={loadMore} />
        </div>
      {/if}
      {#if load.hasMore}
        <div class="runs__more">
          <button class="button" type="button" onclick={loadMore} disabled={loadingMore || busy}>
            {loadingMore ? 'Loading more…' : 'Load more'}
          </button>
        </div>
      {/if}
    {/if}
  </div>
</section>

<style>
  .small { font-size: 13px; }
  .runs__title { display: grid; gap: 2px; }
  .runs__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .runs { width: 100%; border-collapse: collapse; font-size: 14px; }
  .runs th { padding: 8px 12px; border-bottom: 1px solid var(--line-soft); background: var(--surface-subtle); color: var(--muted); font: 500 11px / 1.4 var(--font-mono); letter-spacing: 0.08em; text-align: left; text-transform: uppercase; }
  .runs td { padding: 12px; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
  .runs tbody tr:last-child td { border-bottom: 0; }
  .runs tbody tr:hover { background: var(--surface-subtle); }
  .runs__status { width: 8.5rem; }
  .runs__test { display: grid; gap: 2px; }
  .runs__test a { color: var(--ink); font-weight: 600; text-decoration: none; }
  .runs__test a:hover { text-decoration: underline; }
  .runs__candidate { width: 8rem; color: var(--text); }
  .runs__time { width: 13rem; font: 12px / 1.6 var(--font-mono); white-space: nowrap; }
  .runs__more { display: flex; justify-content: flex-start; padding-top: 12px; border-top: 1px solid var(--line-soft); margin-top: 4px; }
  .runs__more-error { margin-top: 12px; }
  @media (max-width: 720px) {
    .runs thead { display: none; }
    .runs, .runs tbody, .runs tr, .runs td { display: block; width: 100%; }
    .runs tr { display: grid; grid-template-columns: auto 1fr; grid-template-areas: 'test test' 'status time' 'candidate candidate'; gap: 6px 12px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
    .runs tbody tr:last-child td { border-bottom: 0; }
    .runs td { padding: 0; border: 0; width: auto; }
    .runs__test { grid-area: test; }
    .runs td.runs__test { display: grid; }
    .runs__candidate::before { content: 'candidate '; color: var(--muted); }
    .runs__status { grid-area: status; }
    .runs__time { grid-area: time; text-align: right; white-space: normal; }
    .runs__candidate { grid-area: candidate; }
    .runs__test a { display: inline-block; min-height: 24px; }
  }
</style>
