<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Workspace, type WorkspaceView } from '../lib/api';
  import { follow, router, workspaceHref, type ProjectTab } from '../lib/router.svelte';
  import Notice from '../components/Notice.svelte';
  import ProjectPanel from './ProjectPanel.svelte';

  let { workspaceId, projectId, testId, groupId, tab }: { workspaceId: string | null; projectId: string | null; testId: string | null; groupId: string | null; tab: ProjectTab } = $props();

  type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let workspaces = $state<Load<Workspace[]>>({ state: 'loading' });
  let view = $state<Load<WorkspaceView>>({ state: 'loading' });
  let heading = $state<HTMLElement>();

  async function loadWorkspaces() {
    workspaces = { state: 'loading' };
    try {
      const list = await api.listWorkspaces();
      workspaces = { state: 'ready', value: list };
      const route = router.route;
      if (route.name === 'workspace' && !route.workspaceId && list.length === 1 && list[0]) {
        router.go(workspaceHref(list[0].id), { replace: true });
      }
    } catch (error) {
      workspaces = { state: 'failed', failure: describeFailure(error, 'the Workspace list') };
    }
  }

  async function loadView(id: string) {
    view = { state: 'loading' };
    try {
      const value = await api.getWorkspace(id);
      view = { state: 'ready', value };
      const route = router.route;
      const allProjects = new URLSearchParams(window.location.search).get('view') === 'projects';
      if (route.name === 'workspace' && route.workspaceId === id && !route.projectId && !allProjects &&
        value.projects.length === 1 && value.projects[0]) {
        router.go(workspaceHref(id, value.projects[0].id), { replace: true });
      }
    } catch (error) {
      view = { state: 'failed', failure: describeFailure(error, 'this Workspace') };
    }
  }

  onMount(() => {
    if (workspaceId) void loadView(workspaceId); else void loadWorkspaces();
    if (router.route.name === 'workspace') heading?.focus();
  });

  const project = $derived(view.state === 'ready' ? view.value.projects.find((item) => item.id === projectId) : undefined);
  const allProjectsHref = $derived(workspaceId ? workspaceHref(workspaceId) + '&view=projects' : workspaceHref());
  $effect(() => {
    if (router.route.name !== 'workspace') return;
    const name = view.state === 'ready' ? view.value.workspace.name : 'Workspace';
    document.title = [project?.name, name, 'QA.army'].filter(Boolean).join(' · ');
  });
</script>

<main id="main" class="workspace">
  {#if !workspaceId}
    <header class="page-head">
      <h1 tabindex="-1" bind:this={heading}>Choose a Workspace</h1>
    </header>
    {#if workspaces.state === 'loading'}
      <Notice kind="loading" title="Loading Workspaces…" />
    {:else if workspaces.state === 'failed'}
      <Notice kind={workspaces.failure.kind} title={workspaces.failure.title} detail={workspaces.failure.detail} onRetry={loadWorkspaces} />
    {:else if workspaces.value.length === 0}
      <Notice kind="empty" title="No Workspaces yet" detail="Save a Workspace through the local API, then reload this page." />
    {:else}
      <ul class="choices">
        {#each workspaces.value as item (item.id)}
          <li><a class="choice" href={workspaceHref(item.id)} onclick={follow}>{item.name}</a></li>
        {/each}
      </ul>
    {/if}
  {:else}
    <header class="page-head">
      <p class="overline">Workspace</p>
      <h1 tabindex="-1" bind:this={heading}>{view.state === 'ready' ? view.value.workspace.name : workspaceId}</h1>
    </header>
    {#if view.state === 'loading'}
      <Notice kind="loading" title="Loading Projects…" />
    {:else if view.state === 'failed'}
      <Notice kind={view.failure.kind} title={view.failure.title} detail={view.failure.detail} onRetry={() => workspaceId && loadView(workspaceId)} />
    {:else}
      <section class="projects" aria-label="Workspace Projects">
        {#if !project}
          <nav class="project-index" aria-label="Workspace pages">
            <a href={allProjectsHref} onclick={follow} aria-current="page">All Projects</a>
          </nav>
        {/if}
        {#if projectId && !project}
          <Notice kind="missing" title="Project unavailable" detail="Choose a Project from this Workspace." />
        {/if}
        {#if view.value.projects.length === 0}
          <Notice kind="empty" title="No Projects yet" detail="Save a Project through the local API." />
        {:else}
          <ul class="project-list">
            {#each view.value.projects as item (item.id)}
              {@const selected = item.id === project?.id}
              <li class="project" class:project--selected={selected}>
                <header class="project-head">
                  <h2>
                    <a href={selected ? allProjectsHref : workspaceHref(workspaceId, item.id)} onclick={follow}
                      aria-expanded={selected} aria-controls={'workspace-project-panel-' + item.id}>
                      <span class="chevron" aria-hidden="true"></span>{item.name}
                    </a>
                  </h2>
                  <p class="mono muted">{item.origin}</p>
                </header>
                <div id={'workspace-project-panel-' + item.id} hidden={!selected}>
                  {#if selected}<ProjectPanel project={item} {testId} {groupId} {tab} {allProjectsHref} />{/if}
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}
  {/if}
</main>

<style>
  .workspace { max-width: 1080px; margin: 0 auto; padding: 32px 24px 56px; }
  .page-head { display: grid; gap: 4px; margin-bottom: 20px; }
  .projects { display: grid; gap: 12px; }
  .project-index { border-bottom: 1px solid var(--line-soft); }
  .project-index a { display: inline-flex; padding: 10px 2px; color: var(--ink); text-decoration: none; box-shadow: inset 0 -2px var(--focus); font-weight: 600; }
  .choices, .project-list { display: grid; gap: 12px; margin: 0; padding: 0; list-style: none; }
  .choices { max-width: 540px; }
  .choice { display: block; padding: 12px 16px; border: 1px solid var(--line-soft); background: var(--surface); color: var(--ink); text-decoration: none; }
  .choice:hover { border-color: var(--line); }
  .project { min-width: 0; border: 1px solid var(--line-soft); background: var(--surface); }
  .project--selected { border-top: 2px solid var(--primary); }
  .project-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; padding: 12px 16px; }
  .project-head h2 { margin: 0; color: var(--ink); font: 600 18px / 1.3 var(--font-display); }
  .project-head a { display: inline-flex; align-items: center; gap: 10px; min-height: 28px; color: inherit; text-decoration: none; }
  .project-head a:hover { text-decoration: underline; }
  .project-head p { margin: 0; font-size: 12px; overflow-wrap: anywhere; }
  .chevron { width: 7px; height: 7px; border-right: 1px solid currentColor; border-bottom: 1px solid currentColor; transform: rotate(-45deg); }
  a[aria-expanded='true'] .chevron { transform: rotate(45deg); }
  @media (max-width: 640px) {
    .workspace { padding: 20px 12px 40px; }
    .page-head { margin-bottom: 14px; }
    .project-head { display: grid; gap: 0; padding: 6px 12px 8px; }
    .project-head a { min-height: 36px; }
    .project-head p { padding-left: 17px; }
  }
</style>
