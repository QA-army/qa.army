<script lang="ts">
  // One run: GET /v1/x/runs/<id>/page, rendered with RunPage (ui/run-page). Its header
  // chip shows payload.status as the API sent it (the one versioned table); the UI never computes a
  // status. The details snippet links the test to its board in Workspaces and to all its runs; its
  // "i" button opens the reason, the rules version and where the result came from. The outer loop's
  // review sits beside the status chip as a short chip whose "i" opens its full reason.
  // Every run page is a real run from the API: there are no mock run pages any more, so a
  // #/runs/mock-… link is just a run the API doesn't have.
  // The run opens as a dialog over the page it came from (App keeps that page mounted), so the page's
  // own top bar shows through the blurred backdrop. The run summary's toggle switches the theme here.
  import { onDestroy, onMount } from 'svelte';
  import { RunPage, type EvidencePanel, type RunMetric, type RunPageState, type RunTest } from '../run-page/index.ts';
  import { formatDate, isTerminalStatus } from '../run-page/run/run-detail-model.ts';
  import { ApiError, getRunPage, type RunPageStatus, type RunProvenance, type RunReview } from './lib/api.ts';
  import { createRunClient } from './lib/run-client.ts';
  import { RUNS_HASH, WORKSPACES_HASH, goToRuns, testRunsHref, workspaceTestHref, type Route } from './lib/routes.ts';
  import { THEME_STORAGE_KEY } from './lib/theme.ts';

  let { runId, from = null }: {
    runId: string;
    /** The page the app showed before this one (App), or null for a direct link or a reload. */
    from?: Route | null;
  } = $props();

  const POLL_MS = 3000;
  const DECISION_WORDS = { approve: 'Approved', hold: 'Held', correct: 'Corrected' } as const;
  const LOADING: RunPageState = { kind: 'loading', forbidden: false, message: '', connection: 'connected', warning: null, run: null, events: [] };
  // Logcat for console; the API's screens and moves; the API's own rows for metrics. Network is dropped.
  const PANELS: readonly EvidencePanel[] = [{ id: 'console', label: 'Logcat' }, { id: 'screengraph', label: 'Screengraph' }, { id: 'metrics', label: 'Evidence' }];
  // One client for the page's lifetime: run-page's effects re-run when its identity changes.
  const client = createRunClient();
  const shareUrl = window.location.href;

  let page = $state.raw<RunPageState>(LOADING);
  let test = $state.raw<RunTest | null>(null);
  let status = $state.raw<RunPageStatus | null>(null);
  let provenance = $state.raw<RunProvenance | null>(null);
  let metrics = $state.raw<readonly RunMetric[] | undefined>(undefined);
  /** The outer loop's review of this run's record: shown beside the status chip, never in it. */
  let review = $state.raw<RunReview | null>(null);
  let hasRecording = $state(true);
  /** The run's test, for the links to Workspaces and to its runs. Discovery runs have none. */
  let testId = $state<string | null>(null);

  let alive = true;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pausedForHidden = false;

  function schedulePoll() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      pausedForHidden = true;
      return;
    }
    pausedForHidden = false;
    timer = setTimeout(() => {
      timer = undefined;
      void load();
    }, POLL_MS);
  }

  function onVisibilityChange() {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
        pausedForHidden = true;
      }
    } else if (pausedForHidden && alive) {
      pausedForHidden = false;
      void load();
    }
  }

  let infoButton = $state<HTMLButtonElement>();
  let infoPanel = $state<HTMLDivElement>();
  let reviewButton = $state<HTMLButtonElement>();
  let reviewPanel = $state<HTMLDivElement>();

  // The info and review panels are popovers: they open in the top layer, above the run dialog, and
  // close on Esc or a click outside. Fixed to the viewport, so each is placed under its button by hand:
  // it opens rightward from the button, or leftward when the screen is narrow and that side has more room.
  function placePanel(button: HTMLElement | undefined, panel: HTMLElement | undefined) {
    if (!button || !panel) return;
    const box = button.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const rightward = width - box.left - 8;
    const leftward = box.right - 8;
    const flip = rightward < 400 && leftward > rightward;
    panel.style.top = `${box.bottom + 6}px`;
    panel.style.left = flip ? 'auto' : `${box.left}px`;
    panel.style.right = flip ? `${width - box.right}px` : 'auto';
    panel.style.setProperty('--qa-army-info-room', `${flip ? leftward : rightward}px`);
  }

  function placeOpenPanels() {
    if (infoPanel?.matches(':popover-open')) placePanel(infoButton, infoPanel);
    if (reviewPanel?.matches(':popover-open')) placePanel(reviewButton, reviewPanel);
  }

  function httpsOnly(url: string | null): string | null {
    if (!url) return null;
    try { return new URL(url).protocol === 'https:' ? url : null; } catch { return null; }
  }

  // × and Esc go back where the run was opened from: from Workspaces, to its test on its board; from
  // the run list, to that list, with its test filter. A direct link or a reload closes to #/runs.
  function close() {
    if (from?.name === 'workspaces') window.location.hash = testId ? workspaceTestHref(testId) : WORKSPACES_HASH;
    else if (from?.name === 'runs') window.location.hash = from.testId ? testRunsHref(from.testId) : RUNS_HASH;
    else goToRuns();
  }

  function errorState(error: unknown): RunPageState {
    const message = error instanceof Error ? error.message : 'The run page could not be loaded.';
    return { kind: 'error', forbidden: error instanceof ApiError && error.status === 403, message, connection: 'connected', warning: null, run: null, events: [] };
  }

  async function load() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    pausedForHidden = false;
    const mine = ++generation;
    try {
      const payload = await getRunPage(runId);
      if (!alive || mine !== generation) return;
      const terminal = isTerminalStatus(payload.run.status);
      page = { kind: 'ready', forbidden: false, message: '', connection: terminal ? 'connected' : 'refreshing', warning: null, run: payload.run, events: payload.events };
      test = payload.test;
      status = payload.status ?? null;
      provenance = payload.provenance ?? null;
      metrics = payload.metrics;
      review = payload.review ?? null;
      hasRecording = payload.hasRecording !== false;
      testId = payload.run.testId || null;
      if (!terminal) schedulePoll();
    } catch (error) {
      if (!alive || mine !== generation) return;
      const gone = error instanceof ApiError && (error.status === 403 || error.status === 404);
      if (page.kind === 'ready' && page.run && !gone) {
        // Keep the last good view on screen and say the refresh failed.
        const message = error instanceof Error ? error.message : 'The run page could not be refreshed.';
        const terminal = isTerminalStatus(page.run.status);
        page = { ...page, connection: terminal ? 'connected' : 'reconnecting', warning: `Could not refresh this run: ${message}${terminal ? '' : ' Retrying…'}` };
        if (!terminal) schedulePoll();
        return;
      }
      page = errorState(error);
      test = null; status = null; provenance = null; metrics = undefined; review = null; testId = null;
    }
  }

  function refresh() {
    if (page.kind !== 'ready') page = LOADING;
    void load();
  }

  onMount(() => {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
    void load();
  });
  onDestroy(() => {
    alive = false;
    pausedForHidden = false;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
  });
