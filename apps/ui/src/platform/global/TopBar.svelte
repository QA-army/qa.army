<script lang="ts">
  // The shared top bar on #/workspaces and #/runs: brand, Workspaces and Runs, and the theme switch.
  // It brings its own styles (overview.css), so #/runs gets them too. A run opens as a dialog over
  // one of those pages, so this bar shows, blurred and inert, behind it.
  import { onMount } from 'svelte';
  import './overview.css';
  import { RUNS_HASH, WORKSPACES_HASH } from '../lib/routes.ts';
  import { currentTheme, setTheme, syncStoredTheme, type Theme } from '../lib/theme.ts';

  let {
    current,
    workspacesHref = WORKSPACES_HASH,
    runsHref = RUNS_HASH,
    brand = 'qa-army-platform',
    onNavigate,
  }: {
    current: 'workspaces' | 'runs';
    workspacesHref?: string;
    runsHref?: string;
    brand?: string;
    onNavigate?: (href: string) => void;
  } = $props();
  // The stored choice, applied as the bar mounts (another tab may have changed it).
  let theme = $state<Theme>(syncStoredTheme());

  // The run summary over this page has its own toggle; follow it so this label never goes stale.
  onMount(() => {
    const watch = new MutationObserver(() => { theme = currentTheme(); });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => watch.disconnect();
  });

  function toggleTheme() {
    theme = theme === 'light' ? 'dark' : 'light';
    setTheme(theme);
  }

  function handleLink(event: MouseEvent, href: string) {
    if (!onNavigate || href.startsWith('#') || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    onNavigate(href);
  }
</script>

<header class="gw-topbar">
  <div class="gw-topbar__inner">
    <a class="gw-brand" href={workspacesHref} aria-label="{brand}, Workspaces" onclick={(event) => handleLink(event, workspacesHref)}>
      <span class="gw-brand__mark" aria-hidden="true">QA</span>
      <span>{brand}</span>
    </a>
    <nav class="gw-topnav" aria-label="Main">
      <a href={workspacesHref} aria-current={current === 'workspaces' ? 'page' : undefined} onclick={(event) => handleLink(event, workspacesHref)}>Workspaces</a>
      <a href={runsHref} aria-current={current === 'runs' ? 'page' : undefined} onclick={(event) => handleLink(event, runsHref)}>Runs</a>
    </nav>
    <button class="gw-theme" type="button" onclick={toggleTheme} aria-label="Use {theme === 'light' ? 'dark' : 'light'} mode">
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9Z" /></svg>
      {theme === 'light' ? 'Dark' : 'Light'}
    </button>
  </div>
</header>
