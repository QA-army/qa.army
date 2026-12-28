<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Project, type RunSummary, type TestGroup, type TestVersion } from '../lib/api';
  import { formatTime, isTerminal, pathWithin, runLabel, shortDigest } from '../lib/model';
  import { follow, router, runHref, workspaceHref, type ProjectTab } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';
  import TestGroupPicker from './TestGroupPicker.svelte';
  import TestComposer from './TestComposer.svelte';
  import TestRunForm from './TestRunForm.svelte';
  import RunsList from './RunsList.svelte';
  import TestAccountsPanel from './TestAccountsPanel.svelte';
  import MemoryPanel from './MemoryPanel.svelte';
  import ProjectBugsWorkbench from '../bugs/ProjectBugsWorkbench.svelte';

  let { project, testId, groupId, tab }: { project: Project; testId: string | null; groupId: string | null; tab: ProjectTab } = $props();

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let tests = $state<Load<TestVersion[]>>({ state: 'loading' });

  let runs = $state<RunSummary[] | null | undefined>(undefined);
  let latestRuns = $state<Load<RunSummary[]>>({ state: 'loading' });
  async function loadLatestRuns() {
    try { latestRuns = { state: 'ready', value: await api.listRunSummaries(project.workspaceId, project.id, { latestPerTest: true }) }; }
    catch (error) { latestRuns = { state: 'failed', failure: describeFailure(error, 'Latest Runs') }; }
  }
  function handleRuns(rows: RunSummary[] | null) {
    runs = rows;
    if (rows && latestRuns.state === 'ready') {
      const covered = new Set(rows.map((row) => row.runId));
      if (latestRuns.value.some((row) => !isTerminal(row.state) && !covered.has(row.runId))) {
        void loadLatestRuns();
      }
    }
  }
  const latestByTest = $derived.by(() => {
    const byTest = new Map<string, RunSummary>();
    const consider = (run: RunSummary) => {
      const prev = byTest.get(run.testId);
      if (!prev || run.runId === prev.runId || run.createdAt > prev.createdAt || (run.createdAt === prev.createdAt && run.runId < prev.runId)) {
        byTest.set(run.testId, run);
      }
    };
    if (latestRuns.state === 'ready') {
      for (const run of latestRuns.value) consider(run);
    }
    if (runs) {
      for (const run of runs) consider(run);
    }
    return byTest;
  });
  const latestStatusKnown = $derived(latestRuns.state !== 'loading' || runs !== undefined);
  const latestStatusAvailable = $derived(latestRuns.state === 'ready' || Boolean(runs));
  const previousCandidate = $derived.by(() => {
    let newest: RunSummary | null = null;
    for (const run of latestByTest.values()) {
      if (!newest || run.createdAt > newest.createdAt || (run.createdAt === newest.createdAt && run.runId < newest.runId)) {
        newest = run;
      }
    }
    return newest?.candidate ?? null;
  });
  let groups = $state<TestGroup[]>([]), groupError = $state(''), groupsReady = $state(false);
  let moving = $state(''), moveError = $state('');
  async function loadGroups() {
    try { groups = await api.listTestGroups(project.workspaceId, project.id); groupsReady = true; groupError = ''; }
    catch (cause) { groupsReady = false; groupError = describeFailure(cause, 'Test Groups').detail; }
  }
  const selectedGroup = $derived(groups.find(group => group.id === groupId));
  const membership = $derived(new Map(groups.flatMap(group => group.testIds.map(id => [id,group] as const))));
  async function afterSave(test: TestVersion, target: string | null) {
    if (target) {
      const current = groups.find(group => group.isDefault);
      if (!current) throw new Error('Refresh Test Groups and retry the saved Test assignment.');
      if (target !== current.id) await api.assignTestGroup(project, test.id, target, current.id, 1);
    }
    await Promise.all([loadTests(),loadGroups()]);
    router.go(workspaceHref(project.workspaceId, project.id, test.id, 'overview', target));
  }
  async function move(testId: string, target: string) {
    const current = membership.get(testId);
    if (moving || !current || current.id === target) return;
    moving = testId; moveError = '';
    try { await api.assignTestGroup(project, testId, target, current.id, current.membershipRevisions[testId]!); }
    catch (cause) { moveError = describeFailure(cause, 'Test Group assignment').detail; }
    finally { await loadGroups(); moving = ''; }
  }
  async function loadTests() {
    tests = { state: 'loading' };
    try { tests = { state: 'ready', value: await api.listTests(project.workspaceId, project.id) }; }
    catch (error) { tests = { state: 'failed', failure: describeFailure(error, 'saved Tests') }; }
  }
  onMount(() => { void loadTests(); void loadGroups(); void loadLatestRuns(); });

  // A Test can have several immutable revisions. Show the newest per Test id, keep older ones reachable.
  const latest = $derived.by(() => {
    if (tests.state !== 'ready') return [];
    const byId = new Map<string, TestVersion[]>();
    for (const test of tests.value) byId.set(test.id, [...(byId.get(test.id) ?? []), test]);
    return [...byId.values()].map((versions) => versions.sort((a, b) => b.revision - a.revision))
      .sort((a, b) => (a[0]?.name ?? '').localeCompare(b[0]?.name ?? ''));
  });
  const visibleTests = $derived(groupId ? latest.filter(versions => selectedGroup?.testIds.includes(versions[0]!.id)) : latest);
  const testNames = $derived(new Map(tests.state === 'ready' ? tests.value.map((test) => [`${test.id}@${test.revision}`, test.name] as const) : []));
  const selectedTest = $derived(testId && tests.state === 'ready' ? latest.find(versions => versions[0]?.id === testId)?.[0] ?? null : null);
