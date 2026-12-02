<script lang="ts">
  import { onMount } from 'svelte';
  import GlobalOverview from './global/GlobalOverview.svelte';
  import RunsList from './RunsList.svelte';
  import RunView from './RunView.svelte';
  import { currentRoute, parseRoute, type Route } from './lib/routes.ts';

  const start = currentRoute();
  let route = $state<Route>(start);
  /** The page shown before this one, so a run page can close back to it. Null after a direct link or a reload. */
  let from = $state.raw<Route | null>(null);
  // A run opens over the page it was opened from, which stays mounted under the run dialog's
  // blurred backdrop. After a direct link or a reload, that is the run list, where the run closes to.
  const RUN_LIST: Route = { name: 'runs', testId: null };
  let behind = $state.raw<Route>(start.name === 'run' ? RUN_LIST : start);

  onMount(() => {
    const follow = (event: HashChangeEvent) => {
      const mark = event.oldURL.indexOf('#');
      from = mark === -1 ? null : parseRoute(event.oldURL.slice(mark));
      route = currentRoute();
      if (route.name !== 'run') behind = route;
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  });
</script>

<!-- RunsList loads once, so a new ?testId= mounts a fresh one. GlobalOverview follows ?test= itself. -->
{#if behind.name === 'runs'}
  {#key behind.testId}<RunsList testId={behind.testId} />{/key}
{:else if behind.name === 'workspaces'}
  <GlobalOverview focus={behind.testId} />
{/if}
{#if route.name === 'run'}
  {#key route.runId}<RunView runId={route.runId} {from} />{/key}
{/if}
