<script lang="ts">
  // One test on a board, as its square only: the title is in the popup, so a group reads as a row of
  // squares. One platform under the project's Platform choice is one square; All is one split square
  // with a cell per platform, labelled AND / iOS (TARGET_SHORT).
  //   - A test: its latest real run, coloured by the status the API stamped on it (GET /v1/x/global).
  //   - A live test that is off, and iOS (no lane yet): hatched.
  // Hovering or focusing the square opens a small popup: the title, each platform's latest run in words,
  // View run (that run's page) and Start a new run (the Run on TEST dialog, which starts it through
  // the API; nothing here starts a run). A click pins the popup, for touch; Escape or a click
  // elsewhere closes it.
  // When a link points at the test (#/workspaces?test=<id>), its square is outlined, scrolled to and
  // focused, so its popup opens.
  import StatusGlyph from './StatusGlyph.svelte';
  import { cellsOf, liveLabel, runBlocked, startBlocked, viewableRun, type Latest, type LiveTest } from './boards.ts';
  import { TARGET_LABEL, TARGET_SHORT, TONE_OF, type Env, type Target } from './model.ts';
  import { runHref } from '../lib/routes.ts';
  import { readWorkspaceHost } from './host.ts';
  const workspaceHost = readWorkspaceHost();

  let { test, latest, env, targets, highlighted, onRun }: {
    test: LiveTest;
    /** The latest run as the API reports it. */
    latest: Latest;
    /** The project's environment tab. */
    env: Env;
    /** The platforms under the project's Platform choice. */
    targets: readonly Target[];
    highlighted: boolean;
    /** Opens the Run on TEST dialog. */
    onRun: (test: LiveTest) => void;
  } = $props();

  const POPUP_WIDTH = 280;

  let item: HTMLLIElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let hovered = $state(false);
  let focused = $state(false);
  let pinned = $state(false);
  /** Escape closes the popup until the pointer and focus have both left. */
  let dismissed = $state(false);
  /** Opens leftwards when there's no room on the right. */
  let alignEnd = $state(false);

  const open = $derived(!dismissed && (hovered || focused || pinned));
  const popupId = $derived(`qa-pop-${test.id}`);
  const cells = $derived(cellsOf(test, latest, env, targets));
  const runId = $derived(workspaceHost() && test.enabled && env === "test" && latest.state === "ready" ? latest.runId : viewableRun(test, latest, env, targets));
  const blocked = $derived(workspaceHost() && test.enabled && env === "test" ? runBlocked(latest) : startBlocked(test, latest, env, targets));
  // The accessible name: the title and the latest run, as the row's tooltip used to say.
  const label = $derived(liveLabel(test, latest));

  $effect(() => {
    if (!highlighted || !item) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    item.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' });
    item.focus({ preventScroll: true });
  });

  // Measured when it opens, not on every scroll.
  $effect(() => {
    if (!open || !item) return;
    alignEnd = item.getBoundingClientRect().left + POPUP_WIDTH > document.documentElement.clientWidth - 12;
  });

  // A pinned popup closes on a click anywhere else (Safari doesn't focus a clicked button, so blur
  // alone can't be relied on).
  $effect(() => {
    if (!pinned) return;
    const away = (event: PointerEvent) => {
      if (item && !item.contains(event.target as Node)) pinned = false;
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  });

  function onFocusOut(event: FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && item?.contains(next)) return;
    focused = false;
    if (next instanceof Node) pinned = false;
    if (!hovered && !pinned) dismissed = false;
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    dismissed = true;
    pinned = false;
    trigger?.focus();
  }

  function onTrigger() {
    if (pinned) {
      pinned = false;
      dismissed = true;
    } else {
      pinned = true;
      dismissed = false;
    }
  }

  function start() {
    if (blocked) return;
    pinned = false;
    dismissed = true;
    onRun(test);
  }

  const cellClass = (look: string, status: string | null) =>
    look === 'status' && status ? `gw-tone-${TONE_OF[status as keyof typeof TONE_OF]}`
      : `gw-tone-none${look === 'hatched' ? ' gw-square--unavailable' : look === 'loading' ? ' qa-test__pending' : ''}`;
</script>

<!-- tabindex is only ever -1, and only while a link points at the test, so the page can move focus to it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<li class="qa-test" class:qa-test--target={highlighted} bind:this={item} tabindex={highlighted ? -1 : undefined} data-test-id={test.id}
  onmouseenter={() => { hovered = true; }} onmouseleave={() => { hovered = false; if (!focused) dismissed = false; }}
  onfocusin={() => { focused = true; }} onfocusout={onFocusOut} onkeydown={onKeydown}>
  <button class="qa-test__open" type="button" bind:this={trigger} aria-label={label} aria-expanded={open} aria-controls={popupId} onclick={onTrigger}>
    {#if cells.length === 1}
      {@const cell = cells[0]!}
      <span class="gw-square gw-square--md gw-square--lg {cellClass(cell.look, cell.status)}" aria-hidden="true">
        {#if cell.status}<StatusGlyph status={cell.status} />{/if}
      </span>
    {:else}
      <span class="qa-split-square" aria-hidden="true">
        {#each cells as cell (cell.target)}
          <span class="gw-square gw-square--md qa-cell {cellClass(cell.look, cell.status)}">
            {#if cell.status}<StatusGlyph status={cell.status} size={10} />{/if}
            <span class="qa-cell__label">{TARGET_SHORT[cell.target]}</span>
          </span>
        {/each}
      </span>
    {/if}
  </button>

  {#if open}
    <div class="qa-pop" class:qa-pop--end={alignEnd} id={popupId} role="group" aria-label={test.title}>
      {#if workspaceHost()}
        <div {@attach workspaceHost()!.testPreview(test.id, () => { pinned = false; dismissed = true; trigger?.focus(); })}></div>
      {:else}
      <p class="qa-pop__title">{test.title}</p>
      <ul class="qa-pop__lines">
        {#each cells as cell (cell.target)}
          <li><span class="qa-pop__platform">{TARGET_LABEL[cell.target]}</span> {cell.line}</li>
        {/each}
      </ul>
      {/if}
      <div class="qa-pop__actions">
        {#if runId}
          {@const href = workspaceHost()?.runHref(runId) ?? runHref(runId)}
          <a
            class="qa-pop__btn"
            {href}
            onclick={(event) => {
              const onNavigate = workspaceHost()?.onNavigate;
              if (!onNavigate || href.startsWith('#') || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onNavigate(href);
            }}
          >View run</a>
        {:else}
          <span class="qa-pop__btn" aria-disabled="true">View run</span>
        {/if}
        <!-- aria-disabled, not disabled: a blocked button stays focusable, so keyboard and screen-reader users hear why. -->
        <button class="qa-pop__btn qa-pop__btn--primary" type="button" aria-haspopup={blocked ? undefined : 'dialog'}
          aria-disabled={blocked ? 'true' : undefined} aria-describedby={blocked ? `${popupId}-why` : undefined} onclick={start}>Start a new run</button>
      </div>
      {#if blocked}<p class="qa-pop__why" id="{popupId}-why">{blocked}</p>{/if}
    </div>
  {/if}
</li>
