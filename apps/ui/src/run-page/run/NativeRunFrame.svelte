<script lang="ts">
  import { runHistoryOnlyMessage, type NativeFrame, type NativeFrameClient, type NativeFrameViewport } from './model';
  import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';

  let { frames, runId, attempt, platform, viewport, liveViewReady, terminal, cancellationRequested, still = false, onViewport = undefined }: {
    frames: NativeFrameClient; runId: string; attempt: number | null; platform: 'android' | 'ios' | 'desktop' | 'browser';
    viewport: NativeFrameViewport | null; liveViewReady: boolean; terminal: boolean; cancellationRequested: boolean;
    /** Nothing new is coming: show the last picture and stop asking for more. */
    still?: boolean;
    onViewport?: (viewport: { width: number; height: number }) => void;
  } = $props();
  const POLL_MS = 1000;
  const REQUEST_TIMEOUT_MS = 8000;
  const RETRY_MS = [1000, 2000, 4000, 5000] as const;
  /** How long the last picture may stay once the server says there is none: long enough for a browser restart, no longer. */
  const GONE_AFTER_MS = 10_000;
  const DENIED_CODES = ['unauthenticated', 'unauthorized', 'forbidden'];
  let source = $state<string | null>(null);
  let message = $state('Waiting for Live View.');
  // 'denied' is final. 'delayed' keeps the last picture on screen while the viewer keeps trying.
  let status = $state<'waiting' | 'live' | 'delayed' | 'denied'>('waiting');
  let dropBrokenImage: (() => void) | undefined;
  let label = $derived(platform === 'ios' ? 'iOS' : platform === 'desktop' ? 'Desktop' : platform === 'browser' ? 'Chrome' : 'Android');
  // Only authority changes restart observation; feed object refreshes (or browser frame viewport updates) do not.
  let identity = $derived(JSON.stringify({ runId, attempt, platform, viewport: platform === 'browser' ? null : viewport, liveViewReady, terminal, cancellationRequested }));
  let frameClient = $derived(frames);
  $effect(() => {
    const state = JSON.parse(identity) as {
      runId: string; attempt: number | null; platform: 'android' | 'ios' | 'desktop' | 'browser';
      viewport: NativeFrameViewport | null; liveViewReady: boolean; terminal: boolean; cancellationRequested: boolean;
    };
    const isBrowser = state.platform === 'browser';
    const client = frameClient;
    const startedAt = Date.now();
    let active = true, timer: ReturnType<typeof setTimeout> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined, objectUrl: string | null = null;
    let previous: NativeFrame | undefined, failures = 0, goneSince: number | undefined;
    source = null; status = 'waiting';
    message = state.terminal ? 'Live View ended. Check the Run evidence for replay availability.'
      : state.cancellationRequested ? 'Live View stopped while cancellation is requested.'
      : isBrowser ? 'Waiting for live browser frames.' : 'Waiting for the native device Live View.';
    function clearPixels() {
      source = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    function halt() {
      active = false; controller?.abort(); if (timer) clearTimeout(timer); if (timeout) clearTimeout(timeout);
      clearPixels();
    }
    function schedule(delay: number) {
      if (active) timer = setTimeout(() => { void poll(); }, delay);
    }
    /** One bad read never ends Live View: the last picture stays and the next read is scheduled. */
    function retry(waitingForFirstFrame: boolean) {
      const delay = waitingForFirstFrame ? POLL_MS : RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!;
      failures += 1;
      if (previous) {
        // A single missed read is normal; say so only when the picture is really behind.
        if (failures >= 2) { status = 'delayed'; message = 'Reconnecting to Live View'; }
      } else if (waitingForFirstFrame && Date.now() - startedAt < 30_000) {
        status = 'waiting'; message = isBrowser ? 'Waiting for live browser frames…' : 'Waiting for the native device Live View.';
      } else {
        status = 'delayed'; message = isBrowser ? 'No picture from the browser yet. Still trying.' : 'No picture from the device yet. Still trying.';
      }
      schedule(delay);
    }
    dropBrokenImage = () => { if (!active) return; clearPixels(); previous = undefined; status = 'delayed'; message = 'That picture could not be shown. Waiting for the next one.'; };
    function accepts(frame: NativeFrame): boolean {
      if (frame.attempt !== state.attempt) return false;
      if (isBrowser) return true;
      const expected = state.viewport!;
      return frame.viewport.width === expected.width && frame.viewport.height === expected.height
        && frame.viewport.device_pixel_ratio === expected.device_pixel_ratio
        && (!previous || frame.sequence >= previous.sequence);
    }
    async function poll() {
      if (!active) return;
      const request = new AbortController(); controller = request;
      let timedOut: (() => void) | undefined;
      const deadline = new Promise<never>((_, reject) => { timedOut = () => reject(new Error('Live View request timed out')); });
      timeout = setTimeout(() => { request.abort(); timedOut?.(); }, REQUEST_TIMEOUT_MS);
      try {
        const frame = await Promise.race([client.getFrame(state.runId, state.attempt!, request.signal), deadline]);
        if (!active) return;
        if (!accepts(frame)) { retry(false); return; }
        failures = 0; goneSince = undefined;
        // A browser restarted by the runner counts from 1 again, so any different frame is newer.
        if (!previous || frame.sequence !== previous.sequence || frame.sha256 !== previous.sha256) {
          if (isBrowser && (!previous || previous.viewport.width !== frame.viewport.width || previous.viewport.height !== frame.viewport.height)) {
            onViewport?.({ width: frame.viewport.width, height: frame.viewport.height });
          }
          const nextUrl = URL.createObjectURL(new Blob([frame.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          const oldUrl = objectUrl; objectUrl = nextUrl; source = nextUrl;
          if (oldUrl) URL.revokeObjectURL(oldUrl);
          previous = frame;
        }
        status = 'live'; message = '';
        if (!still) schedule(POLL_MS);
      } catch (error) {
        if (!active) return;
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
        if (DENIED_CODES.includes(code)) {
          halt(); status = 'denied'; message = 'You no longer have access to this Live View. Check your sign-in and Workspace access.';
          return;
        }
        // The browser has closed, so no newer picture is coming: a few tries are enough.
        if (still && !previous && (code === 'not_found' || failures >= 3)) { status = 'waiting'; message = 'The browser has closed and no picture was kept.'; return; }
        if (code !== 'not_found') goneSince = undefined;
        else if (previous) {
          // The server also answers this way when someone has lost access, so the picture must not outlive the answer.
          goneSince ??= Date.now();
          if (Date.now() - goneSince >= GONE_AFTER_MS) { clearPixels(); previous = undefined; }
        }
        retry(!previous && code === 'not_found');
      } finally { clearTimeout(timeout); }
    }
    if (client.accessMode === 'history-only') { message = runHistoryOnlyMessage; }
    else if (!state.terminal && !state.cancellationRequested && state.liveViewReady
      && state.attempt !== null && Number.isSafeInteger(state.attempt) && state.attempt > 0 && (isBrowser || state.viewport)) { void poll(); }
    return () => { halt(); dropBrokenImage = undefined; };
  });
</script>

<div class="native-frame" aria-label={`${label} read-only Live View`}>
  {#if source}
    <img src={source} alt={platform === 'browser' ? 'Chrome browser screen, read-only Live View' : `${label} device screen, read-only Live View`} onerror={() => dropBrokenImage?.()} draggable="false" />
    {#if status === 'delayed'}<p class="native-frame__delay" role="status">{message}</p>{/if}
  {:else if status === 'denied'}
    <div class="native-frame__notice">
      <RunDiagnosticNotice tone="warning" code="LIVE_VIEW_UNAVAILABLE" title="Live View unavailable" headingLevel={null} detail={message} />
    </div>
  {:else}
    <p role="status">{message}</p>
  {/if}
</div>

<style>
  .native-frame { position: relative; width: 100%; height: 100%; min-width: 0; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 0; box-sizing: border-box; border-radius: 0; background: #fffefa; color: #24201b; overflow: hidden; }
  img { display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; border-radius: 0; }
  p { max-width: 32rem; margin: 0; padding: 16px; text-align: center; color: inherit; }
  .native-frame__delay { position: absolute; inset: auto 0 0; max-width: none; padding: 4px 8px; background: #16171b; color: #e5e3de; font: 12px/1.5 var(--font-mono, monospace); }
  .native-frame__notice { max-width: 32rem; padding: 16px; }
</style>
