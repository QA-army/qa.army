<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Run } from '../lib/api';
  import { accessStatus, formatTime, isTerminal, relativeTo, replayLabel, safeMediaUrl, type Label } from '../lib/model';
  import StatusBadge from '../components/StatusBadge.svelte';

  // Live and replay are capabilities with their own availability and expiry.
  // Neither says anything about whether the Run passed.
  let { run, now, seek = null }: { run: Run; now: number; seek?: { ms: number; version: number } | null } = $props();
  let video = $state<HTMLVideoElement | null>(null);
  // A step's recorded offset moves the replay there. The verdict is unaffected.
  $effect(() => {
    const target = seek, element = video;
    if (!target || !element) return;
    const apply = () => { element.currentTime = target.ms / 1000; };
    if (element.readyState >= 1) apply();
    else element.addEventListener('loadedmetadata', apply, { once: true });
    element.scrollIntoView({ block: 'nearest' });
    return () => element.removeEventListener('loadedmetadata', apply);
  });

  const capabilities = $derived(new Set(run.admission.engine.adapter.capabilities));
  const live = $derived(accessStatus(run.live, now));
  const replay = $derived(accessStatus(run.replay, now));
  const terminal = $derived(isTerminal(run.state));
  const liveUrl = $derived(live.kind === 'open' ? safeMediaUrl(live.url) : null);
  const replayUrl = $derived(replay.kind === 'open' ? safeMediaUrl(replay.url) : null);
  const replayType = $derived(run.evidence.find((item) => replayUrl?.endsWith(`/evidence/${encodeURIComponent(item.id)}`) || replayUrl?.endsWith(`/evidence/${item.id}`))?.mediaType ?? null);

  const liveLabel = $derived.by((): Label => {
    if (live.kind === 'open') return { text: 'Available', tone: 'success' };
    if (live.kind === 'expired') return { text: 'Expired', tone: 'warning' };
    if (!capabilities.has('live')) return { text: 'Not offered', tone: 'neutral' };
    return terminal ? { text: 'Ended', tone: 'neutral' } : { text: 'Not available yet', tone: 'neutral' };
  });
  // An expired capability overrides a stale "ready" state on the snapshot.
  const replayShown = $derived(replay.kind === 'expired' ? replayLabel('expired') : replayLabel(run.replayState));
  let replayError = $state<string | null>(null);
</script>

<section class="panel" aria-labelledby="media-heading">
  <div class="panel__head"><h2 id="media-heading">Live view and replay</h2></div>
  <div class="panel__body media">
    <section class="media__part" aria-labelledby="live-heading">
      <div class="media__head"><h3 id="live-heading">Live view</h3><StatusBadge size="sm" label={liveLabel} prefix="Live view" /></div>
      {#if live.kind === 'open' && liveUrl}
        <div class="frame"><iframe title="Live view of the running Run" src={liveUrl} sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer"></iframe></div>
        <p class="small muted">
          {live.expiresAt ? `Access expires ${relativeTo(live.expiresAt, now)} (${formatTime(live.expiresAt)}).` : 'No expiry reported.'}
          <a href={liveUrl} target="_blank" rel="noopener noreferrer">Open in a new tab</a>
        </p>
      {:else if live.kind === 'open'}
        <p class="small error">The live view address is not an http(s) or scoped evidence URL, so it is not opened.</p>
      {:else if live.kind === 'expired'}
        <p class="small">Live access expired {relativeTo(live.expiresAt, now)} ({formatTime(live.expiresAt)}). Reload the Run to request current access; the verdict is unaffected.</p>
      {:else if !capabilities.has('live')}
        <p class="small muted">The <span class="mono">{run.admission.engine.adapter.name}</span> adapter does not offer a live view for this Run.</p>
      {:else}
        <p class="small muted">{terminal ? 'The Run has ended, so there is no live session.' : 'No live session has been offered yet.'}</p>
      {/if}
    </section>

    <section class="media__part" aria-labelledby="replay-heading">
      <div class="media__head"><h3 id="replay-heading">Replay</h3><StatusBadge size="sm" label={replayShown} prefix="Replay" /></div>
      {#if replay.kind === 'open' && replayUrl && (run.replayState === 'ready' || run.replayState === 'unknown')}
        <div class="frame">
          <!-- svelte-ignore a11y_media_has_caption -->
          <video bind:this={video} controls preload="metadata" onerror={() => { replayError = 'The replay could not be loaded. It may have expired or been removed.'; }}>
            <source src={replayUrl} type={replayType ?? undefined} />
          </video>
        </div>
        {#if replayError}<p class="small error" role="alert">{replayError}</p>{/if}
        <p class="small muted">{replay.expiresAt ? `Replay access expires ${relativeTo(replay.expiresAt, now)}.` : 'No expiry reported.'} <a href={replayUrl} download>Download</a></p>
      {:else if replay.kind === 'expired'}
        <p class="small">Replay access expired {relativeTo(replay.expiresAt, now)} ({formatTime(replay.expiresAt)}). Recorded evidence below is unaffected.</p>
      {:else if run.replayState === 'pending'}
        <p class="small muted">{terminal ? 'The verdict is final; the replay is still finalizing.' : 'A replay is prepared after the Run finishes.'}</p>
      {:else if run.replayState === 'ready'}
        <p class="small muted">The Run reports a replay as ready but supplied no playable address.</p>
      {:else if !capabilities.has('replay') && run.replayState === 'unavailable'}
        <p class="small muted">The <span class="mono">{run.admission.engine.adapter.name}</span> adapter does not record a replay. Use the step evidence instead.</p>
      {:else}
        <p class="small muted">No replay is available for this Run.</p>
      {/if}
    </section>
  </div>
</section>

<style>
  .small { font-size: 13px; }
  .error { color: var(--error); }
  .media { display: grid; gap: 16px; }
  .media__part { display: grid; gap: 8px; }
  .media__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .frame { display: grid; place-items: center; padding: 16px; background: var(--surface-subtle); border: 1px solid var(--line-soft); }
  iframe { width: 100%; aspect-ratio: 16 / 10; border: 0; background: var(--surface-raised); }
  video { display: block; max-width: 100%; max-height: 60vh; }
</style>
