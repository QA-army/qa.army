<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { follow, router, workspaceHref } from './lib/router.svelte';
  import WorkspacePage from './routes/WorkspacePage.svelte';
  import RunPage from './routes/RunPage.svelte';
  import PlatformApp from './platform/App.svelte';

  let { synthetic = false }: { synthetic?: boolean } = $props();
  const route = $derived(router.route);
  const isPlatformHash = (hash: string) => hash.startsWith('#/workspaces') || hash.startsWith('#/runs');
  let platformMode = $state(typeof window !== 'undefined' && isPlatformHash(window.location.hash));
  onMount(() => {
    const sync = () => { platformMode = isPlatformHash(window.location.hash); };
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  });
</script>

{#if platformMode}
  <PlatformApp />
{:else}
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

{#if route.name === 'workspace'}
  {#key `${route.workspaceId}`}
    <WorkspacePage workspaceId={route.workspaceId} projectId={route.projectId} testId={route.testId} groupId={route.groupId} tab={route.tab} wtab={route.wtab} />
  {/key}
{:else if route.name === 'run'}
  {#key route.runId}<RunPage runId={route.runId} />{/key}
{:else}
  <main id="main" class="missing" tabindex="-1">
    <h1>Page not found</h1>
    <p>No QA.army page lives at <code>{route.path}</code>.</p>
    <a class="button" href={workspaceHref()} onclick={follow}>Open Workspace</a>
  </main>
{/if}
{/if}

<style>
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
