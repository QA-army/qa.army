<script lang="ts">
  // One team's workspace: avatar, name, the Jira key and domain; then its API projects (GET
  // /v1/x/global, global-view.ts), and "+ New project", which creates one in the API (CreateDialog).
  //
  // Kept off the card on purpose: the board's story (APP-5405 …), people, Slack and Jira routing. A
  // board's own page is where they belong.
  import ProjectSection from './ProjectSection.svelte';
  import { type BoardProject, type Latest, type LiveTest } from './boards.ts';
  import { nameKey, type CreateRequest } from './create-dialog.ts';

  let { slug, boardKey, name, tag, mark, note, projects, extraGroups, canCreate, latest, highlight, expanded, onToggle, onRun, onCreate }: {
    slug: string;
    /** The Jira key, e.g. "APP". */
    boardKey: string;
    name: string;
    /** The small mono label beside the name: the Jira key and the domain, e.g. "APP · Arcade". */
    tag: string;
    /** The avatar's letters: the first two of the Jira key, so no two boards share one. */
    mark: string;
    /** A line above the projects, or null. */
    note: string | null;
    projects: readonly BoardProject[];
    /** Groups added in this tab with no test yet, by project slug. */
    extraGroups: Readonly<Record<string, readonly string[]>>;
    /** The API's projects have loaded, so the "+" buttons are offered. */
    canCreate: boolean;
    latest: Readonly<Record<string, Latest>>;
    highlight: string | null;
    expanded: boolean;
    onToggle: () => void;
    onRun: (test: LiveTest) => void;
    onCreate: (request: CreateRequest) => void;
  } = $props();

  const board = $derived({ key: boardKey, name });
  const NO_GROUPS: readonly string[] = [];
</script>

<section class="qa-card" aria-labelledby="qa-{slug}-name">
  <header class="qa-card__head">
    <!-- The caret, avatar, name and tag are one button, so the whole name opens the board, not just the caret. -->
    <button class="qa-toggle qa-card__toggle" type="button" aria-expanded={expanded} aria-controls="qa-{slug}-body" onclick={onToggle}>
      <svg class="qa-caret" aria-hidden="true" viewBox="0 0 10 10" width="9" height="9"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
      <span class="qa-avatar" aria-hidden="true">{mark}</span>
      <span class="qa-card__name" id="qa-{slug}-name">{name}</span>
      <span class="qa-tag">{tag}</span>
    </button>
  </header>

  {#if expanded}
    <div class="qa-card__body" id="qa-{slug}-body">
      {#if note}<p class="qa-empty qa-empty--card" role="status">{note}</p>{/if}
      {#each projects as project (project.slug)}
        <ProjectSection id="qa-{slug}-{project.slug}" {board} {project} extraGroups={extraGroups[project.slug] ?? NO_GROUPS} {canCreate} {latest} {highlight} {onRun} {onCreate} />
      {:else}
        <p class="qa-empty qa-empty--card">No projects yet.</p>
      {/each}
      {#if canCreate}
        <button class="qa-new" type="button" aria-haspopup="dialog" onclick={() => onCreate({ kind: 'project', board, takenNames: new Set(projects.map((project) => nameKey(project.name))) })}>+ New project</button>
      {/if}
    </div>
  {/if}
</section>
