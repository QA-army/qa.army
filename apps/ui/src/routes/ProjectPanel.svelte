<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { api, describeFailure, type Project, type Run, type TestGroup, type TestVersion } from '../lib/api';
  import { follow, router, workspaceHref, type ProjectTab } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import TestGroupPicker from './TestGroupPicker.svelte';
  import TestComposer from './TestComposer.svelte';
  import RunsList from './RunsList.svelte';
  import TestAccountsPanel from './TestAccountsPanel.svelte';
  import MemoryPanel from './MemoryPanel.svelte';
  import WorkspaceTestCard from './WorkspaceTestCard.svelte';
  import WorkspaceIntegrations from './WorkspaceIntegrations.svelte';

  let { project, testId, groupId, tab, allProjectsHref }: {
    project: Project; testId: string | null; groupId: string | null; tab: ProjectTab; allProjectsHref: string;
  } = $props();

  const destinations: { value: ProjectTab; label: string }[] = [
    { value: 'overview', label: 'Flows' },
    { value: 'accounts', label: 'Test Accounts' },
    { value: 'memory', label: 'Memory' },
    { value: 'integrations', label: 'Integrations' }
  ];

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let tests = $state<Load<TestVersion[]>>({ state: 'loading' });
  let groups = $state<TestGroup[]>([]);
  let groupsReady = $state(false), groupError = $state('');
  let runs = $state<Run[] | null>();
  let moving = $state(''), moveError = $state('');
  let historyRefresh = $state(0);
  let observedRun = false, historyGeneration = 0;

  const sortedRuns = $derived(runs ? [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId)) : []);
  const latestRuns = $derived.by(() => {
    const byId = new Map<string, Run>();
    for (const run of sortedRuns) if (!byId.has(run.admission.testId)) byId.set(run.admission.testId, run);
    return byId;
  });
  const selectedGroup = $derived(groups.find(group => group.id === groupId));
  const membership = $derived(new Map(groups.flatMap(group => group.testIds.map(id => [id, group] as const))));

  $effect(() => {
    if (router.route.name === 'run') observedRun = true;
    else if (observedRun && router.route.name === 'workspace') {
      observedRun = false;
      historyRefresh = ++historyGeneration;
    }
  });

  async function loadGroups() {
    try {
      groups = await api.listTestGroups(project.workspaceId, project.id);
      groupsReady = true;
      groupError = '';
    } catch (cause) {
      groupsReady = false;
      groupError = describeFailure(cause, 'Test Groups').detail;
    }
  }

  async function loadTests() {
    try { tests = { state: 'ready', value: await api.listTests(project.workspaceId, project.id) }; }
    catch (cause) { tests = { state: 'failed', failure: describeFailure(cause, 'saved Tests') }; }
  }

  function sameFlowsRoute(origin: typeof router.route) {
    return router.route === origin && origin.name === 'workspace' && origin.workspaceId === project.workspaceId &&
      origin.projectId === project.id && origin.tab === 'overview';
  }

  async function afterSave(test: TestVersion, target: string | null) {
    const origin = router.route;
    if (target) {
      const current = groups.find(group => group.isDefault);
      if (!current) throw new Error('Refresh Test Groups and retry the saved Test assignment.');
      if (target !== current.id) await api.assignTestGroup(project, test.id, target, current.id, 1);
    }
    await Promise.all([loadTests(), loadGroups()]);
    if (!sameFlowsRoute(origin)) return;
    router.go(workspaceHref(project.workspaceId, project.id, test.id, 'overview', target ?? membership.get(test.id)?.id ?? null));
    const destination = router.route;
    await tick();
    if (sameFlowsRoute(destination)) document.getElementById('workspace-test-' + project.id + '-' + test.id)?.focus();
  }

  async function move(id: string, target: string) {
    const origin = router.route;
    const current = membership.get(id);
    if (moving || !current || current.id === target) return;
    moving = id;
    moveError = '';
    let changed = false;
    try {
      await api.assignTestGroup(project, id, target, current.id, current.membershipRevisions[id]!);
      changed = true;
    } catch (cause) {
      moveError = describeFailure(cause, 'Test Group assignment').detail;
    } finally {
      await loadGroups();
      moving = '';
    }
    if (!changed || !sameFlowsRoute(origin)) return;
    if (id === testId) {
      router.go(workspaceHref(project.workspaceId, project.id, id, 'overview', target), { replace: true });
    }
    const destination = router.route;
    await tick();
    if (!sameFlowsRoute(destination)) return;
    const testLink = document.getElementById('workspace-test-' + project.id + '-' + id);
    const groupLink = document.getElementById('workspace-group-' + project.id + '-' + target);
    (testLink ?? groupLink)?.focus();
  }

  onMount(() => { void loadTests(); void loadGroups(); });

  // Show each current revision once and resolve historical Runs against their original Test names.
  const latest = $derived.by(() => {
    const byId = new Map<string, TestVersion>();
    if (tests.state === 'ready') {
      for (const test of tests.value) {
        if ((byId.get(test.id)?.revision ?? 0) < test.revision) byId.set(test.id, test);
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  });
  const groupedTests = $derived.by(() => {
    const buckets = new Map<string, TestVersion[]>();
    for (const test of latest) {
      const id = membership.get(test.id)?.id ?? '';
      const bucket = buckets.get(id);
      if (bucket) bucket.push(test); else buckets.set(id, [test]);
    }
    return buckets;
  });
  const selectedTest = $derived(latest.find(test => test.id === testId));
  const testNames = $derived(new Map(tests.state === 'ready' ? tests.value.map(test => [test.id + '@' + test.revision, test.name] as const) : []));
  const selectedMembership = $derived(testId ? membership.get(testId) : undefined);
  // A historical or manually edited URL still brings the selected Test into its current group.
  const activeGroupId = $derived(groupId && selectedMembership ? selectedMembership.id : groupId);
  const ungrouped = $derived(groupedTests.get('') ?? []);
  const previous = $derived(sortedRuns[0]?.admission.candidate ?? null);
</script>

<section class="project-content" aria-label={project.name + ' pages'}>
  <nav class="project-tabs" aria-label="Project pages">
    <a href={allProjectsHref} onclick={follow}>All Projects</a>
    {#each destinations as { value, label } (value)}
      <a href={workspaceHref(project.workspaceId, project.id, testId, value, groupId)} onclick={follow}
        aria-current={(tab === 'skill-review' ? 'memory' : tab) === value ? 'page' : undefined}>{label}</a>
    {/each}
  </nav>

  <div class="project-body">
    {#if tab === 'accounts'}
      <TestAccountsPanel {project} onSavedTest={loadTests} />
    {:else if tab === 'memory' || tab === 'skill-review'}
      {#key tab}<MemoryPanel {project} reviewSkills={tab === 'skill-review'} />{/key}
    {:else if tab === 'integrations'}
      <WorkspaceIntegrations />
    {:else}
      <section class="flows" aria-labelledby="groups-heading">
        <div class="flows-head"><h3 id="groups-heading">Test Groups</h3><span class="muted" id="tests-heading">Saved Tests</span></div>
        {#if moveError}<p class="move-error" role="alert">{moveError}</p>{/if}
        {#if tests.state === 'loading'}
          <Notice kind="loading" title="Loading saved Tests…" />
        {:else if tests.state === 'failed'}
          <Notice kind={tests.failure.kind} title={tests.failure.title} detail={tests.failure.detail} onRetry={loadTests} />
        {/if}
        {#if groupError}<Notice kind="unavailable" title="Test Groups are unavailable" detail={groupError} onRetry={loadGroups} />{/if}

        {#snippet listings(items: TestVersion[])}
          <ul class="tests" aria-labelledby="tests-heading">
            {#each items as test (test.id)}
              <WorkspaceTestCard {project} {test} active={test.id === testId} selectedGroupId={activeGroupId}
                group={groupsReady ? membership.get(test.id) : undefined} {groups}
                run={latestRuns.get(test.id) ?? (runs ? null : undefined)} runHistoryFailed={runs === null}
                {previous} moving={!!moving} onMove={move} />
            {/each}
          </ul>
        {/snippet}

        {#if groupsReady}
          <TestGroupPicker {project} {groups} groupId={activeGroupId} onChanged={loadGroups}>
            {#snippet actions()}
              {#if !groupId || selectedGroup || selectedMembership}<TestComposer {project} groupId={activeGroupId} onSaved={afterSave} />{/if}
            {/snippet}
            {#snippet testsInGroup(group: TestGroup)}
              {@const grouped = groupedTests.get(group.id) ?? []}
              {#if grouped.length}
                {@render listings(grouped)}
              {:else if tests.state === 'ready'}
                <p class="empty">No saved Tests in this group.</p>
              {/if}
            {/snippet}
          </TestGroupPicker>
          {#if groupId && !selectedGroup && !selectedMembership}
            <Notice kind="missing" title="Test Group unavailable" detail="Choose a Test Group from this Project." />
          {:else if !groupId && ungrouped.length}
            <section class="ungrouped" aria-label="Unassigned Tests">
              <h4>Unassigned</h4>
              {@render listings(ungrouped)}
            </section>
          {/if}
        {:else if !groupError}
          <Notice kind="loading" title="Loading Test Groups…" />
        {:else if !groupId}
          <TestComposer {project} groupId={null} onSaved={afterSave} />
          {#if latest.length}{@render listings(latest)}{/if}
        {/if}
      </section>
      <details class="history" open={!!selectedTest}>
        <summary>Run history</summary>
        {#key historyRefresh}
          <RunsList workspaceId={project.workspaceId} projectId={project.id} {testId} testName={selectedTest?.name ?? null}
            {testNames} onRuns={rows => { runs = rows; }} />
        {/key}
      </details>
    {/if}
  </div>
</section>

<style>
  .project-content { min-width: 0; }
  .project-tabs { display: flex; flex-wrap: wrap; gap: 0 14px; padding: 0 16px; border-top: 1px solid var(--line-soft); border-bottom: 1px solid var(--line-soft); }
  .project-tabs a { display: inline-flex; align-items: center; min-height: 39px; padding: 5px 2px; color: var(--muted); text-decoration: none; font-size: 13px; font-weight: 600; }
  .project-tabs a:hover { color: var(--ink); }
  .project-tabs a[aria-current] { color: var(--ink); box-shadow: inset 0 -2px var(--focus); }
  .project-body { display: grid; gap: 16px; min-width: 0; padding: 14px 16px 16px; }
  .flows { display: grid; gap: 10px; }
  .flows-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
  .flows-head h3, .ungrouped h4 { margin: 0; color: var(--ink); font: 600 16px / 1.35 var(--font-display); }
  .flows-head span, .empty, .move-error { font-size: 13px; }
  .tests { list-style: none; margin: 0; padding: 0; }
  .tests :global(.test + .test) { border-top: 1px solid var(--line-soft); }
  .empty { margin: 0; padding: 10px 12px; color: var(--muted); }
  .move-error { color: var(--error); margin: 0; }
  .ungrouped { border: 1px solid var(--line-soft); }
  .ungrouped h4 { padding: 8px 12px; border-bottom: 1px solid var(--line-soft); }
  .history { min-width: 0; border-top: 1px solid var(--line-soft); }
  .history > summary { padding: 11px 0; color: var(--ink); font-size: 14px; font-weight: 600; cursor: pointer; }
  @media (max-width: 640px) {
    .project-tabs { gap: 0 9px; padding: 0 10px; }
    .project-tabs a { min-height: 44px; }
    .project-body { padding: 12px 10px; gap: 12px; }
  }
</style>
