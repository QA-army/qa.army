<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { api, describeFailure, type Project, type TestGroup } from '../lib/api';
  import { follow, router, workspaceHref } from '../lib/router.svelte';
  let { project, groups, groupId, onChanged }: {
    project: Project; groups: TestGroup[]; groupId: string | null; onChanged: () => Promise<void>;
  } = $props();
  let creating = $state(false), busy = $state(false), name = $state(''), error = $state('');
  let draftId = '';
  function href(id: string | null) { return workspaceHref(project.workspaceId, project.id, null, 'overview', id); }
  async function create(event: SubmitEvent) {
    event.preventDefault(); if (busy || !name.trim()) return;
    busy = true; error = '';
    try {
      const group = await api.saveTestGroup(project, draftId, { name: name.trim() });
      await onChanged(); router.go(href(group.id)); creating = false; name = '';
    } catch (cause) { error = describeFailure(cause, 'Test Group').detail; }
    finally { busy = false; }
  }
</script>
<div class="picker">
<nav aria-label="Test Groups">
  <a href={href(null)} onclick={follow} aria-current={!groupId ? 'page' : undefined}>All Tests</a>
  {#each groups as group (group.id)}
    <a href={href(group.id)} onclick={follow} aria-current={group.id === groupId ? 'page' : undefined}>
      {group.name} <span>{group.testIds.length}</span>
    </a>
  {/each}
</nav>
{#if creating}
  <form onsubmit={create}>
    <label>Group name<input required maxlength="100" bind:value={name} disabled={busy} /></label>
    <button class="button" disabled={busy}>Create group</button>
    <button type="button" class="button" disabled={busy} onclick={() => {creating = false; error = '';}}>Cancel</button>
  </form>
{:else}
  <button class="button" onclick={() => {creating = true; name = ''; draftId = 'tgr_' + crypto.randomUUID().replaceAll('-', '');}}>New group</button>
{/if}
</div>
{#if error}<p role="alert">{error}</p>{/if}
<style>
  .picker { display:flex; flex-wrap:wrap; align-items:center; gap:8px 16px; justify-content:space-between; }
  nav, form { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  nav a { display:inline-flex; gap:7px; align-items:center; padding:7px 10px; color:var(--ink); text-decoration:none; border:1px solid var(--line-soft); }
  a[aria-current] { border-color:var(--line); box-shadow:inset 0 -2px var(--primary); }
  span { color:var(--muted); font-family:var(--font-mono); }
  label { display:flex; gap:8px; align-items:center; } input { padding:6px; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); min-width:0; }
</style>
