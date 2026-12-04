<script lang="ts">
  // One project on a board: name, test count and platforms; when open, the
  // environment tabs and the Platform choice, the test groups listed on the left, and each group's
  // tests as a row of squares (TestSquare). Each test's title and actions are in its square's popup.
  // Projects start open, so a board shows all of its tests as soon as it is expanded.
  //
  // Each project keeps its own environment tab (TEST by default, where every live run is) and its own
  // Platform choice (All by default: a split AND / iOS square). DEV and CERT have no runs yet, and iOS
  // has no lane yet, so those squares are empty or hatched rather than hidden.
  // Its tests are the API's: each square is its latest real run on a BrowserStack Android phone
  // against TEST.
  //
  // The "+" by Test groups adds a group, and the dashed "+" after a group's squares adds a test to it
  // (CreateDialog). A new group is held here, empty, until its first test saves it in the API; an
  // empty group is gone on reload. The "+" buttons wait until the API's projects have loaded, so a
  // new test never lands in a project the page doesn't know about yet.
  //
  // Kept off the board on purpose, to keep it scannable: Manage Tests, Run all groups and a group's
  // ▷. Run is one test at a time, from its square's popup.
  import { untrack } from 'svelte';
  import TestSquare from './TestSquare.svelte';
  import { readWorkspaceHost } from './host.ts';
  import { LATEST_LOADING, type BoardGroup, type BoardProject, type Latest, type LiveTest } from './boards.ts';
  import { nameKey, type BoardRef, type CreateRequest } from './create-dialog.ts';
  import { slugify } from './manifest.ts';
  import { ENVS, PLATFORM_CHOICE_LABEL, TARGETS, platformsLabel, plural, type Env, type PlatformChoice } from './model.ts';

  const workspaceHost = readWorkspaceHost();
  let { id, board, project, extraGroups, canCreate, latest, highlight, onRun, onCreate }: {
    /** Unique on the page, for element ids. */
    id: string;
    board: BoardRef;
    project: BoardProject;
    /** Groups added in this tab that have no test yet. */
    extraGroups: readonly string[];
    /** The API's projects have loaded, so the "+" buttons are offered. */
    canCreate: boolean;
    /** Each live test's latest run, by test id. */
    latest: Readonly<Record<string, Latest>>;
    /** The test a #/workspaces?test= link points at, or null. */
    highlight: string | null;
    onRun: (test: LiveTest) => void;
    onCreate: (request: CreateRequest) => void;
  } = $props();

  let open = $state(true);
  let closedGroups = $state<Record<string, boolean>>({});
  let env = $state<Env>('test');
  let platform = $state<PlatformChoice>('all');

  const choices = $derived<readonly PlatformChoice[]>(['all', ...TARGETS.filter((target) => project.platforms.includes(target))]);
  const targets = $derived(platform === 'all' ? TARGETS.filter((target) => project.platforms.includes(target)) : [platform]);

  // The project's groups, then the ones added here that no test has saved yet.
  const groups = $derived.by((): readonly BoardGroup[] => {
    const taken = new Set(project.groups.map((group) => nameKey(group.name)));
    const slugs = new Set(project.groups.map((group) => group.slug));
    const added = extraGroups.filter((name) => !taken.has(nameKey(name))).map((name) => {
      let slug = `new-${slugify(name) || 'group'}`;
      for (let n = 2; slugs.has(slug); n += 1) slug = `new-${slugify(name)}-${n}`;
      slugs.add(slug);
      return { slug, name, tests: [] };
    });
    return [...project.groups, ...added];
  });
  const tests = $derived(groups.flatMap((group) => group.tests));
  const countLabel = $derived(plural(tests.length, 'Test'));
  const ref = $derived({ slug: project.slug, name: project.name, apiId: project.apiId, app: project.app });

  // A link to one of this project's tests opens the project and that test's group.
  $effect(() => {
    const target = highlight;
    const group = target ? project.groups.find((entry) => entry.tests.some((test) => test.id === target)) : undefined;
    if (!group) return;
    untrack(() => {
      open = true;
      if (closedGroups[group.slug]) closedGroups = { ...closedGroups, [group.slug]: false };
    });
  });

  function jumpTo(slug: string) {
    closedGroups = { ...closedGroups, [slug]: false };
    const target = document.getElementById(`${id}-${slug}`);
    target?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
    target?.querySelector<HTMLElement>('.qa-group__toggle')?.focus({ preventScroll: true });
  }

  const newGroup = () => onCreate({ kind: 'group', board, project: ref, takenNames: new Set(groups.map((group) => nameKey(group.name))) });
  const newTest = (group: string) => onCreate({ kind: 'test', board, project: ref, group });
