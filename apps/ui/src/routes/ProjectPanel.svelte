<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Memory, type Project, type Run, type TestGroup, type TestVersion } from '../lib/api';
  import { formatTime, pathWithin, runLabel, shortDigest } from '../lib/model';
  import { follow, router, runHref, workspaceHref, type ProjectTab } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';
  import TestGroupPicker from './TestGroupPicker.svelte';
  import TestComposer from './TestComposer.svelte';
  import TestRunForm from './TestRunForm.svelte';
  import RunsList from './RunsList.svelte';
  import TestAccountsPanel from './TestAccountsPanel.svelte';
  import MemoryPanel from './MemoryPanel.svelte';

  let { project, testId, groupId, tab }: { project: Project; testId: string | null; groupId: string | null; tab: ProjectTab } = $props();

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let tests = $state<Load<TestVersion[]>>({ state: 'loading' });
  let memory = $state<Load<Memory[]>>({ state: 'loading' });

  let runs = $state<Run[] | null | undefined>(undefined);
  const sortedRuns = $derived(runs ? [...runs].sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId)) : []);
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
      if (target !== current.id) await api.assignTestGroup(project, test.id, target, current.id);
    }
    await Promise.all([loadTests(),loadGroups()]);
    router.go(workspaceHref(project.workspaceId, project.id, test.id, 'overview', target));
  }
  async function move(testId: string, target: string) {
    const current = membership.get(testId);
    if (moving || !current || current.id === target) return;
    moving = testId; moveError = '';
    try { await api.assignTestGroup(project, testId, target, current.id); }
    catch (cause) { moveError = describeFailure(cause, 'Test Group assignment').detail; }
    finally { await loadGroups(); moving = ''; }
  }
  async function loadTests() {
    tests = { state: 'loading' };
    try { tests = { state: 'ready', value: await api.listTests(project.workspaceId, project.id) }; }
    catch (error) { tests = { state: 'failed', failure: describeFailure(error, 'saved Tests') }; }
  }
  async function loadMemory() {
    memory = { state: 'loading' };
    try { memory = { state: 'ready', value: await api.listMemory(project.workspaceId, project.id) }; }
    catch (error) { memory = { state: 'failed', failure: describeFailure(error, 'Project vocabulary') }; }
  }
  onMount(() => { void loadTests(); void loadMemory(); void loadGroups(); });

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
  const memoryOrder = { approved: 0, proposed: 1, superseded: 2, archived: 3 } as const;
  const vocabulary = $derived(memory.state === 'ready' ? memory.value.filter((entry) => !entry.kind).sort((a, b) => (memoryOrder[a.state] ?? 3) - (memoryOrder[b.state] ?? 3) || a.id.localeCompare(b.id) || b.revision - a.revision) : []);
  const memoryLabel = (state: Memory['state']) => state === 'approved' ? { text: 'Approved', tone: 'success' as const }
    : state === 'proposed' ? { text: 'Proposed · not approved', tone: 'warning' as const }
    : { text: state === 'archived' ? 'Archived' : 'Superseded', tone: 'neutral' as const };
  const selectedTest = $derived(testId && tests.state === 'ready' ? tests.value.find((test) => test.id === testId) ?? null : null);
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
    {#each [['overview', 'Overview'], ['accounts', 'Test Accounts'], ['memory', 'Memory']] as [key, label]}
      <a href={workspaceHref(project.workspaceId, project.id, null, key as ProjectTab)} onclick={follow}
        aria-current={(tab === 'skill-review' ? 'memory' : tab) === key ? 'page' : undefined}>{label}</a>
    {/each}
  </nav>

  {#if tab === 'accounts'}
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
    <div class="panel__head">
      <h3 id="tests-heading">Saved Tests</h3>
      {#if tests.state === 'ready'}<span class="overline">{visibleTests.length}</span>{/if}
    </div>
    <div class="panel__body">
      {#if !groupId || (groupsReady && selectedGroup)}<TestComposer {project} {groupId} onSaved={afterSave} />{/if}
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
            {@const last = sortedRuns.find(run => run.admission.testId === test.id)}
            <li class="test" class:test--selected={selected}>
              <div class="test__head">
                <div>
                  <h4>{test.name}</h4>
                  <p class="mono muted">{test.id} · revision {test.revision}{versions.length > 1 ? ` · ${versions.length - 1} earlier revision${versions.length > 2 ? 's' : ''}` : ''}</p>
                </div>
                <a class="button" href={workspaceHref(project.workspaceId, project.id, selected ? null : test.id, 'overview', groupId)} onclick={follow}>{selected ? 'Show all Runs' : 'Runs of this Test'}</a>
              </div>
              {#if groupsReady && membership.get(test.id)}
                <label class="test__group">Test Group
                  <select aria-label={'Test Group for ' + test.name} value={membership.get(test.id)?.id} disabled={!!moving}
                    onchange={event => move(test.id, event.currentTarget.value)}>
                    {#each groups as group (group.id)}<option value={group.id}>{group.name}</option>{/each}
                  </select>
                </label>
              {/if}
              {#if last}
                <a href={runHref(last.runId)} onclick={follow}><StatusBadge size="sm" prefix={'Latest Run · r' + last.admission.testRevision} label={runLabel(last.state)} /></a>
              {:else if runs !== undefined}<span class="muted small">{runs ? 'No Runs yet' : 'Latest Run unavailable'}</span>{/if}
              {#key test.revision}<TestRunForm {test} {project} previous={sortedRuns[0]?.admission.candidate ?? null} />{/key}
              <p class="test__verifies">
                Verifies {test.steps.length === 1 ? 'that' : `${test.steps.length} steps:`}
                {#each test.steps as step, index (step.id)}{index > 0 ? '; ' : ''}<span class="mono">{pathWithin(step.url, project.origin)}</span> shows “{step.expectedText}”{/each}.
              </p>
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
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>

  <RunsList workspaceId={project.workspaceId} projectId={project.id} {testId} testName={selectedTest?.name ?? null} {testNames} onRuns={rows => { runs = rows; }} />
  <section class="panel" aria-labelledby="vocabulary-heading">
    <div class="panel__head">
      <h3 id="vocabulary-heading">Observed vocabulary</h3>
      <span class="muted small">What this product calls things, with where it was observed.</span>
    </div>
    <div class="panel__body">
      {#if memory.state === 'loading'}
        <Notice kind="loading" title="Loading vocabulary…" />
      {:else if memory.state === 'failed'}
        <Notice kind={memory.failure.kind} title={memory.failure.title} detail={memory.failure.detail} onRetry={loadMemory} />
      {:else if vocabulary.length === 0}
        <Notice kind="empty" title="No vocabulary recorded for this Project." detail="Tests still show the text each step expects, with its observed source." />
      {:else}
        <ul class="vocab">
          {#each vocabulary as item (`${item.id}@${item.revision}`)}
            <li class:vocab--inactive={item.state !== 'approved'}>
              <div class="vocab__row">
                <p class="vocab__text">{item.text}</p>
                <StatusBadge size="sm" label={memoryLabel(item.state)} prefix="Vocabulary state" />
              </div>
              <p class="mono muted">{item.id} · revision {item.revision}</p>
              {#if item.sources.length}
                <ul class="sources" aria-label="Observed sources">
                  {#each item.sources as source (source.digest + source.url)}
                    <li>“{source.excerpt}” <span class="muted">on</span> <span class="mono">{pathWithin(source.url, project.origin)}</span> <span class="muted">· observed {formatTime(source.observedAt)} · digest <span class="mono">{shortDigest(source.digest)}</span></span></li>
                  {/each}
                </ul>
              {:else}
                <p class="muted small">No observed source recorded.</p>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>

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
  .vocab, .tests, .sources { margin: 0; padding: 0; list-style: none; }
  .vocab { display: grid; gap: 12px; }
  .vocab > li { display: grid; gap: 4px; padding-left: 12px; box-shadow: inset 2px 0 0 var(--primary); }
  .vocab > li.vocab--inactive { box-shadow: inset 2px 0 0 var(--line-soft); }
  .vocab__row { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 8px; }
  .vocab__text { color: var(--ink); font-weight: 500; }
  .sources { display: grid; gap: 2px; font-size: 13px; }
  .tests { display: grid; gap: 12px; }
  .test { display: grid; gap: 10px; padding: 14px; border: 1px solid var(--line-soft); background: var(--surface-raised); }
  .test--selected { border-color: var(--primary); box-shadow: inset 3px 0 0 var(--primary); }
  .test__head { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: 8px 16px; }
  .test__group { display:flex; align-items:center; flex-wrap:wrap; gap:8px; font-size:13px; }
  .test__group select { padding:6px; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); }
  .test__verifies { color: var(--text); font-size: 14px; }
  .steps { display: grid; gap: 10px; margin: 0; padding-left: 22px; font-size: 14px; }
  .steps li::marker { color: var(--muted); font-family: var(--font-mono); font-size: 12px; }
  dl { display: grid; gap: 2px; margin: 4px 0 0; }
  dl div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 8px; }
  dt { color: var(--muted); font: 500 11px / 1.9 var(--font-mono); letter-spacing: 0.05em; text-transform: uppercase; }
  dd { margin: 0; overflow-wrap: anywhere; }
  @media (max-width: 520px) { dl div { grid-template-columns: minmax(0, 1fr); gap: 0; } }
</style>
