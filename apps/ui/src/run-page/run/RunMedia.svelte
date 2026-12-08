<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { runHistoryOnlyMessage, type RunClient } from './model';
  import ReplayControls from './ReplayControls.svelte';
  import NativeRunFrame from './NativeRunFrame.svelte';
  import type { NativeRunDevice } from './run-presentation';
  import type { RunTimelineStep } from './run-transcript';
  import { replayRate, type ReplaySpeed } from './replay-speed';
  import { formatDuration } from './run-detail-model';
  import { clampSeekSeconds, keyframeSeekNeedsCatchUp } from './replay-seek';
  import { missingAttemptRecordingMessage, type RecordingAvailability } from './recording-availability';

  let { runs, runId, mediaKind = 'unknown', nativeDevice = null, cancellationRequested = false, recording = undefined, evidenceRevision = '', terminal, liveViewReady, awaitingFinalResult = false, selectedOffsetMs, selectedStepId, seekVersion, timeline, totalSteps, elapsedMs, viewport = null, onSelect, onPlayback, onPlayhead, onRecording }: {
    mediaKind?: 'native' | 'browser' | 'unknown';
    nativeDevice?: NativeRunDevice | null;
    cancellationRequested?: boolean;
    recording?: RecordingAvailability;
    evidenceRevision?: string;
    runs: RunClient; runId: string; terminal: boolean; awaitingFinalResult?: boolean; liveViewReady: boolean; selectedOffsetMs: number | null; selectedStepId: string | null; seekVersion: number;
    onRecording?: (value: { runId: string; url: string | null; mediaType: string; error: string | null; omitted?: boolean }) => void;
    viewport?: { width: number; height: number } | null;
    timeline: readonly RunTimelineStep[]; totalSteps: number; elapsedMs: number | null; onSelect: (id: string) => void; onPlayback: (id: string) => void;
    onPlayhead?: (value: { playing: boolean; positionMs: number; durationMs: number }) => void;
  } = $props();
  let mediaUrl = $state<string | null>(null);
  let liveUrl = $state<string | null>(null);
  let mediaFailure = $state<string | null>(null);
  let liveViewport = $state<{ width: number; height: number } | null>(null);
  let dimensions = $derived(nativeDevice?.viewport ?? (terminal ? viewport : liveViewport ?? viewport));
  let platformLabel = $derived(nativeDevice ? nativeDevice.platform === 'ios' ? 'iOS' : nativeDevice.platform === 'desktop' ? 'Desktop' : 'Android' : mediaKind === 'browser' ? 'Chrome' : 'Run');
  let speed = $state<ReplaySpeed>('1');
  let actualRate = $state(1);
  let video = $state<HTMLVideoElement>();
  let recordingDuration = $state<number | null>(null);
  let positionMs = $state(0);
  let playing = $state(false);
  let playPending = $state(false);
  let playbackError = $state<string | null>(null);
  let replayStage = $state<HTMLDivElement>();
  let display = $state<HTMLDivElement>();
  let displaySize = $state({ width: 0, height: 0 });
  let videoSize = $state<{ width: number; height: number } | null>(null);
  let sourceSize = $derived((terminal ? videoSize : null) ?? dimensions ?? displaySize);
  let mediaScale = $derived(sourceSize.width > 0 && sourceSize.height > 0
    ? Math.max(0, Math.min(1, displaySize.width / sourceSize.width, displaySize.height / sourceSize.height)) : 1);
  let retry = $state(0);
  let seekTargetSec: number | null = null;
  let stopCatchUp: (() => void) | undefined;
  // The replay's playhead, on the transcript clock, for the transcript to follow. Live has no playhead.
  $effect(() => { const value = { playing: terminal && playing, positionMs, durationMs: recordingDuration ?? 0 }; untrack(() => onPlayhead?.(value)); });
  onDestroy(() => onPlayhead?.({ playing: false, positionMs: 0, durationMs: 0 }));
  $effect(() => {
    const element = display;
    if (!element) return;
    const measure = (width: number, height: number) => { displaySize = { width: Math.max(0, width), height: Math.max(0, height) }; };
    measure(element.clientWidth, element.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const entry = entries.find(candidate => candidate.target === element);
      if (entry) measure(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  });
  let maximum = $derived(recordingDuration !== null && recordingDuration > 0 ? recordingDuration : Math.max(1, ...timeline.map(step => step.completedReplayOffsetMs ?? step.replayOffsetMs)));
  let completed = $derived(timeline.filter(step => step.outcome !== 'STARTED').length);
  let count = $derived(Math.max(totalSteps, timeline.length));
  let selected = $derived(timeline.find(step => step.stepId === selectedStepId) ?? timeline.at(-1));
  let effectiveRecording = $derived<RecordingAvailability>(recording ?? (terminal ? { kind: 'playable', attempt: undefined } : { kind: 'live' }));

  // Receipt objects change on every poll. Only media authority changes may
  // replace a loaded viewer/Blob; a refresh must preserve playback and pixels.
  let mediaIdentity = $derived(JSON.stringify({ runId, terminal, liveViewReady, recording: effectiveRecording, evidenceRevision, retry, mediaKind }));
  let mediaClient = $derived(runs);
  let recordingOmitted = $derived(effectiveRecording.kind === 'omitted');
  // The effect owns one capability-refresh timer or one verified recording Blob.
  $effect(() => {
    const parsed = JSON.parse(mediaIdentity) as { runId: string; terminal: boolean; liveViewReady: boolean; recording: RecordingAvailability; mediaKind: 'native' | 'browser' | 'unknown' };
    const { runId: id, terminal: final, liveViewReady: ready, recording: availability, mediaKind: kind } = parsed;
    const client = mediaClient;
    const report = untrack(() => onRecording);
    let active = true; let timer: ReturnType<typeof setTimeout> | undefined; let objectUrl: string | null = null;
    report?.({ runId: id, url: null, mediaType: 'video/mp4', error: null });
    videoSize = null; mediaUrl = null; liveUrl = null; liveViewport = null; mediaFailure = null; recordingDuration = null; positionMs = 0; playing = false; playbackError = null; playPending = false;
    if (client.accessMode === 'history-only' && !final) {
      mediaFailure = runHistoryOnlyMessage;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: runHistoryOnlyMessage });
    } else if (final && (availability.kind === 'omitted' || availability.kind === 'failed' || availability.kind === 'missing_attempt')) {
      mediaFailure = availability.message;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: availability.message, omitted: availability.kind === 'omitted' });
    } else if (final && (availability.kind !== 'playable' || (client.accessMode === 'history-only' && availability.attempt === undefined))) {
      const message = missingAttemptRecordingMessage;
      mediaFailure = message;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: message });
    } else if (final && availability.kind === 'playable') void client.loadReplayVideo(id, availability.attempt).then(loaded => {
      if (!active) return;
      objectUrl = URL.createObjectURL(new Blob([loaded.bytes as Uint8Array<ArrayBuffer>], { type: loaded.mediaType }));
      mediaUrl = objectUrl;
      report?.({ runId: id, url: objectUrl, mediaType: loaded.mediaType, error: null });
    }).catch(error => { if (active) { mediaFailure = error instanceof Error ? error.message : 'Finalized replay is unavailable.'; report?.({ runId: id, url: null, mediaType: 'video/mp4', error: mediaFailure }); } });
    else if (ready && (kind === 'browser' || kind === 'unknown')) {
      const issue = async () => {
        try {
          const capability = await client.getLiveView(id);
          if (!active) return;
          liveUrl = capability.url; liveViewport = capability.viewport; mediaFailure = null;
          timer = setTimeout(() => { void issue(); }, Math.max(1000, Math.min(90000, Date.parse(capability.expiresAt) - Date.now() - 10000)));
        } catch (error) {
          if (active) { liveUrl = null; mediaFailure = error instanceof Error ? error.message : 'Live View is unavailable.'; }
        }
      };
      void issue();
    }
    return () => {
      active = false;
      seekTargetSec = null;
      stopCatchUp?.();
      if (timer) clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  });
  // Explicit seeks must not run on playback-follow selection updates.
  $effect(() => { seekVersion; const element = video; if (element) untrack(() => seek(element)); });
  $effect(() => { const element = video; speed; timeline; if (element) untrack(() => updateRate(element)); });
  function updateRate(element: HTMLVideoElement) {
    if (stopCatchUp) return;
    const rate = replayRate(speed, element.currentTime * 1000, timeline);
    element.playbackRate = rate; actualRate = rate;
  }
  function adjacent(direction: -1 | 1) {
    const offset = video ? video.currentTime * 1000 : (selectedOffsetMs ?? 0);
    const ordered = [...timeline].sort((a, b) => a.replayOffsetMs - b.replayOffsetMs);
    const next = direction === 1 ? ordered.find(step => step.replayOffsetMs > offset + 1)
      : ordered.filter(step => step.replayOffsetMs < offset - 1).at(-1);
    if (next) onSelect(next.eventId);
  }
  function seek(element: HTMLVideoElement) {
    if (selectedOffsetMs !== null && Number.isFinite(element.duration)) {
      applySeek(element, selectedOffsetMs / 1000);
    }
  }
  function scrub(offsetMs: number) {
    if (!video || !Number.isFinite(video.duration) || !Number.isFinite(offsetMs)) return;
    applySeek(video, offsetMs / 1000);
    follow(positionMs);
  }
  function applySeek(element: HTMLVideoElement, seconds: number) {
    stopCatchUp?.();
    const target = clampSeekSeconds(seconds, element.duration);
    seekTargetSec = target;
    element.currentTime = target;
    positionMs = element.currentTime * 1000;
    updateRate(element);
  }
  function onSeeked(element: HTMLVideoElement) {
    positionMs = element.currentTime * 1000;
    updateRate(element);
    const target = seekTargetSec;
    seekTargetSec = null;
    if (target !== null && keyframeSeekNeedsCatchUp(element.currentTime, target, element.paused)) {
      catchUp(element, target);
    }
  }
  function catchUp(element: HTMLVideoElement, target: number) {
    const previousRate = element.playbackRate;
    let frame: number | undefined;
    const stop = () => {
      if (stopCatchUp !== stop) return;
      stopCatchUp = undefined;
      clearTimeout(deadline);
      if (frame !== undefined) cancelAnimationFrame(frame);
      element.pause();
      element.playbackRate = previousRate;
      if (video === element && element.isConnected) {
        positionMs = element.currentTime * 1000;
        updateRate(element);
      }
    };
    const deadline = setTimeout(stop, 10_000);
    stopCatchUp = stop;
    element.playbackRate = 8;
    function tick() {
      if (stopCatchUp !== stop) return;
      if (!element.isConnected || element.paused || element.ended || element.currentTime >= target - 0.05) stop();
      else frame = requestAnimationFrame(tick);
    }
    void element.play().then(tick, stop);
  }
  async function togglePlayback() {
    const element = video;
    if (!element || playPending) return;
    playbackError = null;
    if (stopCatchUp) { stopCatchUp(); return; }
    if (!element.paused && !element.ended) { element.pause(); return; }
    playPending = true;
    try { await element.play(); }
    catch { if (video === element && element.isConnected) playbackError = 'Playback could not start. Try Play again.'; }
    finally { if (video === element && element.isConnected) playPending = false; }
  }
  async function toggleFullscreen() {
    const stage = replayStage;
    if (!stage) return;
    try {
      if (document.fullscreenElement === stage) await document.exitFullscreen();
      else await stage.requestFullscreen();
    } catch { if (stage.isConnected) playbackError = 'Fullscreen is unavailable in this browser.'; }
  }
  function follow(offset: number) {
    const step = [...timeline].reverse().find(candidate => candidate.replayOffsetMs <= offset + 250) ?? timeline[0];
    if (step && step.stepId !== selectedStepId) onPlayback(step.eventId);
  }
  const label = (step: RunTimelineStep) => `Step ${step.position} ${step.outcome === 'STARTED' ? (awaitingFinalResult || terminal ? 'result pending' : 'started') : step.outcome === 'ERROR' ? 'needs attention' : step.outcome.toLowerCase()} at ${formatDuration(step.replayOffsetMs)}: ${step.title}`;
