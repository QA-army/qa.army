<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { api, describeFailure, type Project, type TestGroup } from '../lib/api';
  import { follow, router, workspaceHref } from '../lib/router.svelte';

  let { project, groups, groupId, onChanged, testsInGroup, actions }: {
    project: Project;
    groups: TestGroup[];
    groupId: string | null;
    onChanged: () => Promise<void>;
    testsInGroup: Snippet<[TestGroup]>;
    actions: Snippet;
  } = $props();

  let creating = $state(false), busy = $state(false), name = $state(''), error = $state('');
  let nameInput = $state<HTMLInputElement>();
  let newGroup = $state<HTMLButtonElement>();
  let draftId = '';
  const href = (id: string | null) => workspaceHref(project.workspaceId, project.id, null, 'overview', id);
  const linkId = (id: string) => 'workspace-group-' + project.id + '-' + id;

  async function begin() {
    draftId = 'tgr_' + crypto.randomUUID().replaceAll('-', '');
    creating = true; name = ''; error = '';
    await tick();
    nameInput?.focus();
  }

  async function cancel() {
    creating = false; error = '';
    await tick();
    newGroup?.focus();
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    const origin = router.route;
    busy = true; error = '';
    try {
      const group = await api.saveTestGroup(project, draftId, { name: name.trim() });
      await onChanged();
      creating = false; name = '';
      if (router.route !== origin || origin.name !== 'workspace' || origin.workspaceId !== project.workspaceId ||
        origin.projectId !== project.id || origin.tab !== 'overview') return;
      router.go(href(group.id));
      const destination = router.route;
      await tick();
      if (router.route === destination) document.getElementById(linkId(group.id))?.focus();
    } catch (cause) {
      error = describeFailure(cause, 'Test Group').detail;
    } finally { busy = false; }
  }
</script>

<nav class="picker" aria-label="Test Groups">
  <div class="picker-actions">
    <a class="all-tests" href={href(null)} onclick={follow} aria-current={!groupId ? 'page' : undefined}>All Tests</a>
    {@render actions()}
    {#if !creating}
      <button class="button" bind:this={newGroup} onclick={begin}>New group</button>
    {/if}
  </div>
  {#if creating}
    <form onsubmit={create} aria-label="New Test Group">
      <label>Group name<input required maxlength="100" bind:value={name} bind:this={nameInput} disabled={busy} /></label>
      <button class="button button--primary" disabled={busy}>Create group</button>
      <button type="button" class="button" disabled={busy} onclick={cancel}>Cancel</button>
    </form>
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
  <ul class="groups">
    {#each groups as group (group.id)}
      {@const expanded = !groupId || group.id === groupId}
      <li class:group--current={group.id === groupId}>
        <h4>
          <a id={linkId(group.id)} class="group-link" href={href(group.id)} onclick={follow} aria-expanded={expanded}
            aria-controls={linkId(group.id) + '-tests'} aria-current={group.id === groupId ? 'page' : undefined}>
            <span class="chevron" aria-hidden="true"></span><span>{group.name}</span>
            <span class="count">{group.testIds.length}</span>
          </a>
        </h4>
        <div id={linkId(group.id) + '-tests'} hidden={!expanded}>
          {#if expanded}{@render testsInGroup(group)}{/if}
        </div>
      </li>
    {/each}
  </ul>
</nav>

<style>
  .picker { display: grid; gap: 10px; }
  .picker-actions, form { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .picker-actions :global(form) { flex: 1 0 100%; max-width: none; order: 1; }
  .all-tests { display: inline-flex; align-items: center; min-height: 34px; padding: 4px 8px; border: 1px solid var(--line-soft); color: var(--ink); text-decoration: none; }
  .all-tests[aria-current] { background: var(--surface-subtle); box-shadow: inset 0 -2px var(--focus); }
  .groups { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .groups > li { min-width: 0; border: 1px solid var(--line-soft); }
  .groups > li.group--current { border-color: var(--focus); }
  h4 { margin: 0; }
  .group-link { display: grid; grid-template-columns: 8px minmax(0,1fr) auto; align-items: center; gap: 10px; padding: 10px 12px; background: var(--surface-subtle); color: var(--ink); font-weight: 600; text-decoration: none; }
  .group-link:hover { background: var(--progress-surface); }
  .group-link[aria-expanded='true'] { border-bottom: 1px solid var(--line-soft); }
  .chevron { width: 7px; height: 7px; border-right: 1px solid currentColor; border-bottom: 1px solid currentColor; transform: rotate(-45deg); }
  a[aria-expanded='true'] .chevron { transform: rotate(45deg); }
  .count { color: var(--muted); font: 500 12px var(--font-mono); }
  label { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  input { padding: 7px; border: 1px solid var(--line); border-radius: 0; background: var(--surface); color: var(--ink); min-width: 0; }
  @media (max-width: 640px) {
    .group-link { min-height: 44px; }
    .all-tests, .picker-actions :global(button) { min-height: 40px; }
  }
</style>
