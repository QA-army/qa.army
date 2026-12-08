<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Memory, type Project, type Run, type TestVersion } from '../lib/api';
  import { follow, runHref, workspaceHref } from '../lib/router.svelte';

  let { project, workspaceId, projects = [], reviewSkills }: { project?: Project; workspaceId?: string; projects?: Project[]; reviewSkills: boolean } = $props();
  const activeWorkspaceId = $derived(project?.workspaceId ?? workspaceId ?? '');
  const availableProjects = $derived(project ? [project] : projects);
  let selectedScope = $state<'workspace' | 'project' | null>(null);
  const targetScope = $derived(selectedScope ?? (project ? 'project' : 'workspace'));
  let targetProjectId = $state('');
  let memories = $state<Memory[]>([]);
  let tests = $state<TestVersion[]>([]);
  let runs = $state<Run[]>([]);
  let pending = $state(true);
  let loaded = $state(false);
  let busy = $state(false);
  let problem = $state('');
  let message = $state('');
  let factText = $state('');
  let proposalId = crypto.randomUUID();
  let sourceTest = $state('');
  let sourceRun = $state('');
  let correcting = $state<Memory | null>(null);
  let correction = $state('');
  let pinTest = $state('');
  const testKey = (test: TestVersion) => (project ? test.id + '/' + test.revision : test.projectId + '/' + test.id + '/' + test.revision);
  const projectName = (pid?: string) => pid ? (availableProjects.find((item) => item.id === pid)?.name ?? pid) : 'Workspace';
  const viewHref = (skills: boolean) => project
    ? workspaceHref(project.workspaceId, project.id, null, skills ? 'skill-review' : 'memory')
    : workspaceHref(activeWorkspaceId, null, null, 'overview', null, skills ? 'skill-review' : 'memory');

  const records = $derived.by(() => {
    const grouped = new Map<string, Memory[]>();
    for (const fact of [...memories].sort((a, b) => b.revision - a.revision)) {
      if ((fact.kind === 'hermes_skill') !== reviewSkills) continue;
      const history = grouped.get(fact.id) ?? [];
      history.push(fact);
      grouped.set(fact.id, history);
    }
    return [...grouped.values()].map((history) => {
      const effective = history.find((fact) => fact.state !== 'proposed');
      return { head: history[0]!, approved: effective?.state === 'approved' ? effective : null, history };
    });
  });
  const latestTests = $derived(project ? [...new Map([...tests].sort((a,b) => a.revision-b.revision).map((test) => [test.id, test])).values()] : []);
  const selected = $derived(tests.find((test) => testKey(test) === sourceTest));
  const matchingRuns = $derived(runs.filter((run) => run.admission.testId === selected?.id && run.admission.testRevision === selected?.revision));

  async function reload() {
    if (!loaded) pending = true;
    try {
      if (project) {
        [memories, tests, runs] = await Promise.all([
          api.listMemory(project.workspaceId, project.id), api.listTests(project.workspaceId, project.id),
          api.listRuns(project.workspaceId, project.id),
        ]);
      } else {
        const [memList, testLists, runLists] = await Promise.all([
          api.listWorkspaceMemory(activeWorkspaceId),
          Promise.all(availableProjects.map((item) => api.listTests(activeWorkspaceId, item.id))),
          Promise.all(availableProjects.map((item) => api.listRuns(activeWorkspaceId, item.id))),
        ]);
        memories = memList;
        tests = testLists.flat();
        runs = runLists.flat();
      }
    } finally { pending = false; loaded = true; }
  }
  async function act(operation: () => Promise<void>) {
    if (busy) return;
    busy = true; problem = ''; message = '';
    try { await operation(); }
    catch (e) { const failure = describeFailure(e, project ? 'Project Memory' : 'Workspace Memory'); problem = failure.detail; }
    finally { busy = false; }
  }
  onMount(() => { void act(reload); });

  async function propose() {
    if (!selected || !factText.trim()) return;
    const test = selected;
    const provenance = { testId: test.id, testRevision: test.revision, ...(sourceRun ? { runId: sourceRun } : {}) };
    const chosenProject = targetScope === 'project' ? (project?.id ?? (targetProjectId || test.projectId)) : undefined;
    await api.saveMemory({
      id: proposalId, workspaceId: activeWorkspaceId,
      ...(chosenProject ? { projectId: chosenProject, scope: 'project' as const } : { scope: 'workspace' as const }),
      revision: 1, state: 'proposed', text: factText.trim(), sources: test.steps.map((s) => s.source), provenance,
    });
    proposalId = crypto.randomUUID(); factText = ''; sourceRun = ''; await reload(); message = 'Proposal saved for review.';
  }

  async function revise(head: Memory, state: Memory['state'], text: string) {
    if (!text.trim()) return;
    await api.saveMemory({ ...head, revision: head.revision + 1, state, text: state === 'proposed' ? text.trim() : head.text });
    correcting = null; correction = ''; await reload();
    message = state === 'archived' ? 'Archived for future Runs.' : state === 'approved' ? 'Revision approved.' : 'Correction saved for review.';
  }

  async function pin(fact: Memory) {
    const test = latestTests.find((item) => item.id === pinTest);
    if (!test) return;
    if (test.memoryRevisions.some((pin) => pin.id === fact.id && pin.revision === fact.revision)) {
      message = 'This Test already pins the approved revision.'; return;
    }
    const pins = [...test.memoryRevisions.filter((pin) => pin.id !== fact.id), { id: fact.id, revision: fact.revision }];
    const bytes = new TextEncoder().encode(JSON.stringify({ previous: test.contextDigest, memoryRevisions: pins }));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const contextDigest = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
    const saved = await api.saveTestRevision({ ...test, revision: test.revision + 1, memoryRevisions: pins, contextDigest });
    await reload(); message = 'Saved ' + saved.name + ' revision ' + saved.revision + ' with this Memory.';
  }