</script>
<section class="recording-replay" class:is-native={Boolean(nativeDevice)} aria-labelledby="recording-replay-title">
        <div class="replay-stage" bind:this={replayStage}>
        <div class="media-frame-heading">
          <h2 id="recording-replay-title">{terminal ? 'Replay' : 'Live View'}</h2>
          <span class="media-frame-heading__viewport" aria-label={mediaKind === 'browser' ? 'Browser viewport' : 'Device viewport'}>{dimensions ? `${dimensions.width} × ${dimensions.height} · ${platformLabel}` : 'Viewport pending'}{#if terminal && recordingDuration !== null && elapsedMs !== null && elapsedMs - recordingDuration > 5000} · Recording {formatDuration(recordingDuration)} of {formatDuration(elapsedMs)} run time{/if}</span>
        </div>
        <div class="recording-display" bind:this={display} role="region" aria-label={terminal ? 'Recording display' : 'Live View display'}>
        <div class="browser-media__viewport {terminal ? 'is-replay' : 'is-live'}" style:width="{sourceSize.width * mediaScale}px" style:height="{sourceSize.height * mediaScale}px">
          {#if nativeDevice && !terminal}
            {#if runs.accessMode === 'history-only'}<p class="native-media-status" role="status">{runHistoryOnlyMessage}</p>
            {:else if ['STOPPED', 'CRASHED', 'DISCONNECTED'].includes(nativeDevice.state)}<p class="native-media-status" role="status">Device Live View is unavailable.</p>
            {:else if runs.nativeFrames}<NativeRunFrame frames={runs.nativeFrames} {runId} attempt={nativeDevice.attempt} platform={nativeDevice.platform} viewport={nativeDevice.viewport} {liveViewReady} {terminal} {cancellationRequested} />
            {:else}<p class="native-media-status" role="status">Native Live View is unavailable in this environment.</p>{/if}
          {:else if liveUrl || mediaUrl}
          {#if liveUrl}<iframe style:width="{sourceSize.width}px" style:height="{sourceSize.height}px" style:transform="scale({mediaScale})" class="browser-media__live" title="Read-only full-Chrome Live View" src={liveUrl} referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin"></iframe>{/if}
          {#if mediaUrl}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video bind:this={video} class="browser-media__video" src={mediaUrl} playsinline disablepictureinpicture preload="metadata" aria-label={mediaKind === 'browser' ? 'Authoritative full-Chrome recording' : `Authoritative ${platformLabel} recording`} onloadedmetadata={event => { videoSize = event.currentTarget.videoWidth > 0 && event.currentTarget.videoHeight > 0 ? { width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight } : null; recordingDuration = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration * 1000 : null; seek(event.currentTarget); updateRate(event.currentTarget); }} ondurationchange={event => { recordingDuration = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration * 1000 : null; }} onplay={() => { playing = true; playbackError = null; }} onpause={() => { playing = false; }} onended={() => { playing = false; }} onerror={() => { playing = false; playbackError = 'The recording could not be played. Retry media to reload it.'; }} onseeking={event => { positionMs = event.currentTarget.currentTime * 1000; updateRate(event.currentTarget); }} onseeked={event => { onSeeked(event.currentTarget); }} ontimeupdate={event => { positionMs = event.currentTarget.currentTime * 1000; updateRate(event.currentTarget); if (!stopCatchUp) follow(positionMs); }}></video>
          {/if}
        {:else}<div class="recording-replay__empty">{#if mediaFailure}<h3>{recordingOmitted ? 'Recording omitted' : terminal ? 'Recording evidence unavailable' : 'Live View unavailable'}</h3><p role={recordingOmitted ? 'status' : 'alert'}>{mediaFailure}</p>{:else}<p role="status">{awaitingFinalResult ? 'Live View ended. Replay is unavailable until a final result and recording are recorded.' : terminal ? 'Loading verified replay…' : liveViewReady ? 'Preparing Live View…' : 'Live View is not available yet. It appears only when this Run reports a supported viewer.'}</p>{/if}</div>{/if}
        </div>
        </div>
        {#snippet achievementTimeline()}
        {#if timeline.length > 0}<section class="run-achievement-timeline" aria-label="Test achievement timeline">
          <span class="visually-hidden" aria-live="polite">Step {selected?.position} of {count} · {selected?.outcome === 'STARTED' ? (awaitingFinalResult || terminal ? 'Result pending' : 'In progress') : selected?.outcome.toLowerCase()}</span>
          <div class="run-achievement-timeline__rail" aria-label="{completed} of {count} test steps complete">
            {#each timeline as step (`${step.stepId}:${step.attempt}`)}
              {#if terminal}<button class="run-achievement-stamp run-achievement-stamp--{step.outcome.toLowerCase()} {step.stepId === selected?.stepId ? 'is-selected' : ''}" style:left="{Math.min(98.5, Math.max(1.5, step.replayOffsetMs / maximum * 100))}%" aria-label={label(step)} aria-current={step.stepId === selected?.stepId ? 'step' : undefined} title={label(step)} onclick={() => onSelect(step.eventId)}></button>
              {:else}<span class="run-achievement-stamp run-achievement-stamp--{step.outcome.toLowerCase()}" style:left="{Math.min(98.5, Math.max(1.5, step.replayOffsetMs / maximum * 100))}%" role="img" aria-label={label(step)}></span>{/if}
            {/each}
          </div>
        </section>{/if}
        {/snippet}
        {#if recordingOmitted}
          {@render achievementTimeline()}
        {:else if terminal}
          <ReplayControls enabled={Boolean(mediaUrl)} canSeek={Boolean(mediaUrl)} {playing} pending={playPending} positionMs={mediaUrl ? positionMs : null} durationMs={recordingDuration} {speed} {actualRate} hasSteps={timeline.length > 0} canFullscreen={Boolean(replayStage?.requestFullscreen)} retryAvailable={Boolean(mediaFailure || playbackError)} error={playbackError} onToggle={() => { void togglePlayback(); }} onSeek={scrub} onSpeed={value => { speed = value; }} onStep={adjacent} onFullscreen={() => { void toggleFullscreen(); }} onRetry={() => { retry += 1; }}>
            {@render achievementTimeline()}
          </ReplayControls>
        {:else}
          <ReplayControls label="Live View controls" enabled={false} canSeek={false} playing={false} pending={false} positionMs={elapsedMs} durationMs={null} speed="1" actualRate={1} hasSteps={timeline.length > 0} canFullscreen={false} retryAvailable={runs.accessMode !== 'history-only' && Boolean(mediaFailure)} error={null} onToggle={() => {}} onSeek={() => {}} onSpeed={() => {}} onStep={() => {}} onFullscreen={() => {}} onRetry={() => { retry += 1; }}>
            {@render achievementTimeline()}
          </ReplayControls>
        {/if}
        </div>
</section>
<style>
  .native-media-status { color: #24201b; background: #fffefa; padding: 16px; }
  .recording-replay { padding: 0; display: flex; flex-direction: column; height: 100%; min-height: 0; box-sizing: border-box; }
  .replay-stage {
    --surface: #16171b;
    --surface-raised: #16171b;
    --paper-soft: #22242a;
    --line-soft: #24252a;
    --line: #44464f;
    --text: #e5e3de;
    --muted: #a9a9b0;
    --success: #079447;
    --danger: #c4372d;
    flex: 1; height: 100%; min-height: 0; display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    background: #0b0b0e; color: var(--text);
  }
  .media-frame-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; padding: 6px 12px; border-bottom: 1px solid #24252a; background: #16171b; color: #a9a9b0; font: 12px/1.5 var(--font-mono); }
  .media-frame-heading h2 { margin: 0; color: #e5e3de; font: 600 12px/1.5 var(--font-mono); text-align: left; }
  .media-frame-heading__viewport { margin-left: auto; text-align: right; }
  .recording-display { min-height: 0; padding: 16px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .recording-display .browser-media__viewport { flex: none; background: #fffefa; outline: 1px solid #44464f; outline-offset: -1px; }
  .recording-display .browser-media__video { height: 100%; width: 100%; aspect-ratio: auto; border: 0; object-fit: contain; }
  .recording-display .browser-media__live { position: absolute; inset: 0; max-width: none; aspect-ratio: auto; transform-origin: top left; }
  .recording-display .recording-replay__empty { width: 100%; height: 100%; min-height: 0; box-sizing: border-box; overflow: auto; }
  @media (max-width: 900px) {
    .recording-replay { height: auto; }
    .replay-stage { height: auto; }
    .recording-display { height: clamp(160px, 22dvh, 240px); padding: 12px; }
    .recording-replay.is-native .recording-display { height: clamp(320px, 58dvh, 640px); }
  }
  .recording-display { min-width: 0; background: #2c2e36; }
  .recording-display .recording-replay__empty { color: #a9a9b0; background: #16171b; border: 1px solid #44464f; }
  .recording-replay__empty h3 { margin: 0; color: #e5e3de; font-size: 14px; line-height: 1.5; }
  .recording-replay__empty p { margin: 8px 0 0; max-width: 48ch; font-size: 12px; line-height: 1.6; }
  .replay-stage:fullscreen { height: 100%; display: grid; background: var(--surface-raised); padding: 12px; overflow: auto; }
  .replay-stage:fullscreen .recording-display { height: auto; min-height: 0; }
  .run-achievement-timeline { position: absolute; inset: 0 5px; height: 100%; margin: 0; pointer-events: none; }
  .run-achievement-timeline__rail { height: 100%; background: transparent; }
  .run-achievement-timeline .run-achievement-stamp { pointer-events: auto; width: 16px; min-width: 16px; height: 32px; min-height: 32px; border: 0; background: transparent; color: var(--muted); box-shadow: none; transform: translate(-50%, -50%); animation: none; }
  .run-achievement-stamp::after { content: ''; position: absolute; width: 4px; height: 8px; left: 50%; top: 50%; transform: translate(-50%, -50%); background: currentColor; opacity: .85; }
  .run-achievement-timeline .run-achievement-stamp--passed { color: var(--success); }
  .run-achievement-timeline .run-achievement-stamp--failed, .run-achievement-timeline .run-achievement-stamp--error { color: var(--danger); }
  .run-achievement-stamp.is-selected::after, .run-achievement-stamp:hover::after { opacity: 1; height: 12px; }
  .run-achievement-timeline .run-achievement-stamp:focus-visible { outline: 1px solid var(--accent-strong); outline-offset: 0; }
  @media (max-width: 760px) { .run-achievement-timeline .run-achievement-stamp { height: 44px; min-height: 44px; } }
  .recording-replay__empty { min-height: 220px; flex-direction: column; justify-content: center; text-align: center; padding: 24px; }
</style>
