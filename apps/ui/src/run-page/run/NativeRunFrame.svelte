<script lang="ts">
  import { runHistoryOnlyMessage, type NativeFrame, type NativeFrameClient, type NativeFrameViewport } from './model';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';

  let { frames, runId, attempt, platform, viewport, liveViewReady, terminal, cancellationRequested, onViewport = undefined }: {
    frames: NativeFrameClient; runId: string; attempt: number | null; platform: 'android' | 'ios' | 'desktop' | 'browser';
    viewport: NativeFrameViewport | null; liveViewReady: boolean; terminal: boolean; cancellationRequested: boolean;
    onViewport?: (viewport: { width: number; height: number }) => void;
  } = $props();
  let source = $state<string | null>(null);
  let message = $state('Waiting for Live View.');
  let failed = $state(false);
  let reconnectTick = $state(0);
  let stopForImageFailure: (() => void) | undefined;
  let label = $derived(platform === 'ios' ? 'iOS' : platform === 'desktop' ? 'Desktop' : platform === 'browser' ? 'Chrome' : 'Android');
  // Only authority changes restart observation; feed object refreshes (or browser frame viewport updates) do not.
  let identity = $derived(JSON.stringify({ runId, attempt, platform, viewport: platform === 'browser' ? null : viewport, liveViewReady, terminal, cancellationRequested, reconnectTick }));
  let frameClient = $derived(frames);
  $effect(() => {
    const state = JSON.parse(identity) as {
      runId: string; attempt: number | null; platform: 'android' | 'ios' | 'desktop' | 'browser';
      viewport: NativeFrameViewport | null; liveViewReady: boolean; terminal: boolean; cancellationRequested: boolean;
    };
    const isBrowser = state.platform === 'browser';
    const client = frameClient;
    let active = true, timer: ReturnType<typeof setTimeout> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined, objectUrl: string | null = null;
    let previous: NativeFrame | undefined, lastProgress = Date.now(), polls = 0;
    const started = Date.now();
    const staleLimitMs = isBrowser ? 60_000 : 15_000;
    source = null; failed = false;
    message = state.terminal ? 'Live View ended. Check the Run evidence for replay availability.'
      : state.cancellationRequested ? 'Live View stopped while cancellation is requested.'
      : isBrowser ? 'Waiting for live browser frames.' : 'Waiting for the native device Live View.';
    function clearPixels() {
      source = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    function stop(reason: string) {
      if (!active) return;
      active = false; controller?.abort(); if (timer) clearTimeout(timer); if (timeout) clearTimeout(timeout);
      clearPixels(); failed = true; message = reason;
    }
    stopForImageFailure = () => stop(isBrowser ? 'Browser Live View could not display the frame. Refresh the Run to check its status.' : 'Native Live View could not display the frame. Refresh the Run to check its status.');
    async function poll() {
      if (!active) return;
      if (++polls > 900 || Date.now() - started >= 900_000) { stop('Live View observation ended. Refresh the Run to check its status.'); return; }
      const request = new AbortController(); controller = request;
      timeout = setTimeout(() => stop(isBrowser ? 'Browser Live View timed out. Refresh the Run to check its status.' : 'Native Live View timed out. Refresh the Run to check its status.'), 8000);
      try {
        const frame = await client.getFrame(state.runId, state.attempt!, request.signal);
        if (!active) return;
        const expected = isBrowser ? (previous?.viewport ?? frame.viewport) : state.viewport!;
        if (frame.attempt !== state.attempt || frame.viewport.width !== expected.width || frame.viewport.height !== expected.height
          || frame.viewport.device_pixel_ratio !== expected.device_pixel_ratio
          || previous && (frame.sequence < previous.sequence || frame.offsetMs < previous.offsetMs
            || frame.sequence === previous.sequence && (frame.sha256 !== previous.sha256 || frame.offsetMs !== previous.offsetMs))) {
          stop(isBrowser ? 'Browser Live View received a frame outside the current attempt. Refresh the Run to check its status.' : 'Native Live View received a frame outside the current attempt. Refresh the Run to check its status.'); return;
        }
        if (!previous || frame.sequence > previous.sequence) {
          lastProgress = Date.now();
          if (isBrowser && (!previous || previous.viewport.width !== frame.viewport.width || previous.viewport.height !== frame.viewport.height)) {
            onViewport?.({ width: frame.viewport.width, height: frame.viewport.height });
          }
          const nextUrl = URL.createObjectURL(new Blob([frame.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          const oldUrl = objectUrl; objectUrl = nextUrl; source = nextUrl;
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          previous = frame; message = ''; failed = false;
        } else if (Date.now() - lastProgress >= staleLimitMs) {
          stop(isBrowser ? 'Browser Live View stopped receiving fresh frames. Refresh the Run to check its status.' : 'Native Live View stopped receiving fresh frames. Refresh the Run to check its status.'); return;
        }
        timer = setTimeout(() => { void poll(); }, 1000);
      } catch (error) {
        if (!active) return;
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
        if (isBrowser && !previous && code === 'not_found' && Date.now() - started < 30_000) {
          message = 'Waiting for live browser frames…';
          timer = setTimeout(() => { void poll(); }, 1000);
          return;
        }
        stop(isBrowser ? 'Browser Live View is unavailable. Check the Run status and Workspace access.' : 'Native Live View is unavailable. Check the Run status and Workspace access.');
      } finally { clearTimeout(timeout); }
    }
    if (client.accessMode === 'history-only') { message = runHistoryOnlyMessage; }
    else if (!state.terminal && !state.cancellationRequested && state.liveViewReady
      && state.attempt !== null && Number.isSafeInteger(state.attempt) && state.attempt > 0 && (isBrowser || state.viewport)) { void poll(); }
    return () => { active = false; controller?.abort(); if (timer) clearTimeout(timer); if (timeout) clearTimeout(timeout); clearPixels(); stopForImageFailure = undefined; };
  });
</script>

<div class="native-frame" aria-label={`${label} read-only Live View`}>
  {#if source}
    <img src={source} alt={platform === 'browser' ? 'Chrome browser screen, read-only Live View' : `${label} device screen, read-only Live View`} onerror={() => stopForImageFailure?.()} draggable="false" />
  {:else if failed}
    <div class="native-frame__notice">
      <RunDiagnosticNotice
        tone="warning"
        code="LIVE_PREVIEW_STALLED"
        title={platform === 'browser' ? 'Live View paused' : 'Device Live View paused'}
        headingLevel={null}
        detail={message}
      />
    </div>
  {:else}
    <p role="status">{message}</p>
  {/if}
</div>

<style>
  .native-frame { width: 100%; height: 100%; min-width: 0; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 0; box-sizing: border-box; border-radius: 0; background: #fffefa; color: #24201b; overflow: hidden; }
  img { display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; border-radius: 0; }
  p { max-width: 32rem; margin: 0; padding: 16px; text-align: center; color: inherit; }
  .native-frame__notice { max-width: 32rem; padding: 16px; }
</style>
