<script lang="ts">
  // The newest runs from GET /v1/runs, all of them or one domain's (lib/run-domains.ts). Their statuses come after the list renders, in
  // one GET /v1/x/runs/statuses (the API's one versioned table, from each run record alone). The UI never computes one. It used to be
  // each run's whole /page payload, which reads the run's evidence (a list, a HEAD per file and steps.json), four at a time from the top:
  // the rows at the bottom, the older runs, sat as empty loading chips, longest while a run was open over the list loading its video
  // and screenshots on the same few connections. Against an API without the one call, each row asks its own /status, as before.
  // #/runs?testId=<id> narrows the list to one test's runs (App mounts a fresh list for each test).
  // While any listed run is queued or running, the list reloads itself every POLL_MS (quietly: the rows keep their
  // statuses until the new ones arrive, and the Refresh button stays a button). It used to be a one-time snapshot, so
  // a run started after the page opened never appeared, and a running row kept its first status until someone pressed
  // Refresh or opened it (2026-11-09, QA.army-Soldier on your Mac's run page, which serves this same bundle). A hidden tab waits.
  import { onDestroy, onMount } from 'svelte';
  import { StatusBadge } from '../run-page/index.ts';
  import { formatDate } from '../run-page/run/run-detail-model.ts';
  import TopBar from './global/TopBar.svelte';
  import { getRunStatus, getRunStatuses, listRuns, type RunResponse } from './lib/api.ts';
  import { RUNS_HASH, runHref, workspaceTestHref } from './lib/routes.ts';
  import { RUN_DOMAINS, domainName, domainProjects, type RunDomain } from './lib/run-domains.ts';
  import { badgeOf, PENDING, statusCells, type StatusCell } from './lib/run-statuses.ts';

  let { testId = null }: { testId?: string | null } = $props();

  const MAX_ROWS = 20;
  const PARALLEL = 4;
  const POLL_MS = 5000;

  let runs = $state.raw<readonly RunResponse[] | null>(null);
  let failure = $state<string | null>(null);
  let loading = $state(false);
  let statuses = $state.raw<Record<string, StatusCell>>({});
  let domain = $state<RunDomain | null>(null);
  let alive = true;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const inFlight = (run: RunResponse) => run.status === 'queued' || run.status === 'running';
  function stopPolling() { if (timer !== null) { clearTimeout(timer); timer = null; } }
  // Another load after POLL_MS while a listed run is still in flight; a hidden tab checks again later without fetching.
  function pollWhile(list: readonly RunResponse[]) {
    stopPolling();
    if (!alive || !list.some(inFlight)) return;
    timer = setTimeout(() => { timer = null; if (document.visibilityState === 'hidden') pollWhile(list); else void load(true); }, POLL_MS);
  }

  const title = (run: RunResponse) => typeof run.input.testTitle === 'string' && run.input.testTitle.trim() ? run.input.testTitle : run.testId ?? run.id;
  const newestFirst = (a: RunResponse, b: RunResponse) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

  // quiet: a poll, not a person's Refresh: known rows keep their status until the new one arrives, and the button stays.
  async function load(quiet = false) {
    const mine = ++generation;
    stopPolling();
    if (!quiet) { loading = true; failure = null; }
    try {
      // A domain is one GET /v1/runs?projectId= per project, merged; one with no projects has no runs.
      const bodies = domain === null ? [await listRuns(MAX_ROWS, undefined, { testId })] : await Promise.all(domainProjects(domain).map(id => listRuns(MAX_ROWS, id, { testId })));
      if (!alive || mine !== generation) return;
      const list = bodies.flatMap(body => body.runs).sort(newestFirst).slice(0, MAX_ROWS);
      const known = statuses;
      runs = list;
      statuses = Object.fromEntries(list.map(run => [run.id, (quiet && known[run.id]?.state === 'ready') ? known[run.id] : PENDING]));
      if (quiet) failure = null;
      await loadStatuses(list, mine);
      if (!alive || mine !== generation) return;
      pollWhile(list);
    } catch (error) {
      if (!alive || mine !== generation) return;
      // A poll that fails keeps the last list on screen and tries again; a person's Refresh that fails says so.
      if (quiet && runs !== null) { pollWhile(runs); return; }
      failure = error instanceof Error ? error.message : 'The runs could not be loaded.';
    } finally {
      if (alive && mine === generation) loading = false;
    }
  }

  // Every row's status in one request; against an API without it, a few /status requests at a time, top row first.
  async function loadStatuses(list: readonly RunResponse[], mine: number) {
    if (list.length === 0) return;
    const ids = list.map(run => run.id);
    const answer = await getRunStatuses(ids).catch((error: unknown) => (error instanceof Error ? error : new Error('The statuses could not be loaded.')));
    if (!alive || mine !== generation) return;
    if (answer !== null) {
      statuses = statusCells(ids, answer);
      return;
    }
    const queue = [...list];
    const worker = async () => {
      for (let run = queue.shift(); run; run = queue.shift()) {
        let cell: StatusCell;
        try {
          cell = { state: 'ready', status: await getRunStatus(run.id) };
        } catch (error) {
          cell = { state: 'none', message: error instanceof Error ? error.message : 'No run page.' };
        }
        if (!alive || mine !== generation) return;
        statuses = { ...statuses, [run.id]: cell };
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
  }

  function choose(next: RunDomain | null) {
    if (next === domain) return;
    domain = next;
    runs = null;
    void load();
  }

  onMount(() => {
    document.title = 'Runs · qa-army-platform';
    void load();
  });
  onDestroy(() => { alive = false; stopPolling(); });
</script>

<div class="runs-page">
  <TopBar current="runs" />
  <header class="runs-header">
    <div>
      <p class="runs-header__eyebrow">qa-army-platform</p>
      <h1>Runs</h1>
      <p class="runs-header__note">The newest {MAX_ROWS}, newest first. Each status is the API's, from its versioned status rules.</p>
      {#if testId}
        <p class="runs-header__note runs-header__test">
          <span>Runs of one test{#if runs?.[0]}: <strong>{title(runs[0])}</strong>{/if}.</span>
          <a href={RUNS_HASH}>All runs</a>
          <a href={workspaceTestHref(testId)}>The test in Workspaces</a>
        </p>
      {/if}
      <div class="runs-filter" role="group" aria-label="Domain">
        <button type="button" aria-pressed={domain === null} onclick={() => choose(null)}>All</button>
        {#each RUN_DOMAINS as id (id)}<button type="button" aria-pressed={domain === id} onclick={() => choose(id)}>{domainName(id)}</button>{/each}
      </div>
    </div>
    <div class="runs-header__actions">
      <button class="runs-button" type="button" onclick={() => { void load(); }} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
    </div>
  </header>

  <main class="runs-main">
    {#if failure}
      <div class="runs-state" role="alert"><p><strong>The runs could not be loaded.</strong> {failure}</p><button class="runs-button" type="button" onclick={() => { void load(); }}>Try again</button></div>
    {:else if runs === null}
      <p class="runs-state" role="status">Loading runs…</p>
    {:else if runs.length === 0}
      <p class="runs-state">{testId ? (domain === null ? 'No runs of this test yet.' : `No runs of this test in ${domainName(domain)}.`) : domain === null ? 'No runs yet.' : domainProjects(domain).length === 0 ? `No ${domainName(domain)} projects yet, so no ${domainName(domain)} runs.` : `No ${domainName(domain)} runs yet.`}</p>
    {:else}
      <table class="runs-table">
        <thead>
          <tr><th scope="col">Status</th><th scope="col">Test</th><th scope="col">Started</th></tr>
        </thead>
        <tbody>
          {#each runs as run (run.id)}
            {@const cell = statuses[run.id] ?? PENDING}
            <tr>
              <td class="runs-table__status">
                <!-- The chip always carries its word; colour alone never tells two statuses apart. -->
                {#if cell.state === 'ready'}
                  {@const key = badgeOf(cell.status)}
                  <span class="runs-status" role="img" aria-label="Status {cell.status.label}, rules {cell.status.statusRules}" title={cell.status.reason}>
                    {#if key}<StatusBadge status={key} />{:else}<span class="runs-status__other">{cell.status.label}</span>{/if}
                    <span class="runs-status__rules">rules {cell.status.statusRules}</span>
                  </span>
                {:else if cell.state === 'none'}
                  <span class="runs-status runs-muted" role="img" aria-label="No status: {cell.message}" title={cell.message}>No status</span>
                {:else}
                  <span class="runs-status runs-muted" role="img" aria-label="Status loading"><span class="runs-status__pending" aria-hidden="true"></span></span>
                {/if}
              </td>
              <td class="runs-table__title">
                <a href={runHref(run.id)}>{title(run)}</a>
                {#if cell.state === 'ready'}<span class="runs-table__reason">{cell.status.reason}</span>{/if}
                <span class="runs-table__id">{run.id}</span>
              </td>
              <td class="runs-table__time">
                {#if run.startedAt}<time datetime={run.startedAt}>{formatDate(run.startedAt)}</time>
                {:else}<span class="runs-muted" title={`Created ${formatDate(run.createdAt)}`}>Not started</span>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </main>
</div>

<style>
  .runs-page { min-height: 100dvh; background: var(--paper); color: var(--text); }
  /* No width override for the shared top bar (TopBar): it keeps Workspaces' width, so it doesn't jump between pages. */
  .runs-header__test { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 14px; }
  .runs-header__test strong { color: var(--ink); }
  .runs-header__test a { color: var(--ink); font-weight: 600; text-decoration: underline; text-underline-offset: 2px; }
  .runs-header__test a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .runs-header { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; max-width: 1200px; margin: 0 auto; padding: 32px 24px 16px; }
  .runs-header h1 { margin: 0; color: var(--ink); font: 600 32px / 1.15 var(--font-display); }
  .runs-header__eyebrow { margin: 0 0 4px; color: var(--muted); font: 600 11px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; }
  .runs-header__note { margin: 6px 0 0; color: var(--muted); font-size: 13px; }
  .runs-header__actions { display: flex; align-items: center; gap: 8px; }
  .runs-button { min-height: 36px; padding: 8px 12px; border: 1px solid var(--line-soft); background: var(--surface-raised); color: var(--ink); font: 600 11px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; cursor: pointer; }
  .runs-button:hover:not(:disabled) { background: var(--paper-soft); }
  .runs-button:disabled { color: var(--muted); cursor: default; }
  /* The same grey track as the run page's Logcat severity filter. */
  .runs-filter { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px; margin-top: 16px; padding: 4px; background: color-mix(in srgb, var(--line-soft) 72%, var(--paper)); }
  .runs-filter button { min-height: 28px; padding: 6px 12px; border: 0; background: transparent; color: var(--muted); font: 500 13px var(--font-body); cursor: pointer; }
  .runs-filter button:hover { color: var(--ink); }
  .runs-filter button[aria-pressed='true'] { background: var(--surface-raised); color: var(--ink); font-weight: 700; }
  .runs-filter button:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .runs-main { max-width: 1200px; margin: 0 auto; padding: 0 24px 48px; }
  .runs-state { margin: 0; padding: 24px; border: 1px solid var(--line-soft); background: var(--surface-raised); color: var(--muted); font-size: 14px; }
  .runs-state p { margin: 0 0 12px; }
  .runs-state strong { color: var(--ink); }
  .runs-table { width: 100%; border-collapse: collapse; border: 1px solid var(--line-soft); background: var(--surface-raised); font-size: 14px; }
  .runs-table th { padding: 10px 14px; border-bottom: 1px solid var(--line-soft); background: var(--paper-soft); color: var(--muted); font: 600 11px var(--font-mono); letter-spacing: .04em; text-align: left; text-transform: uppercase; }
  .runs-table td { padding: 12px 14px; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
  .runs-table tbody tr:last-child td { border-bottom: 0; }
  .runs-table tbody tr:hover { background: var(--paper-soft); }
  .runs-table__status { width: 11rem; white-space: nowrap; }
  .runs-status { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px; }
  .runs-status__rules { color: var(--muted); font: 11px var(--font-mono); }
  .runs-status__other { padding: 3px 6px; border: 1px solid var(--line-soft); color: var(--ink); font: 600 10px / 1.4 var(--font-mono); letter-spacing: .03em; text-transform: uppercase; }
  .runs-status__pending { display: inline-block; width: 52px; height: 21px; background: var(--line-soft); animation: runs-pulse 1.2s ease-in-out infinite; }
  @keyframes runs-pulse { 50% { opacity: .35; } }
  @media (prefers-reduced-motion: reduce) { .runs-status__pending { animation: none; } }
  .runs-table__title a { color: var(--ink); font-weight: 600; text-decoration: none; }
  .runs-table__title a:hover { text-decoration: underline; text-underline-offset: 2px; }
  .runs-table__title a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  .runs-table__reason { display: block; margin-top: 3px; color: var(--text); font-size: 13px; line-height: 1.45; }
  .runs-table__id { display: block; margin-top: 2px; color: var(--muted); font: 11px var(--font-mono); overflow-wrap: anywhere; }
  .runs-table__time { width: 13rem; color: var(--text); font: 12px / 1.6 var(--font-mono); white-space: nowrap; }
  .runs-muted { color: var(--muted); font-weight: 400; }

  @media (max-width: 640px) {
    .runs-header { flex-wrap: wrap; align-items: flex-start; padding: 20px 14px 12px; }
    .runs-header h1 { font-size: 26px; }
    .runs-button { min-height: 44px; }
    .runs-filter button { min-height: 44px; }
    .runs-main { padding: 0 14px 32px; }
    .runs-table thead { display: none; }
    .runs-table, .runs-table tbody, .runs-table tr, .runs-table td { display: block; width: 100%; }
    .runs-table tr { display: grid; grid-template-columns: auto 1fr; grid-template-areas: 'title title' 'status time'; gap: 8px 12px; padding: 12px 14px; border-bottom: 1px solid var(--line-soft); }
    .runs-table tbody tr:last-child { border-bottom: 0; }
    .runs-table td { padding: 0; border: 0; }
    .runs-table__title { grid-area: title; }
    .runs-table__status { grid-area: status; }
    .runs-table__time { grid-area: time; align-self: start; }
    .runs-status { flex-direction: row; align-items: center; gap: 8px; }
    .runs-table__title a { display: inline-block; min-height: 24px; }
    .runs-table__status, .runs-table__time { width: auto; }
    .runs-table__time { text-align: right; }
  }
</style>
