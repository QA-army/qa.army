<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Workspace, type WorkspaceView } from '../lib/api';
  import { follow, router, workspaceHref, type ProjectTab, type WorkspaceTab } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import ProjectPanel from './ProjectPanel.svelte';
  import MemoryPanel from './MemoryPanel.svelte';
  import TestAccountsPanel from './TestAccountsPanel.svelte';

  let { workspaceId, projectId, testId, groupId, tab, wtab = 'projects' }: { workspaceId: string | null; projectId: string | null; testId: string | null; groupId: string | null; tab: ProjectTab; wtab?: WorkspaceTab } = $props();

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let workspaces = $state<Load<Workspace[]>>({ state: 'loading' });
  let view = $state<Load<WorkspaceView>>({ state: 'loading' });
  let heading = $state<HTMLElement | null>(null);

  async function loadWorkspaces() {
    workspaces = { state: 'loading' };
    try {
      const list = await api.listWorkspaces();
      workspaces = { state: 'ready', value: list };
      // One Workspace is the common self-hosted case: open it directly.
      const only = list[0];
      if (!workspaceId && list.length === 1 && only) router.go(workspaceHref(only.id, projectId, testId, tab, groupId, wtab), { replace: true });
    } catch (error) {
      workspaces = { state: 'failed', failure: describeFailure(error, 'the Workspace list') };
    }
  }

  async function loadView(id: string) {
    view = { state: 'loading' };
    try {
      const value = await api.getWorkspace(id);
      view = { state: 'ready', value };
      const only = value.projects[0];
      if (!projectId && wtab === 'projects' && value.projects.length === 1 && only) router.go(workspaceHref(id, only.id), { replace: true });
    } catch (error) {
      view = { state: 'failed', failure: describeFailure(error, 'this Workspace') };
    }
  }

  onMount(() => {
    if (workspaceId) void loadView(workspaceId); else void loadWorkspaces();
    heading?.focus();
  });

  const project = $derived(view.state === 'ready' ? view.value.projects.find((item) => item.id === projectId) ?? null : null);
  $effect(() => {
    const name = view.state === 'ready' ? view.value.workspace.name : 'Workspace';
    document.title = `${project ? `${project.name} · ` : ''}${name} · QA.army`;
  });
</script>

