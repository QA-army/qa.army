<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, ApiError, describeFailure, type Candidate, type Admission, type TestVersion, type Project } from '../lib/api';
  import { router, runHref } from '../lib/router.svelte';
  let { test, project, previous, triggerId }: { test: TestVersion; project: Project; previous: Candidate | null; triggerId?: string } = $props();
  let open = $state(false), busy = $state(false), error = $state('');
  let revision = $state(''), artifactDigest = $state(''), previewUrl = $state(''), pending = $state<Admission | null>(null);
  // Pending submissions for any revision of this Test, oldest first. Keys keep the per-revision format.
  let queue = $state<{ key: string; input: Admission }[]>([]), pendingKey = '';
  const prefix = $derived(['qa-army-run', project.workspaceId, project.id, test.id].join('/') + '/');
  const key = $derived(prefix + test.revision);
  function show(candidate?: Candidate | null) {
    revision = candidate?.revision ?? ''; artifactDigest = candidate?.artifactDigest ?? '';
    previewUrl = candidate?.previewUrl ?? project.origin + '/'; open = true;
  }
  function next() {
    const head = queue[0];
    pending = head?.input ?? null; pendingKey = head?.key ?? '';
    if (head) show(head.input.candidate);
  }
  function drop(storedKey: string) {
    sessionStorage.removeItem(storedKey);
    queue = queue.filter(entry => entry.key !== storedKey);
  }
  onMount(() => {
    const found: { key: string; input: Admission }[] = [];
    let unreadable = false;
    try {
      for (let index = 0; index < sessionStorage.length; index++) {
        const storedKey = sessionStorage.key(index);
        if (!storedKey?.startsWith(prefix)) continue;
        const storedRevision = Number(storedKey.slice(prefix.length));
        try {
          const input: Admission = JSON.parse(sessionStorage.getItem(storedKey) ?? '');
          if (!Number.isInteger(storedRevision) || storedRevision < 1 || input.workspaceId !== project.workspaceId ||
              input.projectId !== project.id || input.testId !== test.id || input.testRevision !== storedRevision ||
              !input.idempotencyKey || !input.candidate) throw new Error();
          found.push({ key: storedKey, input });
        } catch { unreadable = true; }
      }
    } catch { unreadable = true; }
    queue = found.sort((a, b) => a.input.testRevision - b.input.testRevision);
    next();
    if (unreadable) error = 'A pending submission could not be read. Check Runs before starting another.';
  });
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true; error = '';
    const submissionKey = pending ? pendingKey : key;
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
        queue = [...queue, { key: submissionKey, input }];
        pending = input; pendingKey = submissionKey;
      }
      const run = await api.submitRun(pending);
      drop(submissionKey); pending = null; pendingKey = ''; open = false; router.go(runHref(run.runId), { focusId: triggerId ?? `start-test-${test.id}` });
    } catch (cause) {
      error = describeFailure(cause, 'Run').detail;
      if (cause instanceof ApiError && cause.status && [400,403,404,409,422].includes(cause.status)) {
        const rejected = pending?.testRevision;
        drop(submissionKey); next();
        if (pending) error += ` The revision ${rejected} submission was not admitted. A pending revision ${pending.testRevision} submission is next; retry it to resume.`;
      }
    }
    finally { busy = false; }
  }
</script>

{#if !open}
  <button id={triggerId ?? `start-test-${test.id}`} class="button button--primary" onclick={() => show(previous)}>Run Test</button>
  {#if error}<p role="alert">{error}</p>{/if}
{:else}
  <form onsubmit={submit} aria-label={'Run ' + test.name}>
    <strong>Run revision {pending?.testRevision ?? test.revision}</strong>
    <p>{pending && pending.testRevision !== test.revision
      ? `A revision ${pending.testRevision} submission started before revision ${test.revision} was saved has no acknowledgement. Retry resumes that same submission with its original candidate and Test context; it cannot create a second Run. Start revision ${test.revision} after it resolves.`
      : pending ? 'Resume the same submission, including after a refresh.' : previous ? 'Review the candidate from the last Project Run or enter a different build.' : 'Enter the candidate from your build record.'}</p>
    <label>Git revision<input required pattern={'([a-f0-9]{40}|[a-f0-9]{64})'} bind:value={revision} disabled={busy || !!pending} /></label>
    <label>Artifact SHA-256<input required pattern={'[a-f0-9]{64}'} bind:value={artifactDigest} disabled={busy || !!pending} /></label>
    <label>Preview URL<input required type="url" bind:value={previewUrl} disabled={busy || !!pending} /></label>
    {#if error}<p role="alert">{error}</p>{/if}
    <div><button class="button button--primary" disabled={busy}>{busy ? 'Submitting…' : pending ? 'Retry submission' : 'Start Run'}</button>
      {#if !pending}<button class="button" type="button" disabled={busy} onclick={() => {open = false; error = '';}}>Cancel</button>{/if}</div>
  </form>
{/if}
<style>
  form { display:grid; gap:9px; max-width:40rem; padding:14px; border:1px solid var(--line-soft); }
  label { display:grid; gap:4px; font-weight:600; } p { margin:0; color:var(--muted); font-size:13px; }
  input { min-width:0; padding:8px; border:1px solid var(--line); border-radius:0; background:var(--surface); color:var(--ink); }
  [role=alert] { color:var(--error); } div { display:flex; flex-wrap:wrap; gap:8px; }
</style>