</script>

{#snippet plusIcon()}
  <svg aria-hidden="true" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 1.5v9M1.5 6h9" /></svg>
{/snippet}

<section class="qa-project" aria-labelledby="{id}-name">
  <h3 class="qa-project__head">
    <button class="qa-toggle" type="button" aria-expanded={open} aria-controls="{id}-body" onclick={() => { open = !open; }}>
      <svg class="qa-caret" aria-hidden="true" viewBox="0 0 10 10" width="9" height="9"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
      <span class="qa-project__name" id="{id}-name">{project.name}</span>
    </button>
    <span class="qa-muted">{countLabel}</span>
    <span class="qa-platforms">{platformsLabel(project.platforms)}</span>
  </h3>

  {#if open}
    <div class="qa-project__body" id="{id}-body">
      <div class="qa-bar">
        <div class="qa-pickers">
          <div class="qa-env" role="group" aria-label="Environment for {project.name}">
            {#each ENVS as option (option.id)}
              <button type="button" aria-pressed={env === option.id} onclick={() => { env = option.id; }}>{option.label}</button>
            {/each}
          </div>
          <div class="qa-env" role="group" aria-label="Platform for {project.name}">
            {#each choices as option (option)}
              <button type="button" aria-pressed={platform === option} onclick={() => { platform = option; }}>{PLATFORM_CHOICE_LABEL[option]}</button>
            {/each}
          </div>
        </div>
        {#if workspaceHost()}
          <div {@attach workspaceHost()!.projectActions(project.apiId)}></div>
        {/if}
      </div>
      {#if project.failure}<p class="qa-empty qa-empty--card qa-empty--failed" role="status">{project.failure}</p>{/if}

      <div class="qa-split">
        <nav class="qa-nav" aria-label="Test groups in {project.name}">
          <p class="qa-nav__title">
            <span>Test groups</span>
            {#if canCreate}
              <button class="qa-plus" type="button" aria-haspopup="dialog" aria-label="Add a test group to {project.name}" title="Add a test group" onclick={newGroup}>{@render plusIcon()}</button>
            {/if}
          </p>
          <ul>
            {#each groups as group (group.slug)}
              <li><button type="button" onclick={() => jumpTo(group.slug)}><span>{group.name}</span><span class="qa-count">{group.tests.length}</span></button></li>
            {/each}
          </ul>
        </nav>

        <div class="qa-groups">
          {#each groups as group (group.slug)}
            {@const groupOpen = !closedGroups[group.slug]}
            <section class="qa-group" id="{id}-{group.slug}" aria-labelledby="{id}-{group.slug}-name">
              <h4 class="qa-group__head">
                <button class="qa-toggle qa-group__toggle" type="button" aria-expanded={groupOpen} onclick={() => { closedGroups = { ...closedGroups, [group.slug]: groupOpen }; }}>
                  <svg class="qa-caret" aria-hidden="true" viewBox="0 0 10 10" width="7" height="7"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
                  <span id="{id}-{group.slug}-name">{group.name}</span>
                </button>
                <span class="qa-count">{group.tests.length}</span>
              </h4>
              {#if groupOpen}
                <ul class="qa-tests">
                  {#each group.tests as test (test.id)}
                    <TestSquare {test} latest={latest[test.id] ?? LATEST_LOADING} {env} {targets} highlighted={test.id === highlight} {onRun} />
                  {/each}
                  {#if canCreate}
                    <li><button class="qa-add-test" type="button" aria-haspopup="dialog" aria-label="Add a test to {group.name}" title="Add a test" onclick={() => newTest(group.name)}>{@render plusIcon()}</button></li>
                  {/if}
                </ul>
              {/if}
            </section>
          {:else}
            {#if !project.failure}<p class="qa-empty qa-empty--card">No test groups yet.</p>{/if}
          {/each}
        </div>
      </div>
    </div>
  {/if}
</section>
