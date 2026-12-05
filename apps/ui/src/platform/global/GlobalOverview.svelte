<script lang="ts">
  // The Global Workspace (#/workspaces): a workspace of workspaces, all of it from one API call, GET
  // /v1/x/global (live.ts, global-view.ts), asked again every REFRESH_MS while the tab is visible.
  // Nothing here is drafted, mocked or worked out: a board with no API projects shows none.
  //   - Global (GlobalCard): the four GOALS.md goals and their generated tests, which the API doesn't
  //     make yet, so they are empty.
  //   - Each team's workspace (WorkspaceCard): one Jira board, in BOARDS order, with its API projects,
  //     test groups (settings.group) and tests. Each test's square is its latest real run, with the
  //     status the API stamped on it, and opens that run's page. A square's popup opens a dialog that
  //     starts one real run through the API; nothing starts one on its own.
  //   - Jira QA (TicketQaCard), last and closed, faded like a back room (Niranjan, 2026-11-06): QA.army-Soldier on
  //     each board, as the FEAT-9887 flow: his tickets moving through the lanes as he records events and
  //     verdicts, with their criteria, runs and soldier-findings issues.
  // #/workspaces?test=<id> opens that test's board and scrolls to it. The header links the client
  // teams' getting-started guide.
  //
  // Each board's "+ New project", and each project's "+" for a test group or a test, open CreateDialog:
  // projects and tests are created through the API, then the page asks the API again. A new test group
  // is held here, per project, until its first test saves it (settings.group).
  import { onDestroy, onMount, untrack } from 'svelte';
  import './overview.css';
  import './qa-overview.css';
  import CreateDialog from './CreateDialog.svelte';
  import GlobalCard from './GlobalCard.svelte';
  import LiveRunDialog from './LiveRunDialog.svelte';
  import TicketQaCard from './TicketQaCard.svelte';
  import TopBar from './TopBar.svelte';
  import WorkspaceCard from './WorkspaceCard.svelte';
  import type { LiveTest } from './boards.ts';
  import type { CreateRequest, CreateResult } from './create-dialog.ts';
  import { toPageView, type PageView } from './global-view.ts';
  import { provideWorkspaceHost, type GlobalWorkspaceHost } from './host.ts';
  import { REFRESH_MS, loadGlobal } from './live.ts';

  /** The test a #/workspaces?test= link points at, or null. */
  let { focus = null, host }: { focus?: string | null; host?: GlobalWorkspaceHost } = $props();
  provideWorkspaceHost(() => host);

  // The client teams' getting-started guide, a two-minute read; CONTRIBUTING.md has the details.
  const GUIDE_HREF = 'https://wiki.qa.army/internal/qa-army-soldier-design';

  type Live = { state: 'loading' } | { state: 'ready'; view: PageView; stale: string | null } | { state: 'failed'; message: string };

  let live = $state.raw<Live>({ state: 'loading' });
  let expanded = $state<Record<string, boolean>>({ global: true, app: true, sbm: true });
  /** The open create dialog, or null. */
  let creating = $state.raw<CreateRequest | null>(null);
  /** Test groups added in this tab with no test yet, by board key, then project slug. */
  let extraGroups = $state.raw<Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>>({});
  /** The open Run on TEST dialog, or null. */
  let running = $state.raw<{ test: LiveTest; scope: string } | null>(null);
  /** A short message, also read out by screen readers. */
  let notice = $state<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  let generation = 0;

  const view = $derived(live.state === 'ready' ? live.view : null);
  const latest = $derived(view?.latest ?? {});

  const message = (error: unknown) => (error instanceof Error && error.message ? error.message : "The API's workspace could not be loaded.");

  // A refresh keeps what is on screen; only the first load (or a retry after a failure) shows "Loading".
  async function load() {
    const mine = ++generation;
    if (refreshTimer) clearTimeout(refreshTimer);
    if (live.state !== 'ready') live = { state: 'loading' };
    try {
      const next = host ? toPageView(await host.loadGlobal()) : await loadGlobal();
      if (!alive || mine !== generation) return;
      if (host && next.boards.length > 0) {
        const missing = next.boards.filter((board) => !(board.slug in expanded));
        if (missing.length > 0) {
          const additions: Record<string, boolean> = {};
          for (const board of missing) additions[board.slug] = true;
          expanded = { ...expanded, ...additions };
        }
      }
      live = { state: 'ready', view: next, stale: null };
    } catch (error) {
      if (!alive || mine !== generation) return;
      live = !host && live.state === 'ready' ? { ...live, stale: message(error) } : { state: 'failed', message: message(error) };
    }
    schedule();
  }

  /** The next refresh, unless the tab is hidden: it refreshes when it is shown again. */
  function schedule() {
    if (refreshTimer) clearTimeout(refreshTimer);
    if (!alive || document.hidden) return;
    refreshTimer = setTimeout(() => { void load(); }, REFRESH_MS);
  }

  const onVisibility = () => {
    if (document.hidden) {
      if (refreshTimer) clearTimeout(refreshTimer);
    } else {
      void load();
    }
  };

  const toggle = (slug: string) => { expanded = { ...expanded, [slug]: !expanded[slug] }; };

  function say(text: string) {
    notice = text;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice = null; }, 4000);
  }

  const holds = (project: { groups: readonly { tests: readonly { id: string }[] }[] }, id: string) =>
    project.groups.some((group) => group.tests.some((test) => test.id === id));

  function created(result: CreateResult) {
    if (result.kind === 'group') {
      const board = extraGroups[result.board] ?? {};
      extraGroups = { ...extraGroups, [result.board]: { ...board, [result.project]: [...(board[result.project] ?? []), result.name] } };
      say(`Added the test group “${result.name}”. Add a test to save it.`);
      return;
    }
    say(result.kind === 'project' ? `Created the project “${result.name}”.` : `Created the test “${result.title}”.`);
    void load();
  }

  function openRun(test: LiveTest) {
    const card = view?.boards.find((entry) => entry.projects.some((project) => holds(project, test.id)));
    const project = card?.projects.find((entry) => holds(entry, test.id));
    running = { test, scope: card && project ? `${card.key} · ${project.name}` : 'TEST' };
  }

  // #/workspaces?test=<id>: once the workspace is in, open the board that has it. Its project and
  // group open themselves (ProjectSection), and its square scrolls into view (TestSquare).
  let focused: string | null = null;
  $effect(() => {
    const id = focus;
    const state = live.state;
    if (!id || state === 'loading' || id === focused) return;
    untrack(() => {
      focused = id;
      const card = view?.boards.find((entry) => entry.projects.some((project) => holds(project, id)));
      if (card) expanded = { ...expanded, [card.slug]: true };
      else say(state === 'failed' ? "Couldn't load the workspace, so that test can't be shown." : "That test isn't on any board here. Setup and Debug tests are left out.");
    });
  });

  function handleHeroLink(event: MouseEvent, href: string) {
    if (!host?.onNavigate || href.startsWith('#') || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    host.onNavigate(href);
  }

  onMount(() => {
    document.title = host?.title ? `${host.title} · QA.army` : 'Global Workspace · qa-army-platform';
    document.addEventListener('visibilitychange', onVisibility);
    void load();
  });
  onDestroy(() => {
    alive = false;
    document.removeEventListener('visibilitychange', onVisibility);
    if (noticeTimer) clearTimeout(noticeTimer);
    if (refreshTimer) clearTimeout(refreshTimer);
  });
</script>

<div class="gw-page">
  <TopBar current="workspaces" workspacesHref={host?.links.workspaces} runsHref={host?.links.runs} brand={host?.brand} onNavigate={host?.onNavigate} />

  <main class="qa-main">
    <header class="qa-hero">
      <div>
        <p class="qa-eyebrow">{host?.eyebrow ?? 'qa-army-platform'}</p>
        <h1>{host?.title ?? 'Global Workspace'}</h1>
        <p class="qa-lede">{host?.lede ?? "A workspace of workspaces: every team's workspace in one place, each with its own projects, test groups and tests, live from the API."}</p>
      </div>
      <div class="qa-hero__actions">
        {#if host?.primaryAction}
          <a
            class="qa-create qa-create--primary"
            href={host.primaryAction.href}
            onclick={(event) => handleHeroLink(event, host.primaryAction!.href)}
          >{host.primaryAction.label}</a>
        {/if}
        <a class="qa-guide" href={host?.links.guide ?? GUIDE_HREF} target="_blank" rel="noreferrer" title={host ? 'Getting started' : 'Getting Started for Client Teams, in Confluence'}>Getting started<span aria-hidden="true"> ↗</span></a>
      </div>
    </header>

    {#if live.state === 'loading'}
      <p class="qa-meta" role="status">Loading the workspace from the API…</p>
    {:else if live.state === 'failed'}
      <p class="qa-meta" role="alert">Couldn't load the workspace: {live.message} <button class="qa-link" type="button" onclick={() => { void load(); }}>Try again</button></p>
    {:else if live.stale}
      <p class="qa-meta" role="status">Couldn't refresh ({live.stale}); showing the workspace as it was. <button class="qa-link" type="button" onclick={() => { void load(); }}>Try again</button></p>
    {/if}

    {#if view}
      <div class="qa-cards">
        {#if !host || view.focus.length > 0}
          <GlobalCard areas={view.focus} {latest} expanded={!!expanded.global} onToggle={() => toggle('global')} />
        {/if}
        {#each view.boards as card (card.slug)}
          <WorkspaceCard
            slug={card.slug}
            boardKey={card.key}
            name={card.name}
            tag="{card.key} · {card.domain}"
            mark={card.key.slice(0, 2)}
            note={null}
            projects={card.projects}
            extraGroups={extraGroups[card.key] ?? {}}
            canCreate={true}
            {latest}
            highlight={focus}
            expanded={!!expanded[card.slug]}
            onToggle={() => toggle(card.slug)}
            onRun={openRun}
            onCreate={(request) => { if (host) host.openCreate(request); else creating = request; }}
          />
        {/each}
        {#if !host || view.tickets.length > 0}
          <TicketQaCard boards={view.tickets} registry={view.registry} generatedAt={view.generatedAt} expanded={!!expanded.jira} onToggle={() => toggle('jira')} />
        {/if}
      </div>
    {/if}
  </main>

  <CreateDialog request={creating} onClose={() => { creating = null; }} onCreated={created} />
  <LiveRunDialog request={running} onClose={() => { running = null; }} />

  <div class="gw-toast-region" role="status" aria-live="polite">
    {#if notice}<p class="gw-toast">{notice}</p>{/if}
  </div>
</div>