</script>

<section class="memory panel" aria-labelledby="project-memory-heading">
  <header class="panel__head"><h3 id="project-memory-heading">{project ? 'Memory' : 'Workspace Memory'}</h3>
    <button type="button" disabled={busy} onclick={() => void act(async () => { await reload(); message = 'Memory refreshed.'; })}>Refresh Memory</button></header>
  <nav aria-label="Memory views">
    <a href={viewHref(false)} onclick={follow} aria-current={!reviewSkills ? 'page' : undefined}>Facts</a>
    <a href={viewHref(true)} onclick={follow} aria-current={reviewSkills ? 'page' : undefined}>Skill review</a>
  </nav>
  {#if problem}<p role="alert">{problem}</p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if pending}<p role="status">Loading Memory…</p>{:else}
    {#if !records.length}<p>{reviewSkills ? 'No skills have been proposed yet.' : 'No Memory yet.'}</p>{/if}
    {#if project && records.some((r) => r.approved) && latestTests.length}
      <label>{reviewSkills ? 'Test for approved skills' : 'Test for approved facts'} <select bind:value={pinTest}><option value="">Choose a Test</option>
        {#each latestTests as test}<option value={test.id}>{test.name} · revision {test.revision}</option>{/each}
      </select></label>
    {/if}
    {#each records as record (record.head.id)}
      {@const head = record.head}
      <article>
        <p class="scope-tag">{head.projectId ? `Project: ${projectName(head.projectId)}` : 'Workspace (shared)'}</p>
        {#if reviewSkills}<p class="skill-text">{head.text}</p>{:else}<h4>{head.text}</h4>{/if}
        <p>{head.state === 'proposed' ? 'Needs review' : head.state === 'approved' ? 'Approved' : head.state === 'archived' ? 'Archived' : 'Superseded'} · revision {head.revision}</p>
        {#if head.provenance}
          {@const matchingTests = tests.filter((t) => t.id === head.provenance?.testId && t.revision === head.provenance?.testRevision)}
          {@const provProject = head.projectId ?? (head.provenance.runId ? runs.find((r) => r.runId === head.provenance?.runId)?.projectId ?? null : null) ?? (matchingTests.length === 1 ? matchingTests[0]!.projectId : null)}
          {#if reviewSkills}
            {@const source = provProject ? matchingTests.find((test) => test.projectId === provProject) : undefined}
            <details><summary>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</summary>
              {#if source}<p>{source.name}</p><ol>{#each source.steps as step}<li>{step.label}</li>{/each}</ol>{/if}
            </details>
          {:else if provProject}
            <a href={workspaceHref(activeWorkspaceId, provProject, head.provenance.testId)} onclick={follow}>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</a>
          {:else}
            <p>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</p>
          {/if}
          {#if head.provenance.runId}<a href={runHref(head.provenance.runId)} onclick={follow}>Source Run {head.provenance.runId}</a>{/if}
        {:else if head.sources.length}
          {#each head.sources as source}<p>Observed at {source.url} · {source.excerpt}</p>{/each}
        {/if}
        <div class="actions">
          {#if head.state === 'proposed'}<button disabled={busy} onclick={() => void act(() => revise(head, 'approved', head.text))}>Approve revision</button>{/if}
          {#if head.state !== 'archived' && head.state !== 'superseded'}
            <button disabled={busy} onclick={() => { correcting = head; correction = head.text; }}>{reviewSkills ? 'Correct skill' : 'Correct fact'}</button>
            <button disabled={busy} onclick={() => void act(() => revise(head, 'archived', head.text))}>{reviewSkills ? 'Archive skill' : 'Archive fact'}</button>
          {/if}
          {#if record.approved && pinTest}
            {@const approved = record.approved}
            <button disabled={busy} onclick={() => void act(() => pin(approved))}>Pin approved revision {approved.revision} to Test</button>
          {/if}
        </div>
        {#if correcting?.id === head.id}
          <form onsubmit={(e) => { e.preventDefault(); if (correcting) void act(() => revise(correcting!, 'proposed', correction)); }}>
            <label>{reviewSkills ? 'Corrected skill' : 'Corrected fact'} <textarea bind:value={correction} required></textarea></label>
            <button disabled={busy || !correction.trim()}>Submit correction</button>
            <button type="button" onclick={() => { correcting = null; }}>Cancel correction</button>
          </form>
        {/if}
        <details><summary>Revision history ({record.history.length})</summary>
          <ol>{#each record.history as revision}
            <li>Revision {revision.revision} · {revision.state} · {revision.text}
              {#each runs.filter((run) => run.suppliedMemory?.some((m) => m.id === head.id && m.revision === revision.revision)) as run}
                <a href={runHref(run.runId)} onclick={follow}>Supplied to Run {run.runId}</a>
              {/each}
            </li>
          {/each}</ol>
        </details>
      </article>
    {/each}
    {#if !reviewSkills}
    <form onsubmit={(e) => { e.preventDefault(); void act(propose); }}>
      <label>Scope
        <select value={targetScope} onchange={(e) => { selectedScope = e.currentTarget.value as 'workspace' | 'project'; }}>
          <option value="workspace">Workspace (shared across all Projects)</option>
          {#if project || availableProjects.length}
            <option value="project">{project ? `Project (${project.name})` : 'Specific Project'}</option>
          {/if}
        </select>
      </label>
      {#if !project && targetScope === 'project'}
        <label>Project
          <select bind:value={targetProjectId} required>
            <option value="">Choose a Project</option>
            {#each availableProjects as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
          </select>
        </label>
      {/if}
      <label>Proposed fact <textarea bind:value={factText} required rows="2"></textarea></label>
      <label>Source Test
        <select bind:value={sourceTest} onchange={() => { sourceRun = ''; }} required>
          <option value="">Choose a saved Test revision</option>
          {#each tests as test}<option value={testKey(test)}>{project ? test.name : `${projectName(test.projectId)} · ${test.name}`} · revision {test.revision}</option>{/each}
        </select>
      </label>
      {#if matchingRuns.length}
        <label>Source Run <select bind:value={sourceRun}><option value="">Test only</option>
          {#each matchingRuns as run}<option value={run.runId}>{run.runId} · {run.state}</option>{/each}
        </select></label>
      {/if}
      <button type="submit" disabled={busy || !selected || !factText.trim() || (!project && targetScope === 'project' && !targetProjectId)}>Propose fact</button>
    </form>
    {#if !tests.length}<p>Save a Test to use it as the source of a fact.</p>{/if}
    {/if}
  {/if}
</section>
<style>
  .memory { display: grid; gap: 1rem; padding: 1rem; }
  form, label { display: grid; gap: .4rem; }
  form, article { border-block-start: 1px solid currentColor; padding-block-start: .8rem; }
  button { justify-self: start; }
  nav { display: flex; gap: 1rem; }
  nav a[aria-current="page"] { font-weight: 700; text-decoration: underline; }
  .skill-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .scope-tag { display: inline-block; padding: 2px 6px; border: 1px solid var(--line-soft); font: 500 11px var(--font-mono); text-transform: uppercase; width: fit-content; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-block: .6rem; }
  article p, article h4 { margin-block: .3rem; overflow-wrap: anywhere; }
  article a { display: block; overflow-wrap: anywhere; }
  textarea, select, button { width: 100%; min-width: 0; border-radius: 0; }
  button { width: auto; }
</style>
