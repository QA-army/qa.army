<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Candidate, Project, Run, TestGroup, TestVersion } from '../lib/api';
  import { formatTime, pathWithin, runLabel, shortDigest } from '../lib/model';
  import { follow, runHref, workspaceHref } from '../lib/router.svelte';
  import StatusBadge from '../components/StatusBadge.svelte';
  import TestRunForm from './TestRunForm.svelte';

  let { project, test, active, selectedGroupId, group, groups, run, previous, moving, runHistoryFailed, onMove }: {
    project: Project;
    test: TestVersion;
    active: boolean;
    selectedGroupId: string | null;
    group?: TestGroup;
    groups: TestGroup[];
    run: Run | null | undefined;
    previous: Candidate | null;
    moving: boolean;
    runHistoryFailed: boolean;
    onMove: (testId: string, groupId: string) => Promise<void>;
  } = $props();

  const suffix = $derived(project.id + '-' + test.id);
  const detailsId = $derived('workspace-test-panel-' + suffix);
  const selectedHref = $derived(workspaceHref(project.workspaceId, project.id,
    active ? null : test.id, 'overview', active ? selectedGroupId : group?.id ?? selectedGroupId));
  const reported = $derived(run?.steps.filter(step => ['passed', 'failed', 'error'].includes(step.status)).length ?? 0);

  async function changeGroup(event: Event & { currentTarget: HTMLSelectElement }) {
    const field = event.currentTarget;
    await onMove(test.id, field.value);
    if (field.isConnected && group) field.value = group.id;
  }
</script>

<li class="test" class:test--selected={active} data-test-id={test.id}>
  <header class="test-head">
    <h5>
      <a id={'workspace-test-' + suffix} href={selectedHref} onclick={follow} aria-expanded={active} aria-controls={detailsId}>
        <span class="chevron" aria-hidden="true"></span>{test.name}
      </a>
    </h5>
    {#if run}
      <StatusBadge size="sm" prefix={'Latest Run · r' + run.admission.testRevision} label={runLabel(run.state)} />
    {:else if runHistoryFailed}
      <span class="muted small">Latest Run unavailable</span>
    {:else if run === null}
      <span class="muted small">No Runs yet</span>
    {/if}
  </header>
  <div id={detailsId} class="selection" hidden={!active}>
    <p class="small">Revision {test.revision} · {test.steps.length} {test.steps.length === 1 ? 'step' : 'steps'}</p>
    {#if run}
      <p class="small muted">Latest Run <time datetime={run.createdAt}>{formatTime(run.createdAt)}</time> · {reported}/{run.steps.length} steps reported</p>
    {/if}
  </div>
  <div class="actions">
    {#if run}
      <a id={'workspace-view-run-' + suffix} class="view-run" href={runHref(run.runId)} onclick={follow}
        aria-label={'View run · Latest Run r' + run.admission.testRevision + ' · ' + runLabel(run.state).text + ' · ' + test.name}>View run</a>
    {/if}
    {#key test.revision}
      <TestRunForm {test} {project} {previous} triggerId={'workspace-run-test-' + suffix} />
    {/key}
    <a href={selectedHref} onclick={follow}>{active ? 'Show all Runs' : 'Runs of this Test'}</a>
  </div>

  <details>
    <summary>Test details</summary>
    <p class="mono muted">{test.id} · revision {test.revision}</p>
    {#if group}
      <label class="group-field">Test Group
        <select aria-label={'Test Group for ' + test.name} value={group.id} disabled={moving} onchange={changeGroup}>
          {#each groups as option (option.id)}<option value={option.id}>{option.name}</option>{/each}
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
      <p class="muted small">Uses vocabulary {test.memoryRevisions.map((item) => item.id + ' r' + item.revision).join(', ')} · context <span class="mono">{shortDigest(test.contextDigest)}</span></p>
    {/if}
  </details>
</li>

<style>
  .test { min-width: 0; display: grid; gap: 6px; padding: 10px 12px; background: var(--surface); }
  .test--selected { background: var(--surface-raised); box-shadow: inset 3px 0 var(--primary); }
  .test-head, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .test-head { justify-content: space-between; }
  .test-head h5 { min-width: 0; margin: 0; color: var(--ink); font: 600 16px / 1.3 var(--font-display); }
  .test-head a { display: inline-flex; align-items: baseline; gap: 8px; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
  .test-head a:hover { text-decoration: underline; }
  .chevron { flex: 0 0 6px; height: 6px; border-right: 1px solid currentColor; border-bottom: 1px solid currentColor; transform: rotate(-45deg); }
  a[aria-expanded='true'] .chevron { transform: rotate(45deg); }
  .selection { padding: 4px 0 0 14px; }
  .selection p { margin: 0; }
  .small, .actions, details { font-size: 13px; }
  .actions { padding-left: 14px; }
  .actions :global(form) { flex: 1 0 100%; width: 100%; }
  .actions a { color: var(--ink); }
  .view-run { font-weight: 600; }
  details { padding-left: 14px; min-width: 0; }
  details > :not(summary) { margin-top: 8px; }
  summary { width: fit-content; cursor: pointer; color: var(--muted); padding: 4px 0; }
  .group-field { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  select { padding: 6px; border: 1px solid var(--line); border-radius: 0; color: var(--ink); background: var(--surface); max-width: 100%; }
  .steps { display: grid; gap: 10px; margin: 0; padding-left: 22px; font-size: 14px; }
  .steps li::marker { color: var(--muted); font-family: var(--font-mono); font-size: 12px; }
  dl { display: grid; gap: 2px; margin: 4px 0 0; }
  dl div { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 8px; }
  dt { color: var(--muted); font: 500 11px / 1.9 var(--font-mono); text-transform: uppercase; }
  dd { margin: 0; overflow-wrap: anywhere; }
  @media (max-width: 640px) {
    .test { padding: 8px 10px; }
    .actions a, .actions :global(button) { min-height: 40px; display: inline-flex; align-items: center; }
    dl div { grid-template-columns: 1fr; gap: 0; }
  }
</style>
