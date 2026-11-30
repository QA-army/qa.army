<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { follow, router, workspaceHref } from './lib/router.svelte';
  import WorkspacePage from './routes/WorkspacePage.svelte';
  import RunPage from './routes/RunPage.svelte';

  let { synthetic = false }: { synthetic?: boolean } = $props();
  const route = $derived(router.route);
  const workspace = $derived(router.workspace);
  function openRun(node: HTMLDialogElement) {
    node.showModal();
    return { destroy: () => node.close() };
  }
</script>

<a class="skip" href="#main">Skip to content</a>
{#if synthetic}
  <p class="synthetic" role="note"><strong>Synthetic preview.</strong> Data comes from the contract's example fixtures, not a real Run. It proves nothing about real execution or evidence.</p>
{/if}
<header class="top">
  <a class="brand" href={workspaceHref()} onclick={follow}><span class="brand__mark" aria-hidden="true"></span>QA.army</a>
  <nav aria-label="Primary">
    <a href={workspaceHref()} onclick={follow} aria-current={route.name === 'workspace' ? 'page' : undefined}>Workspace</a>
  </nav>
</header>

{#if workspace}
  {#key workspace.workspaceId}
    <WorkspacePage workspaceId={workspace.workspaceId} projectId={workspace.projectId} testId={workspace.testId} groupId={workspace.groupId} tab={workspace.tab} />
  {/key}
{/if}
{#if route.name === 'run'}
  {#key route.runId}
    {#if workspace}
      <dialog class="workbench" aria-label="Run detail" use:openRun oncancel={(event) => { event.preventDefault(); router.closeRun(workspaceHref()); }}>
        <RunPage runId={route.runId} inDialog />
      </dialog>
    {:else}
      <RunPage runId={route.runId} />
    {/if}
  {/key}
{:else if route.name === 'notfound'}
  <main id="main" class="missing" tabindex="-1">
    <h1>Page not found</h1>
    <p>No QA.army page lives at <code>{route.path}</code>.</p>
    <a class="button" href={workspaceHref()} onclick={follow}>Open Workspace</a>
  </main>
{/if}

<style>
  dialog.workbench { width: min(1440px, calc(100vw - 48px)); max-width: none; height: calc(100dvh - 48px); max-height: none; padding: 0; margin: auto; color: var(--text); background: var(--background); border: 1px solid var(--line); overscroll-behavior: contain; }
  .workbench::backdrop { background: rgb(11 11 14 / 48%); }
  :global(body:has(dialog.workbench[open])) { overflow: hidden; }
  @media (max-width: 700px) { dialog.workbench { width: 100%; height: 100dvh; border: 0; } }
  .skip { position: absolute; left: 8px; top: -48px; z-index: 10; padding: 8px 12px; background: var(--ink); color: var(--background); }
  .skip:focus { top: 8px; }
  .synthetic { padding: 8px 16px; background: var(--warning-surface); color: var(--warning); font-size: 14px; border-bottom: 1px solid var(--warning); }
  .synthetic strong { color: inherit; }
  .top { display: flex; align-items: center; gap: 24px; padding: 0 24px; min-height: 52px; border-bottom: 1px solid var(--line); background: var(--surface); }
  .brand { display: inline-flex; align-items: center; gap: 8px; color: var(--ink); font: 600 18px / 1 var(--font-display); letter-spacing: -0.02em; text-decoration: none; }
  .brand__mark { width: 12px; height: 12px; background: var(--primary); }
  nav { display: flex; gap: 16px; }
  nav a { padding: 14px 0; color: var(--muted); font: 600 12px / 1.4 var(--font-body); text-decoration: none; }
  nav a[aria-current='page'] { color: var(--ink); box-shadow: inset 0 -2px 0 var(--primary); }
  nav a:hover { color: var(--ink); }
  .missing { display: grid; gap: 12px; justify-items: start; max-width: 720px; margin: 0 auto; padding: 48px 16px; }
  @media (max-width: 640px) { .top { padding: 0 16px; gap: 16px; } }
</style>
