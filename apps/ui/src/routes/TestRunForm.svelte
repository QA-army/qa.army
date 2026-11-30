<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, ApiError, describeFailure, type Candidate, type Admission, type TestVersion, type Project } from '../lib/api';
  import { router, runHref } from '../lib/router.svelte';
  let { test, project, previous }: { test: TestVersion; project: Project; previous: Candidate | null } = $props();
  let open = $state(false), busy = $state(false), error = $state('');
  let revision = $state(''), artifactDigest = $state(''), previewUrl = $state(''), pending = $state<Admission | null>(null);
  const key = $derived(['qa-army-run', project.workspaceId, project.id, test.id, test.revision].join('/'));
  function show(candidate?: Candidate | null) {
    revision = candidate?.revision ?? ''; artifactDigest = candidate?.artifactDigest ?? '';
    previewUrl = candidate?.previewUrl ?? project.origin + '/'; open = true;
  }
  onMount(() => {
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) {
        const input: Admission = JSON.parse(stored);
        if (input.workspaceId !== project.workspaceId || input.projectId !== project.id ||
            input.testId !== test.id || input.testRevision !== test.revision || !input.idempotencyKey) throw new Error();
        pending = input; show(input.candidate);
      }
    } catch { error = 'The pending submission could not be read. Check Runs before starting another.'; }
  });
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true; error = '';
    const submissionKey = key;
    try {
      if (!pending) {
        const url = new URL(previewUrl);
        if (url.origin !== project.origin || url.username || url.password) throw new Error('The preview URL must use the Project origin.');
        const engine = (await api.listEngines()).find(e => e.name === 'temporal' && e.adapter.name === 'e2e' && e.adapter.target === 'web');
        if (!engine) throw new Error('The local Temporal Web e2e adapter is unavailable.');
        const input: Admission = { workspaceId: project.workspaceId, projectId: project.id, testId: test.id,
          testRevision: test.revision, contextDigest: test.contextDigest, memoryRevisions: test.memoryRevisions,
          ...(test.testAccountId ? { testAccountId: test.testAccountId } : {}),
          candidate: { revision, artifactDigest, previewUrl: url.href }, engine,
          spend: { unit: 'run', units: 0, reservationId: 'local' }, idempotencyKey: crypto.randomUUID() };
        sessionStorage.setItem(submissionKey, JSON.stringify(input));
        pending = input;
      }
      const run = await api.submitRun(pending);
      sessionStorage.removeItem(submissionKey); pending = null; router.go(runHref(run.runId));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status && [400,403,404,409,422].includes(cause.status)) {
        sessionStorage.removeItem(submissionKey); pending = null;
      }
      error = describeFailure(cause, 'Run').detail;
    }
    finally { busy = false; }
  }
</script>

{#if !open}
  <button class="button" onclick={() => show(previous)}>Run Test</button>
  {#if error}<p role="alert">{error}</p>{/if}
{:else}
  <form onsubmit={submit} aria-label={'Run ' + test.name}>
    <strong>Run revision {test.revision}</strong>
    <p>{pending ? 'Resume the same submission, including after a refresh.' : previous ? 'Review the candidate from the last Project Run or enter a different build.' : 'Enter the candidate from your build record.'}</p>
    <label>Git revision<input required pattern={'([a-f0-9]{40}|[a-f0-9]{64})'} bind:value={revision} disabled={busy || !!pending} /></label>
    <label>Artifact SHA-256<input required pattern={'[a-f0-9]{64}'} bind:value={artifactDigest} disabled={busy || !!pending} /></label>
    <label>Preview URL<input required type="url" bind:value={previewUrl} disabled={busy || !!pending} /></label>
    {#if error}<p role="alert">{error}</p>{/if}
    <div><button class="button" disabled={busy}>{busy ? 'Submitting…' : pending ? 'Retry submission' : 'Start Run'}</button>
      {#if !pending}<button class="button" type="button" disabled={busy} onclick={() => {open = false; error = '';}}>Cancel</button>{/if}</div>
  </form>
{/if}
<style>
  form { display:grid; gap:9px; max-width:40rem; padding:14px; border:1px solid var(--line-soft); }
  label { display:grid; gap:4px; font-weight:600; } p { margin:0; color:var(--muted); font-size:13px; }
  input { min-width:0; padding:8px; border:1px solid var(--line); border-radius:0; background:var(--surface); color:var(--ink); }
  [role=alert] { color:var(--error); } div { display:flex; flex-wrap:wrap; gap:8px; }
</style>
