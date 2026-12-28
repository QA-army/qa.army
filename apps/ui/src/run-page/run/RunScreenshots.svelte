<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import { isAuthFailure, maximumScreenshotGalleryBytes, type RunClient, type RunEvent, type RunScreenshot, type RunScreenshotGallery, type ScreenshotLoadFailure } from './model';
  import { projectTranscript, type TranscriptPlanStep } from './run-transcript';
  import { formatDate, formatDuration } from './run-detail-model';
  import {
    linkedScreenshotCapture,
    screenshotGalleryIncompleteMessage,
    screenshotPlaceholderStatus,
  } from './screenshot-gallery';

  let { runs, runId, events, terminal = true, title = 'Screenshots', graph = false, selectedStepId = null, viewport = null, planSteps, onSelect }: {
    runs: RunClient; runId: string; events: readonly RunEvent[]; terminal?: boolean; title?: string; graph?: boolean;
    selectedStepId?: string | null; viewport?: { width: number; height: number } | null;
    planSteps?: readonly TranscriptPlanStep[] | undefined; onSelect?: (eventId: string) => void;
  } = $props();
  let capturedSteps = $derived(projectTranscript(events, planSteps));
  let retry = $state(0);
  let loading = $state(false);
  let failure = $state<string | null>(null);
  let loadFailures = $state.raw<readonly ScreenshotLoadFailure[]>([]);
  let images = $state.raw<readonly { screenshot: RunScreenshot; url: string }[]>([]);
  let evidenceKey = $derived([...new Set(events.filter(event => event.kind === 'evidence.ready' && event.type === 'CAPTURED' && event.safePayload.evidence_kind === 'SCREENSHOT' && typeof event.safePayload.evidence_id === 'string').map(event => String(event.safePayload.evidence_id)))].join(':'));
  let evidenceIds = $derived(evidenceKey ? evidenceKey.split(':') : []);
  // The fallback is layout only; never label it as a reported viewport.
  let frameAspect = $derived(viewport && viewport.width > 0 && viewport.height > 0 ? `${viewport.width} / ${viewport.height}` : 'auto');
  let screenshotSteps = $derived(capturedSteps.filter(step => step.stepType.toUpperCase() === 'SCREENSHOT'));
  let cards = $derived.by(() => {
    const imageFor = (evidenceId: string | undefined) => images.find(item => item.screenshot.evidence.evidenceId === evidenceId);
    const failureFor = (evidenceId: string | undefined) => evidenceId ? loadFailures.find(item => item.evidenceId === evidenceId) : undefined;
    const plannedCards = screenshotSteps.map(step => {
      const capture = linkedScreenshotCapture(step, events);
      const evidenceId = capture ? String(capture.safePayload.evidence_id) : undefined;
      return {
        key: step.stepId, stepId: step.stepId, position: step.position, title: step.title, image: imageFor(evidenceId), capture, evidenceId,
        status: failureFor(evidenceId)?.message ?? screenshotPlaceholderStatus({
          terminal, enabled: step.enabled, capturedPlan: step.capturedPlan, evidenceId, reportedScreenshotCount: evidenceIds.length,
        }),
      };
    });
    // Unlinked evidence retains the order declared by the Run ledger.
    const plannedEvidence = new Set(plannedCards.flatMap(card => card.evidenceId ? [card.evidenceId] : []));
    const capturedCards = evidenceIds.flatMap((evidenceId, index) => {
      if (plannedEvidence.has(evidenceId)) return [];
      const image = imageFor(evidenceId);
      const failed = failureFor(evidenceId);
      if (!image && !failed) return [];
      const capture = events.find(event => event.kind === 'evidence.ready' && event.safePayload.evidence_id === evidenceId);
      const step = capture?.correlation.stepId ? capturedSteps.find(item => item.stepId === capture.correlation.stepId) : undefined;
      return [{ key: evidenceId, stepId: step?.stepId ?? null, position: step?.position ?? null, title: step?.title ?? `Screenshot ${index + 1}`, image, capture, evidenceId, status: failed?.message ?? '' }];
    });
    return [...plannedCards, ...capturedCards];
  });
  // Planned placeholders describe missing captures; they are not screenshots.
  let shotCount = $derived(evidenceIds.length || (planSteps ? 0 : '—'));
  let displayedCaptures = $derived(cards.filter(card => card.image));
  let mediaAvailable = $derived(runs.accessMode !== 'history-only' || terminal);
  let incomplete = $derived(!loading && !failure && mediaAvailable && (loadFailures.length > 0 || (images.length > 0 && images.length < evidenceIds.length)));
  let incompleteMessage = $derived(loadFailures.length
    ? `${loadFailures.length} of ${evidenceIds.length} screenshots could not be loaded.`
    : screenshotGalleryIncompleteMessage(images.length, evidenceIds.length));
  let loadedRun: string | null = null;
  let loadedClient: RunClient | null = null;
  let loadedMode: RunClient['accessMode'];
  let loadedReadable = false;
  let loadedRetry = 0;
  let scopeGen = 0;
  let activeRequests = 0;
  let currentIds: string[] = [];
  const inFlight = new Set<string>();
  const failedById = new Map<string, ScreenshotLoadFailure>();
  const cached = new Map<string, { screenshot: RunScreenshot; url: string }>();
  const release = () => { for (const item of cached.values()) URL.revokeObjectURL(item.url); cached.clear(); };
  const syncGalleryState = () => {
    images = currentIds.flatMap(evidenceId => cached.has(evidenceId) ? [cached.get(evidenceId)!] : []);
    loadFailures = currentIds.flatMap(evidenceId => failedById.has(evidenceId) ? [failedById.get(evidenceId)!] : []);
  };
  onDestroy(() => {
    scopeGen += 1;
    activeRequests = 0;
    inFlight.clear();
    failedById.clear();
    release();
  });
  // Parent receipt/title refreshes must not retry failed or pending evidence.
  // Only explicit evidence, authority or retry changes start another request.
  let screenshotClient = $derived(runs);
  let screenshotRequest = $derived(JSON.stringify({ runId, evidenceKey, retry, readable: runs.accessMode !== 'history-only' || terminal, accessMode: runs.accessMode }));
  $effect(() => {
    const client = screenshotClient;
    const { runId: id, evidenceKey: key, retry: retryCount, readable } = JSON.parse(screenshotRequest) as { runId: string; evidenceKey: string; retry: number; readable: boolean };
    const ids = key ? key.split(':') : [];
    const idSet = new Set(ids);
    currentIds = ids;

    const hardReset = loadedRun !== id || loadedClient !== client || loadedMode !== client.accessMode || !readable;
    const retryReset = loadedRetry !== retryCount;
    const becameReadable = readable && !loadedReadable;
    if (hardReset || retryReset || becameReadable) {
      scopeGen += 1;
      activeRequests = 0;
      inFlight.clear();
      failedById.clear();
      loadedRun = id;
      loadedClient = client;
      loadedMode = client.accessMode;
      loadedReadable = readable;
      loadedRetry = retryCount;
      if (hardReset) release();
      failure = null;
      loading = false;
      untrack(() => { syncGalleryState(); });
    }

    for (const [evidenceId, item] of cached) if (!idSet.has(evidenceId)) {
      URL.revokeObjectURL(item.url);
      cached.delete(evidenceId);
    }
    for (const evidenceId of failedById.keys()) if (!idSet.has(evidenceId)) {
      failedById.delete(evidenceId);
    }

    const missing = readable ? ids.filter(evidenceId => !cached.has(evidenceId) && !inFlight.has(evidenceId) && !failedById.has(evidenceId)) : [];
    if (missing.length > 0) {
      const gen = scopeGen;
      for (const evidenceId of missing) inFlight.add(evidenceId);
      activeRequests += 1;
      loading = true;
      void client.loadScreenshots(id, missing).then(result => {
        if (gen !== scopeGen) return;
        const gallery: RunScreenshotGallery = Array.isArray(result) ? { screenshots: result as readonly RunScreenshot[], failures: [] } : result as RunScreenshotGallery;
        const activeIdSet = new Set(currentIds);
        let galleryBytes = [...cached.values()].reduce((total, item) => total + item.screenshot.bytes.byteLength, 0);
        for (const screenshot of gallery.screenshots) {
          const evidenceId = screenshot.evidence.evidenceId;
          if (!activeIdSet.has(evidenceId) || cached.has(evidenceId)) continue;
          if (galleryBytes + screenshot.bytes.byteLength > maximumScreenshotGalleryBytes) {
            failedById.set(evidenceId, { evidenceId, message: 'The screenshot exceeds the gallery size limit.' });
            continue;
          }
          galleryBytes += screenshot.bytes.byteLength;
          const url = URL.createObjectURL(new Blob([screenshot.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          cached.set(evidenceId, { screenshot, url });
          failedById.delete(evidenceId);
        }
        for (const item of gallery.failures) {
          if (activeIdSet.has(item.evidenceId) && !cached.has(item.evidenceId)) {
            failedById.set(item.evidenceId, item);
          }
        }
        if (currentIds.every(evidenceId => cached.has(evidenceId))) {
          failure = null;
        }
        syncGalleryState();
      }).catch(error => {
        if (gen !== scopeGen) return;
        if (isAuthFailure(error)) {
          scopeGen += 1;
          activeRequests = 0;
          inFlight.clear();
          failedById.clear();
          release();
          images = [];
          loadFailures = [];
          loading = false;
        } else {
          syncGalleryState();
        }
        failure = error instanceof Error ? error.message : 'Run screenshots are unavailable.';
      }).finally(() => {
        if (gen !== scopeGen) return;
        for (const evidenceId of missing) inFlight.delete(evidenceId);
        activeRequests = Math.max(0, activeRequests - 1);
        loading = activeRequests > 0;
      });
    } else {
      untrack(() => { syncGalleryState(); });
    }
  });
</script>
{#snippet content()}
  <div class="run-evidence-content" class:is-graph={graph} style:--screenshot-aspect={frameAspect}>

    {#if !mediaAvailable}<p role="status">Screenshots are available after this Run finishes.</p>{/if}
    {#if loading}<p role="status">Loading verified Run screenshots…</p>{/if}
    {#if failure}
      <RunDiagnosticNotice tone="error" code="SCREENSHOTS_UNAVAILABLE" title="Could not load screenshots" detail={failure} actionLabel="Try screenshots again" onAction={() => { retry += 1; }} />
    {/if}
    {#if incomplete}
      <RunDiagnosticNotice tone="warning" code="PARTIAL_GALLERY" title="Some screenshots failed to load" detail={incompleteMessage} actionLabel="Try screenshots again" onAction={() => { retry += 1; }} />
    {/if}
    {#if cards.length === 0 && !loading && !failure && mediaAvailable}
      <p>{evidenceIds.length ? 'Captured screenshots are being finalized.' : terminal ? 'No screenshots are reported for this Run.' : 'Screenshots will appear as steps complete.'}</p>
      {#if evidenceIds.length && terminal}<button type="button" class="qa-run-action-btn qa-run-action-btn--secondary" onclick={() => { retry += 1; }}>Try screenshots again</button>{/if}
    {/if}
    {#if cards.length && mediaAvailable}<ol class="run-evidence-gallery">{#each cards as card (card.key)}
      <li class:is-selected={graph && selectedStepId !== null && card.stepId === selectedStepId}><figure>
      {#if card.image}
      {@const captureNumber = displayedCaptures.indexOf(card) + 1}
      <!-- Evidence hashes are verified by the client before rendering. -->
      <figcaption><strong>{card.title}</strong><span>{formatDate(card.image.screenshot.evidence.capturedAt)}</span></figcaption>
      {#if graph}<div class="screen-node-heading"><strong>{card.position !== null ? `Step ${card.position}` : `Screen ${captureNumber}`}</strong><span>{card.capture?.replayOffsetMs != null ? formatDuration(card.capture.replayOffsetMs) : 'Time not reported'}</span></div>{/if}
      <a href={card.image.url} target="_blank" rel="noreferrer" aria-label="Open Run screenshot {captureNumber} full size"><img src={card.image.url} alt="Run screenshot {captureNumber} of {displayedCaptures.length}" /></a>
      {#if graph && card.stepId}<p class="screen-node-title">{card.title}</p>{/if}
      <div class="screenshot-actions">
        {#if graph && card.capture && onSelect && (!terminal || card.capture.replayOffsetMs !== null)}<button onclick={() => onSelect?.(card.capture?.eventId ?? '')} aria-label="Show screenshot {captureNumber} in {terminal ? 'replay' : 'transcript'}">{terminal ? 'Replay' : 'View step'} ↗</button>{/if}
        <a href={card.image.url} target="_blank" rel="noreferrer" aria-label="View Run screenshot {captureNumber}">View</a>
        <a href={card.image.url} download={`${runId}-screenshot-${captureNumber}.png`} aria-label="Download Run screenshot {captureNumber}">Download</a>
      </div>
      {:else}
        <div class="screenshot-placeholder" class:viewport-unreported={!viewport} class:is-waiting={card.status === 'Pending' || loading}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6" /></svg></div>
        <figcaption><strong>{card.title}</strong><span>{card.status}</span></figcaption>
      {/if}
    </figure></li>{/each}</ol>{/if}
  </div>
{/snippet}
{#if graph}
  <section class="screengraph" aria-label="Screengraph">
    <header><div><h3>Visual journey</h3><p>Captured screens linked to this Run’s steps.</p></div><span>{shotCount} {shotCount === 1 ? 'screen' : 'screens'}</span></header>
    {@render content()}
  </section>
{:else}
  <section class="run-evidence-disclosure">
    <h3><span>{title}</span><small>{shotCount}</small></h3>
    {@render content()}
  </section>
{/if}

<style>
  .screengraph header { display: flex; justify-content: space-between; align-items: start; gap: 12px; padding: 4px 0 16px; }
  .screengraph h3 { margin: 0 0 4px; font-size: 13px; }
  .screengraph header p { margin: 0; color: var(--muted); font-size: 12px; }
  .screengraph header > span { white-space: nowrap; color: var(--muted); font: 11px var(--font-mono); }
  .is-graph { padding: 0; }
  .is-graph .run-evidence-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 20px; margin: 0; padding: 0; list-style: none; }
  .is-graph li { min-width: 0; border: 1px solid var(--line-soft); background: var(--paper-soft); }
  .is-graph li.is-selected { outline: 2px solid var(--accent); outline-offset: 2px; }
  .is-graph figure { display: flex; flex-direction: column; margin: 0; padding: 10px; }
  .is-graph .screen-node-heading { order: 1; }
  .is-graph a { order: 2; }
  .is-graph .screen-node-title { order: 3; }
  .is-graph .screenshot-actions { order: 4; }
  .is-graph figcaption { order: 5; }
  .is-graph img { display: block; width: 100%; max-height: none; height: auto; aspect-ratio: var(--screenshot-aspect); object-fit: contain; background: #0b0b0e; }
  .screen-node-heading { display: flex; justify-content: space-between; gap: 8px; padding-bottom: 8px; font: 11px var(--font-mono); }
  .screen-node-title { font-size: 12px; line-height: 1.5; }
  .run-evidence-disclosure h3 { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 12px 0 8px; font: 700 11px var(--font-mono); text-transform: uppercase; }
  .run-evidence-content:not(.is-graph) { padding: 0 0 12px; }
  .run-evidence-content:not(.is-graph) .run-evidence-gallery { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; align-items: stretch; }
  .run-evidence-content:not(.is-graph) li { display: flex; min-width: 0; }
  .run-evidence-content:not(.is-graph) figure { display: flex; flex-direction: column; width: 100%; margin: 0; border: 1px solid var(--line-soft); background: var(--surface); }
  .run-evidence-content:not(.is-graph) figure > a { order: 1; display: block; background: var(--paper-soft); }
  .run-evidence-content:not(.is-graph) img { display: block; width: 100%; max-height: 200px; height: auto; aspect-ratio: var(--screenshot-aspect); object-fit: contain; background: var(--paper-soft); }
  .screenshot-placeholder { position: relative; display: grid; place-items: center; width: 100%; max-height: none; height: auto; aspect-ratio: var(--screenshot-aspect); background: var(--paper-soft); color: var(--muted); overflow: hidden; }
  .screenshot-placeholder.viewport-unreported { min-height: 120px; }
  .screenshot-placeholder.is-waiting::before { content: ''; position: absolute; inset: 0; background: linear-gradient(100deg, transparent 25%, var(--surface) 50%, transparent 75%); transform: translateX(-100%); animation: screenshot-shimmer 1.6s ease-in-out infinite; will-change: transform; pointer-events: none; }
  .is-graph .screenshot-placeholder { background: #0b0b0e; }
  .is-graph .screenshot-placeholder.is-waiting::before { background: linear-gradient(100deg, transparent 25%, #22232a 50%, transparent 75%); }
  .screenshot-placeholder svg { position: relative; z-index: 1; width: 28px; height: 28px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: square; stroke-linejoin: miter; }
  @keyframes screenshot-shimmer { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
  @media (prefers-reduced-motion: reduce) { .screenshot-placeholder.is-waiting::before { display: none; animation: none; } }
  .run-evidence-content:not(.is-graph) figcaption { order: 2; display: flex; flex-direction: column; align-items: stretch; gap: 2px; text-align: left; padding: 8px 8px 0; border-top: 1px solid var(--line-soft); }
  .run-evidence-content:not(.is-graph) figcaption strong { overflow-wrap: anywhere; font-size: 12px; font-weight: 600; line-height: 1.35; }
  .run-evidence-content:not(.is-graph) figcaption span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: var(--muted); }
  .screenshot-actions button { padding: 6px 10px; color: var(--text); background: var(--surface-raised); font-size: 12px; }
  .screenshot-actions { display: flex; align-items: center; gap: 8px; padding: 8px 0; }
  .run-evidence-content:not(.is-graph) .screenshot-actions { order: 3; justify-content: space-between; margin-top: auto; padding: 4px 8px; }
  .screenshot-actions a { padding: 6px 10px; border: 1px solid var(--line-soft); border-radius: 0; color: var(--text); font-size: 12px; text-decoration: none; }
  .run-evidence-content:not(.is-graph) .screenshot-actions a { display: inline-flex; align-items: center; min-height: 24px; padding: 0; border: 0; background: transparent; color: var(--muted); font: 600 11px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; }
  .screenshot-actions a:hover { border-color: var(--accent-strong); color: var(--text); }
  .screenshot-actions a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  @media (max-width: 900px) {
    .screenshot-actions a { min-height: 44px; display: inline-flex; align-items: center; }
    .run-evidence-content:not(.is-graph) .screenshot-actions a { min-height: 32px; }
    .run-evidence-content:not(.is-graph) .screenshot-actions { padding: 0 8px; }
  }
</style>