<main id="main" class="workspace">
  {#if !workspaceId}
    <header class="page-head">
      <p class="overline">Workspace</p>
      <h1 tabindex="-1" bind:this={heading}>Choose a Workspace</h1>
    </header>
    {#if workspaces.state === 'loading'}
      <Notice kind="loading" title="Loading Workspaces…" />
    {:else if workspaces.state === 'failed'}
      <Notice kind={workspaces.failure.kind} title={workspaces.failure.title} detail={workspaces.failure.detail} onRetry={loadWorkspaces} />
    {:else if workspaces.value.length === 0}
      <Notice kind="empty" title="No Workspaces yet." detail="Save a Workspace through the local API or CLI (PUT /v1/workspaces/{workspaceId}), then reload this page." />
    {:else}
      <ul class="choices">
        {#each workspaces.value as item (item.id)}
          <li><a class="choice" href={workspaceHref(item.id, projectId, testId, tab, groupId, wtab)} onclick={follow}><strong>{item.name}</strong></a></li>
        {/each}
      </ul>
    {/if}
  {:else}
    <header class="page-head">
      <p class="overline">Workspace</p>
      <h1 tabindex="-1" bind:this={heading}>{view.state === 'ready' ? view.value.workspace.name : workspaceId}</h1>
    </header>
    <nav class="workspace-tabs" aria-label="Workspace pages">
      <a href={workspaceHref(workspaceId, projectId, null, 'overview', null, 'projects')} onclick={follow} aria-current={wtab === 'projects' ? 'page' : undefined}>Projects</a>
      <a href={workspaceHref(workspaceId, null, null, 'overview', null, 'memory')} onclick={follow} aria-current={wtab === 'memory' || wtab === 'skill-review' ? 'page' : undefined}>Workspace Memory</a>
      <a href={workspaceHref(workspaceId, null, null, 'overview', null, 'accounts')} onclick={follow} aria-current={wtab === 'accounts' ? 'page' : undefined}>Workspace Test Accounts</a>
    </nav>
    {#if view.state === 'loading'}
      <Notice kind="loading" title="Loading Projects…" />
    {:else if view.state === 'failed'}
      <Notice kind={view.failure.kind} title={view.failure.title} detail={view.failure.detail} onRetry={() => workspaceId && loadView(workspaceId)} />
    {:else if wtab === 'memory' || wtab === 'skill-review'}
      {#key wtab}<MemoryPanel workspaceId={view.value.workspace.id} projects={view.value.projects} reviewSkills={wtab === 'skill-review'} />{/key}
    {:else if wtab === 'accounts'}
      <TestAccountsPanel workspaceId={view.value.workspace.id} projects={view.value.projects} />
    {:else}
      <div class="layout">
        {#if view.value.projects.length}
          <label class="project-select">Project
            <select value={projectId ?? ''} onchange={event => router.go(workspaceHref(workspaceId, event.currentTarget.value))}>
              {#if !projectId}<option value="">Choose a Project</option>{/if}
              {#each view.value.projects as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
            </select>
          </label>
        {/if}
        <nav class="projects panel" aria-labelledby="projects-heading">
          <div class="panel__head"><h2 id="projects-heading">Projects</h2><span class="overline">{view.value.projects.length}</span></div>
          {#if view.value.projects.length === 0}
            <p class="panel__body muted">This Workspace has no Projects yet. Save one through the local API or CLI.</p>
          {:else}
            <ul>
              {#each view.value.projects as item (item.id)}
                <li>
                  <a href={workspaceHref(workspaceId, item.id)} onclick={follow} aria-current={item.id === projectId ? 'page' : undefined}>
                    <strong>{item.name}</strong>
                    <span class="mono muted">{item.origin}</span>
                  </a>
                </li>
              {/each}
            </ul>
          {/if}
        </nav>
        <div class="detail">
          {#if project}
            {#key project.id}<ProjectPanel {project} {testId} {groupId} {tab} />{/key}
          {:else if projectId}
            <Notice kind="missing" title="That Project is not in this Workspace." detail={`No Project with id ${projectId} is visible to you here. Choose one from the list.`} />
          {:else if view.value.projects.length > 0}
            <Notice kind="empty" title="Choose a Project to see its saved Tests and Runs." />
          {/if}
        </div>
      </div>
    {/if}
  {/if}
</main>

<style>
  .project-select { display:none; }
  .workspace { max-width: 1280px; margin: 0 auto; padding: 32px 24px 64px; }
  .page-head { display: grid; gap: 4px; margin-bottom: 16px; }
  .workspace-tabs { display: flex; flex-wrap: wrap; gap: 1rem; border-bottom: 1px solid var(--line); margin-bottom: 24px; }
  .workspace-tabs a { padding: .65rem 0; color: var(--muted); text-decoration: none; font-weight: 600; font-size: 13px; }
  .workspace-tabs a[aria-current] { color: var(--ink); border-bottom: 2px solid currentColor; }
  .choices { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; max-width: 560px; }
  .choice { display: grid; gap: 2px; padding: 12px 16px; background: var(--surface-raised); border: 1px solid var(--line-soft); color: var(--ink); text-decoration: none; }
  .choice:hover { border-color: var(--line); }
  .layout { display: grid; grid-template-columns: minmax(220px, 280px) minmax(0, 1fr); gap: 24px; align-items: start; }
  .projects ul { margin: 0; padding: 0; list-style: none; }
  .projects li + li { border-top: 1px solid var(--line-soft); }
  .projects a { display: grid; gap: 2px; padding: 12px 16px; color: var(--ink); text-decoration: none; }
  .projects a:hover { background: var(--surface-subtle); }
  .projects a[aria-current='page'] { background: var(--progress-surface); box-shadow: inset 3px 0 0 var(--primary); }
  .projects a[aria-current='page'] strong { color: var(--ink); }
  .detail { min-width: 0; }
  @media (max-width: 860px) {
    .project-select { display:flex; align-items:center; gap:12px; font-size:14px; font-weight:600; }
    .project-select select { max-width:100%; min-width:0; padding:7px 10px; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); }
    .project-select + .projects { display:none; }
    .page-head { margin-bottom:12px; }
    .workspace { padding: 20px 16px 48px; }
    .layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  }
</style>
