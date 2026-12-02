<script lang="ts">
  // The Global workspace, above the boards: the four GOALS.md goals side by side, as GET /v1/x/global
  // sends them, each with its generated tests (tests that cross boards, built from team tests). The
  // API doesn't generate any yet, so each goal says so; nothing is drafted or filled in here. A test,
  // once there is one, is its latest run's square and its title, and opens that run's page.
  //
  // Kept off the card on purpose, since nobody writes or runs a test here: the environment tabs, the
  // Platform choice, "+ New project", the "+" buttons and Run.
  import StatusSquare from './StatusSquare.svelte';
  import { liveLabel, statusKey } from './boards.ts';
  import { LATEST_LOADING, type FocusView, type Latest } from './global-view.ts';
  import { runHref } from '../lib/routes.ts';

  let { areas, latest, expanded, onToggle }: {
    areas: readonly FocusView[];
    latest: Readonly<Record<string, Latest>>;
    expanded: boolean;
    onToggle: () => void;
  } = $props();

  const total = $derived(areas.reduce((sum, area) => sum + area.tests.length, 0));
</script>

<section class="qa-card qa-card--global" aria-labelledby="qa-global-name">
  <header class="qa-card__head">
    <button class="qa-toggle qa-card__toggle" type="button" aria-expanded={expanded} aria-controls="qa-global-body" onclick={onToggle}>
      <svg class="qa-caret" aria-hidden="true" viewBox="0 0 10 10" width="9" height="9"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
      <span class="qa-avatar" aria-hidden="true">GL</span>
      <span class="qa-card__name" id="qa-global-name">Global</span>
      <span class="qa-tag">Generated from team tests</span>
    </button>
  </header>

  {#if expanded}
    <div class="qa-card__body" id="qa-global-body">
      {#if total === 0}<p class="qa-empty qa-empty--card">No generated tests in the API yet. They are built from team tests once the teams' suites are in.</p>{/if}
      <div class="qa-goals">
        {#each areas as area (area.id)}
          <section class="qa-goal" aria-labelledby="qa-goal-{area.id}">
            <h3 class="qa-goal__name" id="qa-goal-{area.id}">{area.goal}</h3>
            <p class="qa-goal__focus">{area.name}</p>
            {#if area.tests.length > 0}
              <ul class="qa-goal__tests">
                {#each area.tests as test (test.id)}
                  {@const run = latest[test.id] ?? LATEST_LOADING}
                  {@const key = run.state === 'ready' ? statusKey(run.status) : null}
                  <li>
                    {#if run.state === 'ready'}
                      <a class="qa-test__open qa-gen" href={runHref(run.runId)} title={liveLabel(test, run)}>
                        <StatusSquare status={key ?? 'ready'} size="lg" decorative />
                        <span class="qa-test__title">{test.title}</span>
                      </a>
                    {:else}
                      <span class="qa-test__item qa-gen" title={liveLabel(test, run)}>
                        <StatusSquare status="ready" size="lg" decorative />
                        <span class="qa-test__title">{test.title}</span>
                      </span>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/each}
      </div>
    </div>
  {/if}
</section>
