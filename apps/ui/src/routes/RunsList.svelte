<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type Run } from '../lib/api';
  import { formatTime, isTerminal, runLabel, shortDigest } from '../lib/model';
  import { follow, runHref, workspaceHref } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { workspaceId, projectId, testId, testName, testNames, onRuns }: {
    workspaceId: string; projectId: string; testId: string | null; testName: string | null;
    testNames: ReadonlyMap<string, string>; onRuns?: (rows: Run[] | null) => void;
  } = $props();

  type Load = { state: 'loading' } | { state: 'ready'; runs: Run[]; at: Date } | { state: 'failed'; failure: ReturnType<typeof describeFailure>; previous: Run[] | null };
  let load = $state<Load>({ state: 'loading' });
  let busy = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let alive = true;

  async function refresh() {
    if (busy) return;
    busy = true;
    if (timer) { clearTimeout(timer); timer = null; }
    const previous = load.state === 'ready' ? load.runs : load.state === 'failed' ? load.previous : null;
    try {
      const runs = await api.listRuns(workspaceId, projectId);
      if (!alive) return;
      load = { state: 'ready', runs, at: new Date() }; onRuns?.(runs);
      // Keep statuses current while any Run is still executing.
      if (runs.some((run) => !isTerminal(run.state))) timer = setTimeout(refresh, 4_000);
    } catch (error) {
      if (!alive) return;
      onRuns?.(null);
      load = { state: 'failed', failure: describeFailure(error, 'Runs'), previous };
    } finally { busy = false; }
  }
  onMount(() => { void refresh(); });
  onDestroy(() => { alive = false; if (timer) clearTimeout(timer); });

  const rows = $derived.by(() => {
    if (load.state !== 'ready') return [];
    return load.runs
      .filter((run) => !testId || run.admission.testId === testId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId));
  });
  const title = (run: Run) => testNames.get(`${run.admission.testId}@${run.admission.testRevision}`) ?? run.admission.testId;
  const stepCount = (run: Run) => {
    const done = run.steps.filter((step) => step.status === 'passed' || step.status === 'failed' || step.status === 'error').length;
    return run.steps.length ? `${done}/${run.steps.length} steps reported` : 'No steps reported yet';
  };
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
      <button class="button" type="button" onclick={refresh} disabled={busy}>{busy ? 'Refreshing…' : 'Refresh'}</button>
    </div>
  </div>
  <div class="panel__body">
    {#if load.state === 'loading'}
      <Notice kind="loading" title="Loading Runs…" />
    {:else if load.state === 'failed'}
      <Notice kind={load.failure.kind} title={load.failure.title} detail={load.failure.detail} onRetry={refresh}>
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
                <span class="mono muted">{run.runId} · revision {run.admission.testRevision}</span>
                <span class="muted small">{stepCount(run)}</span>
              </td>
              <td class="runs__candidate mono" title={run.admission.candidate.revision}>{shortDigest(run.admission.candidate.revision, 10)}</td>
              <td class="runs__time"><time datetime={run.createdAt}>{formatTime(run.createdAt)}</time></td>
            </tr>
          {/each}
        </tbody>
      </table>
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
  @media (max-width: 720px) {
    .runs thead { display: none; }
    .runs, .runs tbody, .runs tr, .runs td { display: block; width: 100%; }
    .runs tr { display: grid; grid-template-columns: auto 1fr; grid-template-areas: 'test test' 'status time' 'candidate candidate'; gap: 6px 12px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
    .runs tbody tr:last-child { border-bottom: 0; }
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
