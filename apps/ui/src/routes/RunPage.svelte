<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, describeFailure, type TestVersion, type WorkspaceView } from '../lib/api';
  import { accessStatus, cleanupLabel, evidenceLabel, formatTime, isTerminal, receiptLabel, replayLabel, runLabel, shortDigest, type Label } from '../lib/model';
  import { RunFollower, type Connection } from '../lib/run-follower.svelte';
  import { follow, workspaceHref } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';
  import RunSteps from '../run/RunSteps.svelte';
  import RunEvidence from '../run/RunEvidence.svelte';
  import RunMedia from '../run/RunMedia.svelte';
  import RunReceipt from '../run/RunReceipt.svelte';
  import RunEvents from '../run/RunEvents.svelte';

  let { runId }: { runId: string } = $props();

  // App keys this page by runId, so a different Run always mounts a fresh follower.
  // svelte-ignore state_referenced_locally
  const follower = new RunFollower(runId);
  let heading = $state<HTMLElement | null>(null);
  let now = $state(Date.now());
  let selectedEvidence = $state<string | null>(null);
  let context = $state<{ view: WorkspaceView | null; test: TestVersion | null; problem: string | null }>({ view: null, test: null, problem: null });
  let cancel = $state<{ state: 'idle' | 'sending' | 'sent'; error: string | null }>({ state: 'idle', error: null });
  const clock = setInterval(() => { now = Date.now(); }, 5_000);

  onMount(() => { follower.start(); heading?.focus(); });
  onDestroy(() => { follower.stop(); clearInterval(clock); });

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
    Promise.allSettled([api.getWorkspace(workspaceId), api.listTests(workspaceId, projectId)]).then(([view, tests]) => {
      const test = tests.status === 'fulfilled' ? tests.value.find((item) => item.id === testId && item.revision === testRevision) ?? null : null;
      const problem = tests.status === 'rejected' ? describeFailure(tests.reason, 'the saved Test').title
        : test ? null : `Saved Test ${testId} revision ${testRevision} is not listed for this Project.`;
      context = { view: view.status === 'fulfilled' ? view.value : null, test, problem };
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
    <nav class="crumbs" aria-label="Breadcrumb">
      <ol>
        <li><a href={workspaceHref(run.workspaceId)} onclick={follow}>{context.view?.workspace.name ?? run.workspaceId}</a></li>
        <li><a href={workspaceHref(run.workspaceId, run.projectId)} onclick={follow}>{project?.name ?? run.projectId}</a></li>
        <li><a href={workspaceHref(run.workspaceId, run.projectId, run.admission.testId)} onclick={follow}>{title}</a></li>
        <li aria-current="page" class="mono">{run.runId}</li>
      </ol>
    </nav>

    <header class="head">
      <div class="head__identity">
        <p class="overline">Run</p>
        <h1 id="run-title" tabindex="-1" bind:this={heading}>{title}</h1>
        <p class="mono muted">Test revision {run.admission.testRevision} · attempt {run.attemptId} · candidate {shortDigest(run.admission.candidate.revision, 12)} · {run.admission.engine.adapter.name} {run.admission.engine.adapter.target}</p>
        {#if context.problem}<p class="small muted">{context.problem} Step URLs come from the Run record only.</p>{/if}
      </div>
      <div class="head__actions">
        <StatusBadge label={runLabel(run.state)} prefix="Run verdict" />
        <span role="status" aria-live="polite"><StatusBadge size="sm" label={connectionLabel(follower.connection)} prefix="Updates" /></span>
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

    <dl class="readiness" aria-label="Run readiness">
      <div><dt>Verdict</dt><dd><StatusBadge size="sm" label={runLabel(run.state)} /></dd></div>
      <div><dt>Evidence</dt><dd><StatusBadge size="sm" label={evidenceLabel(run.evidenceState)} /></dd></div>
      <div><dt>Replay</dt><dd><StatusBadge size="sm" label={accessStatus(run.replay, now).kind === 'expired' ? replayLabel('expired') : replayLabel(run.replayState)} /></dd></div>
      <div><dt>Receipt</dt><dd><StatusBadge size="sm" label={receiptLabel(run.receiptState)} /></dd></div>
      <div><dt>Cleanup</dt><dd><StatusBadge size="sm" label={cleanupLabel(run.cleanupState)} /></dd></div>
      <div><dt>Steps</dt><dd>{run.steps.filter((step) => step.status === 'passed').length} passed · {run.steps.filter((step) => step.status === 'failed').length} failed · {run.steps.filter((step) => step.status === 'error').length} errored</dd></div>
      <div><dt>Created</dt><dd><time datetime={run.createdAt}>{formatTime(run.createdAt)}</time></dd></div>
      <div><dt>Updated</dt><dd><time datetime={run.updatedAt}>{formatTime(run.updatedAt)}</time></dd></div>
      <div><dt>Preview</dt><dd class="mono">{run.admission.candidate.previewUrl}</dd></div>
    </dl>

    <div class="grid">
      <div class="grid__main">
        <RunSteps {run} test={context.test} origin={project?.origin ?? null} {selectedEvidence} onSelectEvidence={(id) => { selectedEvidence = id; document.getElementById('evidence-heading')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }} />
        <RunEvents events={follower.events} lastSequence={run.lastSequence} />
      </div>
      <div class="grid__side">
        <RunMedia {run} {now} />
        <RunEvidence {run} selected={selectedEvidence} onSelect={(id) => { selectedEvidence = id; }} />
        <RunReceipt {run} {location} />
      </div>
    </div>
  {/if}
</main>

<style>
  .run { display: grid; gap: 16px; max-width: 1440px; margin: 0 auto; padding: 24px 24px 64px; }
  .small { font-size: 13px; }
  .crumbs ol { display: flex; flex-wrap: wrap; gap: 4px 8px; margin: 0; padding: 0; list-style: none; font-size: 13px; }
  .crumbs li + li::before { content: '/'; margin-right: 8px; color: var(--muted); }
  .crumbs a { color: var(--muted); }
  .crumbs a:hover { color: var(--ink); }
  .crumbs [aria-current] { color: var(--ink); font-size: 12px; }
  .head { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 12px 24px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
  .head__identity { display: grid; gap: 4px; min-width: 0; }
  .head__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .banner { padding: 10px 14px; background: var(--progress-surface); color: var(--progress-ink); font-size: 14px; }
  .banner--warning { background: var(--warning-surface); color: var(--warning); }
  .banner--error { background: var(--error-surface); color: var(--error); }
  .readiness { display: flex; flex-wrap: wrap; margin: 0; background: var(--surface); border-top: 1px solid var(--line-soft); border-left: 1px solid var(--line-soft); }
  .readiness div { display: grid; align-content: start; gap: 4px; flex: 1 1 150px; min-width: 0; padding: 10px 12px; border-right: 1px solid var(--line-soft); border-bottom: 1px solid var(--line-soft); }
  .readiness :global(.badge) { white-space: normal; }
  .readiness dt { color: var(--muted); font: 500 11px / 1.4 var(--font-mono); letter-spacing: 0.08em; text-transform: uppercase; }
  .readiness dd { margin: 0; color: var(--ink); font-size: 14px; overflow-wrap: anywhere; }
  .grid { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 16px; align-items: start; }
  .grid__main, .grid__side { display: grid; gap: 16px; min-width: 0; }
  @media (max-width: 960px) {
    .run { padding: 16px 16px 48px; }
    .grid { grid-template-columns: minmax(0, 1fr); }
    /* Narrow screens put live view, replay and evidence before the transcript. */
    .grid__side { order: -1; }
    .head { align-items: start; }
  }
</style>
