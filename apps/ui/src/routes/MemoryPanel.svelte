<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Memory, type Project, type Run, type TestAccount, type TestVersion } from '../lib/api';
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
  let testAccounts = $state<TestAccount[]>([]);
  let pending = $state(true);
  let loaded = $state(false);
  let busy = $state(false);
  let problem = $state('');
  let message = $state('');
  let factText = $state('');
  let factPersona = $state('');
  let factIntentLayer = $state<'' | 'business_intent' | 'technical_intent'>('');
  let factFlows = $state('');
  let proposalId = crypto.randomUUID();
  let sourceTest = $state('');
  let sourceRun = $state('');
  let correcting = $state<Memory | null>(null);
  let correction = $state('');
  let correctionPersona = $state('');
  let correctionIntentLayer = $state<'' | 'business_intent' | 'technical_intent'>('');
  let correctionFlows = $state('');
  let pinTest = $state('');
  let personaFilter = $state('ALL');
  let flowFilter = $state('ALL');
  const testKey = (test: TestVersion) => (project ? test.id + '/' + test.revision : test.projectId + '/' + test.id + '/' + test.revision);
  const projectName = (pid?: string) => pid ? (availableProjects.find((item) => item.id === pid)?.name ?? pid) : 'Workspace';
  const viewHref = (skills: boolean) => project
    ? workspaceHref(project.workspaceId, project.id, null, skills ? 'skill-review' : 'memory')
    : workspaceHref(activeWorkspaceId, null, null, 'overview', null, skills ? 'skill-review' : 'memory');

  const tamPersonaArchetypes = [
    'New / Prospective User',
    'Authenticated User',
    'Workspace Admin / Owner',
    'Reviewer / Approver',
    'API / Agent Client',
  ];

  const personaSuggestions = $derived.by(() => {
    const names = new Set<string>(tamPersonaArchetypes);
    for (const account of testAccounts) {
      if (!account.revoked && account.name.trim()) names.add(account.name.trim());
    }
    for (const fact of memories) {
      if (fact.userPersona?.trim()) names.add(fact.userPersona.trim());
    }
    return [...names];
  });

  function resolvePersona(head: Memory): string {
    if (head.userPersona?.trim()) return head.userPersona.trim();
    if (head.provenance) {
      const source = tests.find((t) => t.id === head.provenance?.testId && t.revision === head.provenance?.testRevision);
      if (source?.testAccountId) {
        const account = testAccounts.find((a) => a.id === source.testAccountId);
        if (account?.name.trim()) return account.name.trim();
      }
    }
    return 'All users';
  }

  function resolveFlows(head: Memory): { label: string; projectId?: string; testId?: string }[] {
    const out: { label: string; projectId?: string; testId?: string }[] = [];
    const seen = new Set<string>();
    const addFlow = (label: string, projectId?: string, testId?: string) => {
      const key = `${testId ?? ''}:${label.toLowerCase()}`;
      if (!label.trim() || seen.has(key)) return;
      seen.add(key);
      out.push({ label: label.trim(), ...(projectId ? { projectId } : {}), ...(testId ? { testId } : {}) });
    };
    if (head.provenance) {
      const matching = tests.filter((t) => t.id === head.provenance?.testId && t.revision === head.provenance?.testRevision);
      const src = (head.projectId ? matching.find((t) => t.projectId === head.projectId) : undefined) ?? matching[0];
      if (src) addFlow(src.name, src.projectId, src.id);
    }
    for (const flow of head.flows ?? []) {
      const matched = tests.find((t) => t.name.toLowerCase() === flow.trim().toLowerCase());
      addFlow(flow, matched?.projectId, matched?.id);
    }
    for (const test of tests) {
      if (test.memoryRevisions.some((pin) => pin.id === head.id)) {
        addFlow(test.name, test.projectId, test.id);
      }
    }
    return out;
  }

  function parseFlowList(raw: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw.split(',')) {
      const trimmed = entry.trim().slice(0, 120);
      if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
      seen.add(trimmed.toLowerCase());
      out.push(trimmed);
      if (out.length >= 12) break;
    }
    return out;
  }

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
      const head = history[0]!;
      return {
        head,
        approved: effective?.state === 'approved' ? effective : null,
        history,
        persona: resolvePersona(head),
        flows: resolveFlows(head),
      };
    });
  });

  const personaOptions = $derived([...new Set(records.map((r) => r.persona))].sort());
  const flowOptions = $derived([...new Set(records.flatMap((r) => r.flows.map((f) => f.label)))].sort());
  const visibleRecords = $derived(
    reviewSkills
      ? records
      : records.filter(
          (r) =>
            (personaFilter === 'ALL' || r.persona === personaFilter) &&
            (flowFilter === 'ALL' || r.flows.some((f) => f.label === flowFilter)),
        ),
  );
  const latestTests = $derived(project ? [...new Map([...tests].sort((a,b) => a.revision-b.revision).map((test) => [test.id, test])).values()] : []);
  const selected = $derived(tests.find((test) => testKey(test) === sourceTest));
  const matchingRuns = $derived(runs.filter((run) => run.admission.testId === selected?.id && run.admission.testRevision === selected?.revision));

  async function reload() {
    if (!loaded) pending = true;
    try {
      if (project) {
        [memories, tests, runs, testAccounts] = await Promise.all([
          api.listMemory(project.workspaceId, project.id), api.listTests(project.workspaceId, project.id),
          api.listRuns(project.workspaceId, project.id, { limit: 100 }),
          api.listTestAccounts(project.workspaceId, project.id).catch(() => [] as TestAccount[]),
        ]);
      } else {
        const [memList, testLists, runLists, acctList] = await Promise.all([
          api.listWorkspaceMemory(activeWorkspaceId),
          Promise.all(availableProjects.map((item) => api.listTests(activeWorkspaceId, item.id))),
          Promise.all(availableProjects.map((item) => api.listRuns(activeWorkspaceId, item.id, { limit: 100 }))),
          api.listWorkspaceTestAccounts(activeWorkspaceId).catch(() => [] as TestAccount[]),
        ]);
        memories = memList;
        tests = testLists.flat();
        runs = runLists.flat();
        testAccounts = acctList;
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
    const parsedFlows = parseFlowList(factFlows);
    const trimmedPersona = factPersona.trim();
    await api.saveMemory({
      id: proposalId, workspaceId: activeWorkspaceId,
      ...(chosenProject ? { projectId: chosenProject, scope: 'project' as const } : { scope: 'workspace' as const }),
      revision: 1, state: 'proposed', text: factText.trim(), sources: test.steps.map((s) => s.source), provenance,
      ...(trimmedPersona ? { userPersona: trimmedPersona } : {}),
      ...(factIntentLayer ? { intentLayer: factIntentLayer } : {}),
      ...(parsedFlows.length ? { flows: parsedFlows } : {}),
    });
    proposalId = crypto.randomUUID(); factText = ''; factPersona = ''; factIntentLayer = ''; factFlows = ''; sourceRun = ''; await reload(); message = 'Proposal saved for review.';
  }

  async function revise(head: Memory, state: Memory['state'], text: string) {
    if (!text.trim()) return;
    if (state === 'proposed') {
      const parsedFlows = parseFlowList(correctionFlows);
      const trimmedPersona = correctionPersona.trim();
      const next: Memory = {
        ...head,
        revision: head.revision + 1,
        state,
        text: text.trim(),
      };
      if (trimmedPersona) next.userPersona = trimmedPersona; else delete next.userPersona;
      if (correctionIntentLayer) next.intentLayer = correctionIntentLayer; else delete next.intentLayer;
      if (parsedFlows.length) next.flows = parsedFlows; else delete next.flows;
      await api.saveMemory(next);
    } else {
      await api.saveMemory({ ...head, revision: head.revision + 1, state, text: head.text });
    }
    correcting = null; correction = ''; correctionPersona = ''; correctionIntentLayer = ''; correctionFlows = ''; await reload();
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
    {#if reviewSkills}
      {#each visibleRecords as record (record.head.id)}
        {@const head = record.head}
        <article>
          <p class="scope-tag">{head.projectId ? `Project: ${projectName(head.projectId)}` : 'Workspace (shared)'}</p>
          <p class="skill-text">{head.text}</p>
          <p>{head.state === 'proposed' ? 'Needs review' : head.state === 'approved' ? 'Approved' : head.state === 'archived' ? 'Archived' : 'Superseded'} · revision {head.revision}</p>
          {#if head.provenance}
            {@const matchingTests = tests.filter((t) => t.id === head.provenance?.testId && t.revision === head.provenance?.testRevision)}
            {@const provProject = head.projectId ?? (head.provenance.runId ? runs.find((r) => r.runId === head.provenance?.runId)?.projectId ?? null : null) ?? (matchingTests.length === 1 ? matchingTests[0]!.projectId : null)}
            {@const source = provProject ? matchingTests.find((test) => test.projectId === provProject) : undefined}
            <details><summary>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</summary>
              {#if source}<p>{source.name}</p><ol>{#each source.steps as step}<li>{step.label}</li>{/each}</ol>{/if}
            </details>
            {#if head.provenance.runId}<a href={runHref(head.provenance.runId)} onclick={follow}>Source Run {head.provenance.runId}</a>{/if}
          {:else if head.sources.length}
            {#each head.sources as source}<p>Observed at {source.url} · {source.excerpt}</p>{/each}
          {/if}
          <div class="actions">
            {#if head.state === 'proposed'}<button disabled={busy} onclick={() => void act(() => revise(head, 'approved', head.text))}>Approve revision</button>{/if}
            {#if head.state !== 'archived' && head.state !== 'superseded'}
              <button disabled={busy} onclick={() => { correcting = head; correction = head.text; correctionPersona = head.userPersona ?? ''; correctionIntentLayer = head.intentLayer ?? ''; correctionFlows = (head.flows ?? []).join(', '); }}>Correct skill</button>
              <button disabled={busy} onclick={() => void act(() => revise(head, 'archived', head.text))}>Archive skill</button>
            {/if}
            {#if record.approved && pinTest}
              {@const approved = record.approved}
              <button disabled={busy} onclick={() => void act(() => pin(approved))}>Pin approved revision {approved.revision} to Test</button>
            {/if}
          </div>
          {#if correcting?.id === head.id}
            <form onsubmit={(e) => { e.preventDefault(); if (correcting) void act(() => revise(correcting!, 'proposed', correction)); }}>
              <label>Corrected skill <textarea bind:value={correction} required></textarea></label>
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
    {:else if records.length}
      <div class="table-filters">
        <label>Filter by persona
          <select bind:value={personaFilter}>
            <option value="ALL">All personas</option>
            {#each personaOptions as option (option)}<option value={option}>{option}</option>{/each}
          </select>
        </label>
        <label>Filter by flow
          <select bind:value={flowFilter}>
            <option value="ALL">All flows</option>
            {#each flowOptions as option (option)}<option value={option}>{option}</option>{/each}
          </select>
        </label>
      </div>
      <div class="table-wrap">
        <table class="memory-table" aria-label="Memory table">
          <thead>
            <tr>
              <th scope="col">User Persona</th>
              <th scope="col">Intent</th>
              <th scope="col">Flows</th>
            </tr>
          </thead>
          <tbody>
            {#each visibleRecords as record (record.head.id)}
              {@const head = record.head}
              <tr>
                <td class="persona-cell" data-label="User Persona">
                  <span class="persona-tag">{record.persona}</span>
                  <span class="scope-tag">{head.projectId ? `Project: ${projectName(head.projectId)}` : 'Workspace (shared)'}</span>
                </td>
                <td class="intent-cell" data-label="Intent">
                  <div class="intent-head">
                    <span class="layer-tag">{head.intentLayer === 'technical_intent' ? 'Technical Intent' : 'Business Intent'}</span>
                    <span class="state-tag">{head.state === 'proposed' ? 'Needs review' : head.state === 'approved' ? 'Approved' : head.state === 'archived' ? 'Archived' : 'Superseded'} · revision {head.revision}</span>
                  </div>
                  <h4>{head.text}</h4>
                  {#if head.provenance}
                    {@const matchingTests = tests.filter((t) => t.id === head.provenance?.testId && t.revision === head.provenance?.testRevision)}
                    {@const provProject = head.projectId ?? (head.provenance.runId ? runs.find((r) => r.runId === head.provenance?.runId)?.projectId ?? null : null) ?? (matchingTests.length === 1 ? matchingTests[0]!.projectId : null)}
                    <div class="provenance-links">
                      {#if provProject}
                        <a href={workspaceHref(activeWorkspaceId, provProject, head.provenance.testId)} onclick={follow}>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</a>
                      {:else}
                        <p>Source Test {head.provenance.testId} · revision {head.provenance.testRevision}</p>
                      {/if}
                      {#if head.provenance.runId}<a href={runHref(head.provenance.runId)} onclick={follow}>Source Run {head.provenance.runId}</a>{/if}
                    </div>
                  {:else if head.sources.length}
                    {#each head.sources as source}<p class="source-note">Observed at {source.url} · {source.excerpt}</p>{/each}
                  {/if}
                  <div class="actions">
                    {#if head.state === 'proposed'}<button disabled={busy} onclick={() => void act(() => revise(head, 'approved', head.text))}>Approve revision</button>{/if}
                    {#if head.state !== 'archived' && head.state !== 'superseded'}
                      <button disabled={busy} onclick={() => { correcting = head; correction = head.text; correctionPersona = head.userPersona ?? ''; correctionIntentLayer = head.intentLayer ?? ''; correctionFlows = (head.flows ?? []).join(', '); }}>Correct fact</button>
                      <button disabled={busy} onclick={() => void act(() => revise(head, 'archived', head.text))}>Archive fact</button>
                    {/if}
                    {#if record.approved && pinTest}
                      {@const approved = record.approved}
                      <button disabled={busy} onclick={() => void act(() => pin(approved))}>Pin approved revision {approved.revision} to Test</button>
                    {/if}
                  </div>
                  {#if correcting?.id === head.id}
                    <form onsubmit={(e) => { e.preventDefault(); if (correcting) void act(() => revise(correcting!, 'proposed', correction)); }}>
                      <label>Corrected fact <textarea bind:value={correction} required></textarea></label>
                      <label>User persona <input type="text" list="tam-persona-suggestions" bind:value={correctionPersona} maxlength="120" placeholder="e.g. Workspace Admin, New User, API Client" /></label>
                      <label>Intent layer
                        <select bind:value={correctionIntentLayer}>
                          <option value="">Auto / Business Intent</option>
                          <option value="business_intent">Business Intent</option>
                          <option value="technical_intent">Technical Intent</option>
                        </select>
                      </label>
                      <label>Flows <input type="text" bind:value={correctionFlows} placeholder="Comma-separated journeys or Test names" /></label>
                      <div class="actions">
                        <button disabled={busy || !correction.trim()}>Submit correction</button>
                        <button type="button" onclick={() => { correcting = null; }}>Cancel correction</button>
                      </div>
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
                </td>
                <td class="flows-cell" data-label="Flows">
                  {#if record.flows.length}
                    <ul class="flow-list">
                      {#each record.flows as flow (`${head.id}:${flow.label}`)}
                        <li>
                          {#if flow.projectId && flow.testId}
                            <a class="flow-chip" href={workspaceHref(activeWorkspaceId, flow.projectId, flow.testId)} onclick={follow}>{flow.label}</a>
                          {:else}
                            <span class="flow-chip">{flow.label}</span>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  {:else}
                    <span class="muted">All flows</span>
                  {/if}
                </td>
              </tr>
            {:else}
              <tr><td colspan="3">No Memory rows match the current persona or flow filter.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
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
      <label>User persona <input type="text" list="tam-persona-suggestions" bind:value={factPersona} maxlength="120" placeholder="Optional: e.g. Authenticated User, Admin, Reviewer, API Client" /></label>
      <label>Intent layer
        <select bind:value={factIntentLayer}>
          <option value="">Business Intent (default)</option>
          <option value="business_intent">Business Intent</option>
          <option value="technical_intent">Technical Intent</option>
        </select>
      </label>
      <label>Flows <input type="text" bind:value={factFlows} placeholder="Optional: comma-separated flow or Test names" /></label>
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
  <datalist id="tam-persona-suggestions">
    {#each personaSuggestions as suggestion (suggestion)}<option value={suggestion}></option>{/each}
  </datalist>
</section>
<style>
  .memory { display: grid; gap: 1rem; padding: 1rem; }
  form, label { display: grid; gap: .4rem; }
  form, article { border-block-start: 1px solid currentColor; padding-block-start: .8rem; }
  button { justify-self: start; }
  nav { display: flex; gap: 1rem; }
  nav a[aria-current="page"] { font-weight: 700; text-decoration: underline; }
  .table-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: .75rem; }
  .table-wrap { overflow-x: auto; border: 1px solid var(--line-soft); border-radius: 0; }
  .memory-table { width: 100%; border-collapse: collapse; border-radius: 0; }
  .memory-table th, .memory-table td { padding: .75rem; border-bottom: 1px solid var(--line-soft); text-align: left; vertical-align: top; }
  .memory-table th { font: 600 11px var(--font-mono); text-transform: uppercase; letter-spacing: .04em; background: var(--run-panel, transparent); }
  .persona-cell { width: 22%; min-width: 150px; display: grid; gap: .4rem; align-content: start; }
  .intent-cell { width: 52%; min-width: 260px; }
  .flows-cell { width: 26%; min-width: 160px; }
  .intent-head { display: flex; flex-wrap: wrap; gap: .4rem; align-items: center; margin-bottom: .35rem; font-size: 12px; }
  .persona-tag, .layer-tag, .scope-tag, .flow-chip { display: inline-block; padding: 2px 6px; border: 1px solid var(--line-soft); border-radius: 0; font: 500 11px var(--font-mono); width: fit-content; }
  .scope-tag { text-transform: uppercase; }
  .flow-list { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: .35rem; }
  .flow-chip { text-decoration: none; color: inherit; }
  .provenance-links { display: grid; gap: .2rem; margin-block: .25rem; font-size: 12px; }
  .source-note { font-size: 12px; }
  .skill-text { white-space: pre-wrap; overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-block: .6rem; }
  article p, .intent-cell h4, .intent-cell p { margin-block: .3rem; overflow-wrap: anywhere; }
  article a, .intent-cell a { display: inline-block; overflow-wrap: anywhere; }
  input, textarea, select, button { width: 100%; min-width: 0; border-radius: 0; }
  button { width: auto; }
  .muted { font-size: 12px; opacity: .7; }
  @media (max-width: 720px) {
    .memory-table thead { display: none; }
    .memory-table, .memory-table tbody, .memory-table tr, .memory-table td { display: block; width: 100%; box-sizing: border-box; }
    .memory-table tr { border-bottom: 2px solid var(--line-soft); }
    .memory-table td::before { content: attr(data-label); display: block; font: 600 10px var(--font-mono); text-transform: uppercase; margin-bottom: .3rem; opacity: .75; }
  }
</style>