</script>

{#snippet details()}
  {#if status || testId}
    <div class="qa-army-details">
      <!-- RunPage's title is plain text, so the links to its test sit here, right under it. -->
      <span class="qa_army-details__links">
        {#if testId}
          <a href={workspaceTestHref(testId)}>This test in Workspaces</a>
          <a href={testRunsHref(testId)}>All runs of this test</a>
        {/if}
        {#if status}
          <button bind:this={infoButton} class="qa-army-info" type="button" popovertarget="qa-army-run-info" aria-label="About this run" title="About this run">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7.5v.5" /></svg>
          </button>
        {/if}
      </span>
      {#if status}
        <div bind:this={infoPanel} id="qa-army-run-info" class="qa_army-info__panel" popover="auto" onbeforetoggle={event => { if (event.newState === 'open') placePanel(infoButton, infoPanel); }}>
          <div class="qa_army-details__reason">{status.reason}</div>
          <ul class="qa_army-details__line">
            <li>Status rules {status.statusRules}</li>
            {#if provenance?.engine}<li>{provenance.engine}</li>{/if}
            {#if provenance?.flow}<li class="qa_army-details__path">{provenance.flow}</li>{/if}
            {#if provenance?.kapeSet}<li>Kape {provenance.kapeSet}</li>{:else if provenance?.backend}<li>{provenance.backend}</li>{/if}
            {#if provenance?.device}<li>{#if httpsOnly(provenance.deviceSessionUrl ?? null)}<a href={httpsOnly(provenance.deviceSessionUrl ?? null)} target="_blank" rel="noreferrer">{provenance.device}<span aria-hidden="true"> ↗</span></a>{:else}{provenance.device}{/if}</li>{/if}
            {#if provenance?.build}<li>{provenance.build}</li>{/if}
            {#if provenance?.account}<li>{provenance.account}</li>{/if}
          </ul>
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet reviewStrip()}
  {#if review}
    <span class="qa-army-review">
      <button bind:this={reviewButton} class="qa_army-review__chip" type="button" popovertarget="qa-army-run-review" aria-label="Review of this run" title="Review of this run">
        <span class="qa_army-review__label">Review · <strong>{DECISION_WORDS[review.decision]}{review.verdict ? ` (${review.verdict})` : ''}</strong></span>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7.5v.5" /></svg>
      </button>
      <div bind:this={reviewPanel} id="qa-army-run-review" class="qa_army-info__panel" role="note" popover="auto" onbeforetoggle={event => { if (event.newState === 'open') placePanel(reviewButton, reviewPanel); }}>
        <div class="qa_army-review__head">Review · <strong>{DECISION_WORDS[review.decision]}{review.verdict ? ` (${review.verdict})` : ''}</strong> · {review.reviewer} · {formatDate(review.at)}</div>
        <div class="qa_army-review__reason">{review.reason}</div>
        {#if review.rerunInstruction}<div class="qa_army-review__rerun">Re-run: {review.rerunInstruction}</div>{/if}
      </div>
    </span>
  {/if}
{/snippet}

<!-- An open panel follows its button when the page scrolls or the window resizes. -->
<svelte:window onresize={placeOpenPanels} />
<svelte:document onscrollcapture={placeOpenPanels} />

<RunPage {page} {test} {client} {shareUrl} onClose={close} onRefresh={refresh}
  productName="qa-army-platform" themeStorageKey={THEME_STORAGE_KEY} {hasRecording} panels={PANELS} {metrics} {details}
  review={review ? reviewStrip : undefined} reviewedRows={new Set(review?.reviewedRows ?? [])} />

<style>
  /* Inside run-page's .run-provenance box (muted, 11px mono). */
  .qa-army-details { display: flex; flex-direction: column; gap: 4px; max-width: 120ch; }
  /* Beside the status chip, never in it: a quiet one-line chip, so it is not read as a second status.
     Its full reason opens in a popover (run-page's .run-shell button sets min-height, hence .qa-army-review in front). */
  .qa-army-review { display: inline-flex; align-items: center; }
  .qa-army-review .qa_army-review__chip { display: inline-flex; align-items: center; gap: 6px; min-height: 0; padding: 2px 8px; border: 0; border-left: 2px solid var(--line-soft); border-radius: 0; background: transparent; color: var(--muted); font: 11px / 1.45 var(--font-mono); white-space: nowrap; cursor: pointer; }
  .qa-army-review .qa_army-review__chip:hover { color: var(--text); background: var(--paper-soft); }
  .qa-army-review .qa_army-review__chip:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  /* On a phone the title needs the room: only the "i" shows. */
  @media (max-width: 760px) { .qa_army-review__label { display: none; } .qa-army-review .qa_army-review__chip { min-width: 40px; min-height: 44px; justify-content: center; margin-block: -14px; } }
  .qa_army-review__chip strong, .qa_army-review__head strong { color: var(--text); font-weight: 600; }
  .qa_army-review__reason { margin-top: 6px; color: var(--text); font: 12px / 1.45 var(--font-body); overflow-wrap: anywhere; }
  .qa_army-review__rerun { margin-top: 6px; overflow-wrap: anywhere; }
  .qa_army-details__reason { margin: 0; color: var(--text); font: 12px / 1.45 var(--font-body); }
  .qa_army-details__links { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 14px; }
  .qa_army-details__line > *, .qa_army-details__links > * { min-width: 0; overflow-wrap: anywhere; }
  .qa-army-details a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
  .qa-army-details a:hover { color: var(--ink); }
  .qa-army-details a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  /* The "i" is sized like the Share icon by the title (run-page's .run-shell button sets min-height
     32px, hence .qa-army-details in front). The negative margins keep the links' line from growing. */
  .qa-army-details .qa-army-info { display: inline-grid; place-items: center; width: 28px; min-height: 32px; margin-block: -8px; padding: 0; border: 0; border-radius: 0; background: transparent; color: var(--muted); cursor: pointer; }
  .qa-army-details a + .qa-army-info { margin-left: -7px; }
  .qa-army-details .qa-army-info:hover { color: var(--text); background: var(--paper-soft); }
  .qa-army-details .qa-army-info:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  @media (max-width: 900px) { .qa-army-details .qa-army-info { width: 40px; min-height: 44px; margin-block: -14px; } .qa-army-details a + .qa-army-info { margin-left: -13px; } }
  /* Overrides the UA's centred [popover] box; placePanel sets top, left or right, and --qa-army-info-room. */
  .qa_army-info__panel { inset: auto; margin: 0; box-sizing: border-box; width: max-content; max-width: min(60ch, var(--qa-army-info-room, 60ch)); padding: 10px 12px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); color: var(--muted); font: 11px / 1.5 var(--font-mono); }
  .qa_army-details__line { display: flex; flex-direction: column; gap: 2px; margin: 8px 0 0; padding: 0; list-style: none; }
</style>