</script>

<section class="project" aria-labelledby="project-heading">
  <header class="project__head">
    <div>
      <p class="overline">Project</p>
      <h2 id="project-heading">{project.name}</h2>
    </div>
    <p class="mono muted">{project.origin}</p>
  </header>

  <nav class="project-tabs" aria-label="Project pages">
    {#each [['overview', 'Overview'], ['bugs', 'Bugs'], ['accounts', 'Test Accounts'], ['memory', 'Memory']] as [key, label]}
      <a href={workspaceHref(project.workspaceId, project.id, null, key as ProjectTab)} onclick={follow}
        aria-current={(tab === 'skill-review' ? 'memory' : tab) === key ? 'page' : undefined}>{label}</a>
    {/each}
  </nav>

  {#if tab === 'bugs'}
    <ProjectBugsWorkbench
      allowCloudFix={false}
      adapter={{
        listBugs: (f) => api.listProjectBugs(project.id, f),
        getBug: (id) => api.getProjectBug(project.id, id),
        triageBug: (id, input) => api.triageProjectBug(project.id, id, input),
        dispatchFix: (id, mode) => api.dispatchProjectBugFix(project.id, id, mode),
        updateSettings: (nextSettings) => api.updateProjectBugSettings(project.id, nextSettings),
        openRun: (runId) => router.go(runHref(runId)),
      }}
    />
  {:else if tab === 'accounts'}
    <TestAccountsPanel {project} onSavedTest={loadTests} />
  {:else if tab === 'memory' || tab === 'skill-review'}
    {#key tab}<MemoryPanel {project} reviewSkills={tab === 'skill-review'} />{/key}
  {:else}
  <section class="panel" aria-labelledby="groups-heading">
    <div class="panel__head"><h3 id="groups-heading">Test Groups</h3></div>
    <div class="panel__body">
      {#if groupError}<Notice kind="unavailable" title="Test Groups are unavailable" detail={groupError} onRetry={loadGroups} />
      {:else if groupsReady}<TestGroupPicker {project} {groups} {groupId} onChanged={loadGroups} />
      {:else}<p>Loading Test Groups…</p>{/if}
    </div>
  </section>
  <section class="panel" aria-labelledby="tests-heading">
    <div class="panel__head tests__heading">
      <h3 id="tests-heading">Saved Tests {#if tests.state === 'ready'}<span class="count">{visibleTests.length}</span>{/if}</h3>
      {#if !groupId || (groupsReady && selectedGroup)}<TestComposer {project} {groupId} onSaved={afterSave} />{/if}
    </div>
    <div class="panel__body">
      {#if moveError}<p role="alert">{moveError}</p>{/if}
      {#if tests.state === 'loading'}
        <Notice kind="loading" title="Loading saved Tests…" />
      {:else if tests.state === 'failed'}
        <Notice kind={tests.failure.kind} title={tests.failure.title} detail={tests.failure.detail} onRetry={loadTests} />
      {:else if groupId && !groupsReady}<p>Waiting for Test Groups.</p>
      {:else if groupId && !selectedGroup}<p>This Test Group is unavailable in this Project.</p>
      {:else if groupId && !visibleTests.length}<p>No saved Tests in this group.</p>
      {:else if visibleTests.length === 0}
        <Notice kind="empty" title="No saved Tests in this Project yet." detail="Choose New Test to save your first check." />
      {:else}
        <ul class="tests">
          {#each visibleTests as versions (versions[0]?.id)}
            {@const test = versions[0]!}
            {@const selected = test.id === testId}
            {@const last = latestByTest.get(test.id)}
            <li class="test" class:test--selected={selected}>
              <div class="test__head">
                <h4>{test.name}</h4>
                {#if last}
                  <a class="result" href={runHref(last.runId)} onclick={follow}>
                    <StatusBadge size="sm" prefix={'Latest Run · r' + last.testRevision} label={runLabel(last.state)} />
                    <span>Open Run</span>
                  </a>
                {:else if latestStatusKnown}<span class="muted small">{latestStatusAvailable ? 'No Runs yet' : 'Latest Run unavailable'}</span>{/if}
              </div>
              <div class="test__summary">
                {#if last && last.totalSteps}
                  <span>{last.reportedSteps}/{last.totalSteps} steps reported</span>
                  <span>·</span><time datetime={last.createdAt}>{formatTime(last.createdAt)}</time>
                {:else}<span>{test.steps.length} {test.steps.length === 1 ? 'step' : 'steps'}</span>{/if}
                {#each test.memoryRevisions as pin (pin.id)}<span>·</span><span>Memory {pin.id} · revision {pin.revision}</span>{/each}
              </div>
              <div class="test__actions">
                {#key test.revision}<TestRunForm {test} {project} previous={previousCandidate} />{/key}
                <a href={workspaceHref(project.workspaceId, project.id, selected ? null : test.id, 'overview', groupId)} onclick={follow}>{selected ? 'Show all Runs' : 'Runs of this Test'}</a>
              </div>
              <details>
                <summary>Test details</summary>
                <p class="mono muted">{test.id} · revision {test.revision}</p>
              {#if groupsReady && membership.get(test.id)}
                <label class="test__group">Test Group
                  <select aria-label={'Test Group for ' + test.name} value={membership.get(test.id)?.id} disabled={!!moving}
                    onchange={event => move(test.id, event.currentTarget.value)}>
                    {#each groups as group (group.id)}<option value={group.id}>{group.name}</option>{/each}
                  </select>
                </label>
              {/if}
              <ol class="steps">
                {#each test.steps as step (step.id)}
                  <li>
                    <p><strong>{step.label}</strong></p>
                    <dl>
                      <div><dt>Opens</dt><dd class="mono">{pathWithin(step.url, project.origin)}</dd></div>
                      <div><dt>Expects</dt><dd>“{step.expectedText}”</dd></div>
                      <div><dt>Source</dt><dd>“{step.source.excerpt}” on <span class="mono">{pathWithin(step.source.url, project.origin)}</span>, observed {formatTime(step.source.observedAt)}</dd></div>
                    </dl>
                  </li>
                {/each}
              </ol>
              {#if test.memoryRevisions.length}
                <p class="muted small">Uses vocabulary {test.memoryRevisions.map((item) => `${item.id} r${item.revision}`).join(', ')} · context <span class="mono">{shortDigest(test.contextDigest)}</span></p>
              {/if}
              </details>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>

  <RunsList workspaceId={project.workspaceId} projectId={project.id} {testId} testName={selectedTest?.name ?? null} {testNames} onRuns={handleRuns} onRefresh={() => { void loadLatestRuns(); }} />

  {/if}
</section>

<style>
  .project-tabs { display:flex; flex-wrap:wrap; gap:1rem; border-bottom:1px solid var(--line); }
  .project-tabs a { padding:.65rem 0; color:var(--muted); text-decoration:none; }
  .project-tabs a[aria-current] { color:var(--ink); border-bottom:2px solid currentColor; }
  .project { display: grid; gap: 16px; }
  .project__head { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 4px 16px; }
  .project__head h2 { font-size: 22px; line-height: 1.2; }
  .small { font-size: 13px; }
  h4 { margin: 0; color: var(--ink); font: 600 16px / 1.3 var(--font-display); letter-spacing: -0.01em; }
  .tests__heading { flex-wrap:wrap; gap:8px; }
  .tests__heading :global(form) { flex:1 0 100%; }
  .count { font:500 12px var(--font-mono); color:var(--muted); margin-left:6px; }
  .tests { display: grid; margin: 0; padding: 0; list-style: none; }
  .test { display: grid; gap: 6px; padding: 14px 12px; border-bottom: 1px solid var(--line-soft); }
  .result { text-decoration:none; display:inline-flex; align-items:center; gap:8px; font-size:13px; }
  .result > span { text-decoration:underline; }
  .test__summary, .test__actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; font-size:13px; }
  .test__summary { color:var(--muted); }
  .test__actions { gap:16px; margin:5px 0; }
  .test__actions :global(form) { width:100%; }
  details { color:var(--text); font-size:13px; }
  details > :not(summary) { margin-top:10px; }
  summary { width:fit-content; cursor:pointer; color:var(--muted); padding:4px 0; }
  .test:last-child { border-bottom:0; }
  .test--selected { border-color: var(--primary); box-shadow: inset 3px 0 0 var(--primary); }
  .test__head { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 8px 16px; }
  .test__group { display:flex; align-items:center; flex-wrap:wrap; gap:8px; font-size:13px; }
  .test__group select { padding:6px; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); }
  .steps { display: grid; gap: 10px; margin: 0; padding-left: 22px; font-size: 14px; }
  .steps li::marker { color: var(--muted); font-family: var(--font-mono); font-size: 12px; }
  dl { display: grid; gap: 2px; margin: 4px 0 0; }
  dl div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 8px; }
  dt { color: var(--muted); font: 500 11px / 1.9 var(--font-mono); letter-spacing: 0.05em; text-transform: uppercase; }
  dd { margin: 0; overflow-wrap: anywhere; }
  @media (max-width: 520px) { dl div { grid-template-columns: minmax(0, 1fr); gap: 0; } }
</style>
