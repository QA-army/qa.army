<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { api, evidencePath, type Evidence, type Run } from '../lib/api';
  import { evidenceLabel, formatBytes, shortDigest } from '../lib/model';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { run, selected, onSelect }: { run: Run; selected: string | null; onSelect: (id: string) => void } = $props();

  const active = $derived(run.evidence.find((item) => item.id === selected) ?? run.evidence.find((item) => item.kind === 'screenshot') ?? run.evidence[0] ?? null);
  const stepName = (item: Evidence) => run.steps.find((step) => step.id === item.stepId)?.label ?? null;
  const isImage = (item: Evidence) => item.mediaType === 'image/png' || item.mediaType === 'image/jpeg' || item.mediaType === 'image/webp';
  const isVideo = (item: Evidence) => item.mediaType === 'video/webm' || item.mediaType === 'video/mp4';
  const isText = (item: Evidence) => item.mediaType.startsWith('text/') || item.mediaType === 'application/json';

  let text = $state<{ id: string; value: string | null; error: string | null } | null>(null);
  let mediaError = $state<string | null>(null);
  $effect(() => {
    const item = active;
    mediaError = null;
    if (!item || !isText(item)) { text = null; return; }
    const controller = new AbortController();
    text = { id: item.id, value: null, error: null };
    api.getEvidenceBytes(run, item.id, controller.signal)
      .then((bytes) => { text = { id: item.id, value: new TextDecoder().decode(bytes), error: null }; })
      .catch((error: unknown) => { if (!controller.signal.aborted) text = { id: item.id, value: null, error: error instanceof Error ? error.message : 'Evidence could not be read.' }; });
    return () => controller.abort();
  });

  const notes: Record<string, string | null> = {
    pending: 'Evidence is still being captured.',
    finalizing: 'Evidence is being finalized. Items may still be added.',
    ready: null,
    unavailable: 'This Run has no retrievable evidence. The verdict does not depend on this panel.',
    unknown: 'Evidence state was not reported.',
  };
  const stateNote = $derived(Object.hasOwn(notes, run.evidenceState) ? notes[run.evidenceState] : `Unrecognized evidence state: ${run.evidenceState}.`);
</script>

<section class="panel" aria-labelledby="evidence-heading">
  <div class="panel__head">
    <h2 id="evidence-heading">Evidence</h2>
    <StatusBadge size="sm" label={evidenceLabel(run.evidenceState)} prefix="Evidence state" />
  </div>
  <div class="panel__body evidence">
    {#if stateNote}<p class="muted small">{stateNote}</p>{/if}
    {#if active}
      <figure class="viewer" aria-live="polite">
        {#if isImage(active)}
          <img src={evidencePath(run, active.id)} alt={`Screenshot${stepName(active) ? ` for step “${stepName(active)}”` : ''} (${active.file})`} onerror={() => { mediaError = 'The screenshot could not be loaded.'; }} />
        {:else if isVideo(active)}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video controls preload="metadata" src={evidencePath(run, active.id)} onerror={() => { mediaError = 'The recording could not be loaded.'; }}></video>
        {:else if isText(active)}
          {#if text?.id === active.id && text.value !== null}<pre class="viewer__text">{text.value}</pre>
          {:else if text?.id === active.id && text.error}<p class="error" role="alert">{text.error}</p>
          {:else}<p class="muted" role="status">Loading {active.file}…</p>{/if}
        {:else}
          <p class="muted">{active.mediaType} cannot be previewed here. Download it to inspect.</p>
        {/if}
        {#if mediaError}<p class="error" role="alert">{mediaError}</p>{/if}
        <figcaption>
          <span><strong>{active.kind}</strong> · <span class="mono">{active.file}</span>{#if stepName(active)} · step “{stepName(active)}”{/if}</span>
          <a class="button" href={evidencePath(run, active.id)} download={active.file}>Download</a>
        </figcaption>
      </figure>
    {/if}
    {#if run.evidence.length > 0}
      <ul class="items" aria-label="Evidence items">
        {#each run.evidence as item (item.id)}
          <li>
            <button type="button" class="item" aria-pressed={active?.id === item.id} onclick={() => onSelect(item.id)}>
              <span class="item__kind overline">{item.kind}</span>
              <span class="item__file mono">{item.file}</span>
              <span class="item__meta muted">{item.mediaType} · {formatBytes(item.bytes)} · sha256 <span class="mono">{shortDigest(item.sha256)}</span></span>
            </button>
          </li>
        {/each}
      </ul>
    {:else if run.evidenceState === 'ready'}
      <p class="muted small">The Run reports evidence as ready but lists no items.</p>
    {/if}
  </div>
</section>

<style>
  .small { font-size: 13px; }
  .evidence { display: grid; gap: 12px; }
  .viewer { display: grid; gap: 8px; margin: 0; }
  .viewer img, .viewer video { display: block; max-width: 100%; max-height: 60vh; margin: 0 auto; object-fit: contain; background: var(--surface-subtle); border: 1px solid var(--line-soft); }
  .viewer__text { max-height: 40vh; overflow: auto; padding: 12px; background: var(--surface-subtle); border: 1px solid var(--line-soft); color: var(--ink); }
  figcaption { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
  .error { color: var(--error); font-size: 14px; }
  .items { display: grid; gap: 1px; margin: 0; padding: 0; list-style: none; background: var(--line-soft); border: 1px solid var(--line-soft); }
  .item { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 2px 12px; width: 100%; padding: 8px 12px; border: 0; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .item:hover { background: var(--surface-subtle); }
  .item[aria-pressed='true'] { background: var(--progress-surface); }
  .item__kind { grid-row: span 2; align-self: center; }
  .item__file { color: var(--ink); }
  .item__meta { font-size: 12px; overflow-wrap: anywhere; }
  @media (pointer: coarse) { .item { min-height: 44px; } }
</style>
