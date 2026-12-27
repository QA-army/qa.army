<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { RUN_MEDIA_STAGE_MACHINE, type RunMediaStageStatus } from '@qa-army-platform/contracts';
  import { isAuthFailure, runHistoryOnlyMessage, type RunClient, type RunExploration } from './model';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import ReplayControls from './ReplayControls.svelte';
  import NativeRunFrame from './NativeRunFrame.svelte';
  import type { NativeRunDevice } from './run-presentation';
  import type { RunTimelineStep } from './run-transcript';
  import { replayRate, type ReplaySpeed } from './replay-speed';
  import { formatDuration } from './run-detail-model';
  import { clampSeekSeconds, keyframeSeekNeedsCatchUp } from './replay-seek';
  import { missingAttemptRecordingMessage, type RecordingAvailability } from './recording-availability';

  let { runs, runId, attempt = 1, mediaKind = 'unknown', nativeDevice = null, cancellationRequested = false, recording = undefined, evidenceRevision = '', terminal, liveViewReady, awaitingFinalResult = false, selectedOffsetMs, selectedStepId, seekVersion, timeline, totalSteps, elapsedMs, viewport = null, exploration = null, onSelect, onPlayback, onPlayhead, onRecording }: {
    attempt?: number | null;
    mediaKind?: 'native' | 'browser' | 'unknown';
    nativeDevice?: NativeRunDevice | null;
    cancellationRequested?: boolean;
    recording?: RecordingAvailability;
    evidenceRevision?: string;
    runs: RunClient; runId: string; terminal: boolean; awaitingFinalResult?: boolean; liveViewReady: boolean; selectedOffsetMs: number | null; selectedStepId: string | null; seekVersion: number;
    onRecording?: (value: { runId: string; url: string | null; mediaType: string; error: string | null; omitted?: boolean }) => void;
    viewport?: { width: number; height: number } | null;
    exploration?: RunExploration | null;
    timeline: readonly RunTimelineStep[]; totalSteps: number; elapsedMs: number | null; onSelect: (id: string) => void; onPlayback: (id: string) => void;
    onPlayhead?: (value: { playing: boolean; positionMs: number; durationMs: number }) => void;
  } = $props();
  let mediaStage = $state<RunMediaStageStatus>(RUN_MEDIA_STAGE_MACHINE.initial);
  let mediaUrl = $state<string | null>(null);
  let liveUrl = $state<string | null>(null);
  let browserFrameFallback = $state(false);
  let mediaFailure = $state<string | null>(null);
  let mediaErrorCode = $state<string | null>(null);
  let mediaType = $state<'video/mp4' | 'video/webm'>('video/mp4');
  let initialSeekApplied = false;
  let liveViewport = $state<{ width: number; height: number } | null>(null);
  let videoSize = $state<{ width: number; height: number } | null>(null);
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
  let isFullscreen = $state(false);
  let pseudoFullscreen = $state(false);
  let displaySize = $state({ width: 0, height: 0 });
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
  let maximum = $derived(recordingDuration !== null && recordingDuration > 0 ? recordingDuration : Math.max(1, elapsedMs ?? 0, ...timeline.map(step => step.completedReplayOffsetMs ?? step.replayOffsetMs)));
  let effectiveDurationMs = $derived.by(() => {
    if (recordingDuration !== null && Number.isFinite(recordingDuration) && recordingDuration > 0) return recordingDuration;
    const fallback = Math.max(elapsedMs ?? 0, ...timeline.map(step => step.completedReplayOffsetMs ?? step.replayOffsetMs));
    return fallback > 0 ? fallback : null;
  });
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
    videoSize = null; mediaUrl = null; liveUrl = null; browserFrameFallback = false; liveViewport = null; mediaFailure = null; mediaErrorCode = null; recordingDuration = null; positionMs = 0; playing = false; playbackError = null; playPending = false; initialSeekApplied = false;
    mediaStage = 'waiting_for_session';
    if (client.accessMode === 'history-only' && !final) {
      mediaStage = 'media_error';
      mediaFailure = runHistoryOnlyMessage;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: runHistoryOnlyMessage });
    } else if (final && (availability.kind === 'omitted' || availability.kind === 'failed' || availability.kind === 'missing_attempt')) {
      mediaStage = 'recording_not_captured';
      mediaFailure = availability.message;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: availability.message, omitted: availability.kind === 'omitted' });
    } else if (final && (availability.kind !== 'playable' || (client.accessMode === 'history-only' && availability.attempt === undefined))) {
      const message = missingAttemptRecordingMessage;
      mediaStage = 'recording_not_captured';
      mediaFailure = message;
      report?.({ runId: id, url: null, mediaType: 'video/mp4', error: message });
    } else if (final && availability.kind === 'playable') {
      const delays = [250, 750];
      const loadWithRetry = async (attemptIdx: number): Promise<void> => {
        mediaStage = attemptIdx === 0 ? 'loading_video' : 'finalizing_recording';
        try {
          const loaded = await client.loadReplayVideo(id, availability.attempt);
          if (!active) return;
          mediaType = loaded.mediaType;
          if (loaded.url) {
            mediaUrl = loaded.url;
          } else if (loaded.bytes) {
            objectUrl = URL.createObjectURL(new Blob([loaded.bytes as Uint8Array<ArrayBuffer>], { type: loaded.mediaType }));
            mediaUrl = objectUrl;
          } else {
            throw new Error('Recording URL and bytes are both missing.');
          }
          mediaStage = 'ready_video';
          report?.({ runId: id, url: mediaUrl, mediaType: loaded.mediaType, error: null });
        } catch (error) {
          if (!active) return;
          const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
          const transient = client.accessMode !== 'history-only' && !isAuthFailure(error) && (code === 'not_found' || code === 'unavailable');
          if (transient && attemptIdx < delays.length) {
            mediaStage = 'finalizing_recording';
            timer = setTimeout(() => { void loadWithRetry(attemptIdx + 1); }, delays[attemptIdx]!);
            return;
          }
          mediaStage = transient ? 'recording_not_captured' : 'media_error';
          mediaErrorCode = code ? code.toUpperCase() : 'MEDIA_LOAD_FAILED';
          mediaFailure = error instanceof Error ? error.message : 'Finalized replay is unavailable.';
          report?.({ runId: id, url: null, mediaType: 'video/mp4', error: mediaFailure });
        }
      };
      void loadWithRetry(0);
    } else if (ready && (kind === 'browser' || kind === 'unknown')) {
      const isDenied = (error: unknown) => {
        if (!error || typeof error !== 'object' || !('code' in error)) return false;
        return ['unauthenticated', 'unauthorized', 'forbidden'].includes(String((error as { readonly code?: unknown }).code));
      };
      const capabilityStartedAt = Date.now();
      let capabilityProbes = 0;
      const maxCapabilityProbes = 12;
      const maxCapabilityProbeMs = 12_000;
      // Frames start at once; a slow, missing or broken provider stream must never hold back the picture.
      if (client.nativeFrames && !untrack(() => cancellationRequested)) { browserFrameFallback = true; mediaStage = 'live_stream'; }
      const issue = async () => {
        try {
          const capability = await client.getLiveView(id);
          if (!active) return;
          browserFrameFallback = false;
          mediaStage = 'live_stream';
          liveUrl = capability.url; liveViewport = capability.viewport; mediaFailure = null; mediaErrorCode = null;
          timer = setTimeout(() => { void issue(); }, Math.max(1000, Math.min(90000, Date.parse(capability.expiresAt) - Date.now() - 10000)));
        } catch (error) {
          if (!active) return;
          if (!isDenied(error) && client.nativeFrames && !untrack(() => cancellationRequested)) {
            liveUrl = null;
            browserFrameFallback = true;
            mediaStage = 'live_stream';
            mediaFailure = null;
            mediaErrorCode = null;
            capabilityProbes += 1;
            if (capabilityProbes < maxCapabilityProbes && Date.now() - capabilityStartedAt < maxCapabilityProbeMs) {
              timer = setTimeout(() => { void issue(); }, 1000);
            }
            return;
          }
          browserFrameFallback = false;
          liveUrl = null;
          mediaStage = 'media_error';
          mediaErrorCode = 'LIVE_VIEW_UNAVAILABLE';
          mediaFailure = error instanceof Error ? error.message : 'Live View is unavailable.';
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
    const durationLimit = Number.isFinite(element.duration) ? element.duration : ((effectiveDurationMs ?? 0) / 1000);
    if (selectedOffsetMs !== null && durationLimit > 0) {
      applySeek(element, selectedOffsetMs / 1000);
    }
  }
  function scrub(offsetMs: number) {
    const durationLimit = video && Number.isFinite(video.duration) ? video.duration : ((effectiveDurationMs ?? 0) / 1000);
    if (!video || durationLimit <= 0 || !Number.isFinite(offsetMs)) return;
    applySeek(video, offsetMs / 1000);
    follow(positionMs);
  }
  function applySeek(element: HTMLVideoElement, seconds: number) {
    stopCatchUp?.();
    const durationLimit = Number.isFinite(element.duration) ? element.duration : ((effectiveDurationMs ?? 0) / 1000);
    const target = clampSeekSeconds(seconds, durationLimit);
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
    const previousMuted = element.muted;
    let frame: number | undefined;
    const stop = () => {
      if (stopCatchUp !== stop) return;
      stopCatchUp = undefined;
      clearTimeout(deadline);
      if (frame !== undefined) cancelAnimationFrame(frame);
      element.pause();
      element.playbackRate = previousRate;
      element.muted = previousMuted;
      if (video === element && element.isConnected) {
        positionMs = element.currentTime * 1000;
        updateRate(element);
      }
    };
    const deadline = setTimeout(stop, 10_000);
    stopCatchUp = stop;
    element.muted = true;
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
  $effect(() => {
    const syncFullscreen = () => {
      const fsEl = document.fullscreenElement ?? (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement ?? null;
      isFullscreen = Boolean(replayStage && fsEl === replayStage);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pseudoFullscreen) {
        event.preventDefault();
        event.stopPropagation();
        pseudoFullscreen = false;
      }
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  });
  async function toggleFullscreen() {
    const stage = replayStage as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | undefined;
    if (!stage) return;
    if (pseudoFullscreen) {
      pseudoFullscreen = false;
      return;
    }
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    try {
      if (doc.fullscreenElement === stage || doc.webkitFullscreenElement === stage) {
        if (typeof doc.exitFullscreen === 'function') await doc.exitFullscreen();
        else if (typeof doc.webkitExitFullscreen === 'function') await doc.webkitExitFullscreen();
        return;
      }
      if (typeof stage.requestFullscreen === 'function') {
        await stage.requestFullscreen();
        return;
      }
      if (typeof stage.webkitRequestFullscreen === 'function') {
        await stage.webkitRequestFullscreen();
        return;
      }
    } catch {
      // Fall through to viewport fullscreen when native fullscreen is rejected or unsupported (e.g. iOS).
    }
    pseudoFullscreen = true;
  }
  function follow(offset: number) {
    const step = [...timeline].reverse().find(candidate => candidate.replayOffsetMs <= offset + 250) ?? timeline[0];
    if (step && step.stepId !== selectedStepId) onPlayback(step.eventId);
  }
  const label = (step: RunTimelineStep) => `Step ${step.position} ${step.outcome === 'STARTED' ? (awaitingFinalResult || terminal ? 'result pending' : 'started') : step.outcome === 'ERROR' ? 'needs attention' : step.outcome.toLowerCase()} at ${formatDuration(step.replayOffsetMs)}: ${step.title}`;
</script>
<section class="recording-replay" class:is-native={Boolean(nativeDevice)} aria-labelledby="recording-replay-title" data-qa-media-state={mediaStage}>
        <div class="replay-stage" class:is-pseudo-fullscreen={pseudoFullscreen} bind:this={replayStage}>
        <div class="media-frame-heading">
          <h2 id="recording-replay-title">{terminal ? 'Replay' : exploration && !exploration.active ? (runs.nativeFrames ? 'Last picture' : 'Browser') : 'Live View'}</h2>
          <span class="media-frame-heading__viewport" aria-label={mediaKind === 'browser' ? 'Browser viewport' : 'Device viewport'}>{dimensions ? `${dimensions.width} × ${dimensions.height} · ${platformLabel}` : terminal ? platformLabel : exploration && !exploration.active ? '' : 'Viewport pending'}{#if terminal && recordingDuration !== null && elapsedMs !== null && elapsedMs - recordingDuration > 5000} · Recording {formatDuration(recordingDuration)} of {formatDuration(elapsedMs)} run time{/if}</span>
        </div>
        <div class="recording-display" bind:this={display} role="region" aria-label={terminal ? 'Recording display' : 'Live View display'}>
        <div class="browser-media__viewport {terminal ? 'is-replay' : 'is-live'}" style:width="{sourceSize.width * mediaScale}px" style:height="{sourceSize.height * mediaScale}px">
          {#if nativeDevice && !terminal}
            {#if runs.accessMode === 'history-only'}<p class="native-media-status" role="status">{runHistoryOnlyMessage}</p>
            {:else if ['STOPPED', 'CRASHED', 'DISCONNECTED'].includes(nativeDevice.state)}<p class="native-media-status" role="status">Device Live View is unavailable.</p>
            {:else if runs.nativeFrames}<NativeRunFrame frames={runs.nativeFrames} {runId} attempt={nativeDevice.attempt} platform={nativeDevice.platform} viewport={nativeDevice.viewport} {liveViewReady} {terminal} {cancellationRequested} />
            {:else}<p class="native-media-status" role="status">Native Live View is unavailable in this environment.</p>{/if}
          {:else if !terminal && browserFrameFallback && runs.nativeFrames}
            <NativeRunFrame frames={runs.nativeFrames} {runId} attempt={attempt ?? 1} platform="browser" viewport={null} {liveViewReady} {terminal} {cancellationRequested} still={exploration ? !exploration.active : false} onViewport={vp => { liveViewport = vp; }} />
          {:else if liveUrl || mediaUrl}
          {#if liveUrl}<iframe style:width="{sourceSize.width}px" style:height="{sourceSize.height}px" style:transform="scale({mediaScale})" class="browser-media__live" title="Read-only full-Chrome Live View" src={liveUrl} referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin"></iframe>{/if}
          {#if mediaUrl}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video bind:this={video} class="browser-media__video" src={mediaUrl} playsinline disablepictureinpicture preload="metadata" aria-label={mediaKind === 'browser' ? 'Authoritative full-Chrome recording' : `Authoritative ${platformLabel} recording`} onloadedmetadata={event => { const el = event.currentTarget; videoSize = el.videoWidth > 0 && el.videoHeight > 0 ? { width: el.videoWidth, height: el.videoHeight } : null; recordingDuration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : effectiveDurationMs; if (!initialSeekApplied && selectedOffsetMs !== null) { initialSeekApplied = true; seek(el); } else { seek(el); } updateRate(el); }} ondurationchange={event => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) recordingDuration = d * 1000; }} onplay={() => { playing = true; playbackError = null; }} onpause={() => { playing = false; }} onended={() => { playing = false; }} onerror={() => { playing = false; mediaStage = 'media_error'; mediaErrorCode = 'CODEC_OR_STREAM_ERROR'; playbackError = 'This browser could not decode the recording stream.'; }} onseeking={event => { positionMs = event.currentTarget.currentTime * 1000; updateRate(event.currentTarget); }} onseeked={event => { onSeeked(event.currentTarget); }} ontimeupdate={event => { positionMs = event.currentTarget.currentTime * 1000; updateRate(event.currentTarget); if (!stopCatchUp) follow(positionMs); }}></video>
          {/if}
        {:else}<div class="recording-replay__empty">{#if mediaFailure}<RunDiagnosticNotice tone={recordingOmitted ? 'info' : 'error'} code={recordingOmitted ? 'OMITTED' : mediaErrorCode} title={recordingOmitted ? 'Recording omitted' : terminal ? 'Recording evidence unavailable' : 'Live View unavailable'} headingLevel={3} detail={mediaFailure} />{:else}<p role="status">{exploration ? exploration.detail : awaitingFinalResult ? 'Live View ended. Replay is unavailable until a final result and recording are recorded.' : mediaStage === 'finalizing_recording' ? 'Finalizing Run video recording…' : terminal ? 'Loading verified replay…' : liveViewReady ? 'Preparing Live View…' : 'Live View is not available yet. It appears only when this Run reports a supported viewer.'}</p>{/if}</div>{/if}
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
          <ReplayControls enabled={Boolean(mediaUrl) && !playbackError} canSeek={Boolean(mediaUrl) && !playbackError} {playing} pending={playPending} positionMs={mediaUrl ? positionMs : null} durationMs={effectiveDurationMs} {speed} {actualRate} hasSteps={timeline.length > 0} canFullscreen={Boolean(replayStage)} isFullscreen={isFullscreen || pseudoFullscreen} retryAvailable={Boolean(mediaFailure || playbackError)} error={playbackError} onToggle={() => { void togglePlayback(); }} onSeek={scrub} onSpeed={value => { speed = value; }} onStep={adjacent} onFullscreen={() => { void toggleFullscreen(); }} onRetry={() => { retry += 1; }}>
            {@render achievementTimeline()}
          </ReplayControls>
        {:else if exploration?.active !== false}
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
    --ink: #f4f1eb;
    --text: #e5e3de;
    --muted: #a9a9b0;
    /* The stage is dark in both themes, so its notices need the dark palette too. */
    --qa-error-fg: #c99b96;
    --qa-error-bg: #1b1c21;
    --qa-error-border: #34363e;
    --qa-warn-fg: #f2c166;
    --qa-warn-bg: #2c2112;
    --qa-warn-border: #705121;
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
  .recording-replay__empty p { margin: 8px 0 0; max-width: 48ch; font-size: 12px; line-height: 1.6; }
  .replay-stage:fullscreen { height: 100%; display: grid; background: var(--surface-raised); padding: 12px; overflow: auto; }
  .replay-stage:fullscreen .recording-display { height: auto; min-height: 0; }
  .replay-stage.is-pseudo-fullscreen {
    position: fixed;
    inset: 0;
    z-index: 9999;
    width: 100vw;
    height: 100dvh;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    background: #0b0b0e;
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    box-sizing: border-box;
  }
  .replay-stage.is-pseudo-fullscreen .recording-display { height: auto; min-height: 0; }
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
