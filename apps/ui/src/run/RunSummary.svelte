<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { evidencePath, type Run } from '../lib/api';
  import { accessStatus, runLabel, cleanupLabel, evidenceLabel, formatDuration, receiptLabel, replayLabel, safeMediaUrl } from '../lib/model';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { run, now, durationMs, selectedEvidence, onSelectEvidence, children }: {
    run: Run; now: number; durationMs: number | null;
    selectedEvidence: string | null; onSelectEvidence: (id: string) => void; children?: Snippet;
  } = $props();

  const headings: Record<string, string> = {
    queued: 'Test queued', running: 'Test in progress', passed: 'No issues found', failed: 'Product issue found',
    error: 'Run needs attention', cancelled: 'Test cancelled', unknown: 'Result not reported',
  };
  const tone = $derived(run.state === 'passed' ? 'passed' : run.state === 'failed' || run.state === 'error' ? 'attention' : run.state === 'cancelled' || run.state === 'unknown' ? 'neutral' : 'active');
  const count = (status: string) => run.steps.filter((step) => step.status === status).length;
  const shots = $derived(run.evidence.filter((item) => item.kind === 'screenshot' && /^image\/(png|jpeg|webp)$/.test(item.mediaType)));
  const stepFor = (stepId: string | undefined) => run.steps.find((step) => step.id === stepId) ?? null;
  const replay = $derived(accessStatus(run.replay, now));
  const replayUrl = $derived(replay.kind === 'open' ? safeMediaUrl(replay.url) : null);
  const recording = $derived(run.evidence.find((item) => item.kind === 'video') ?? null);
  const recordingUrl = $derived(replayUrl ?? (recording ? evidencePath(run, recording.id) : null));
  const recordingType = $derived(recording?.mediaType === 'video/mp4' ? 'MP4' : recording?.mediaType === 'video/webm' ? 'WebM' : null);
</script>

<section class="summary summary--{tone}" aria-labelledby="summary-heading">
  <div class="summary__heading">
    <span class="overline">Run summary</span>
    <h2 id="summary-heading" aria-live="polite">{headings[run.state] ?? `Unrecognized state (${run.state})`}</h2>
  </div>
  <dl class="stats">
    <div><dt>Passed</dt><dd>{count('passed')}</dd></div>
    <div class:has-issues={count('failed') > 0}><dt>Failed</dt><dd>{count('failed')}</dd></div>
    <div class:has-issues={count('error') > 0}><dt>Errors</dt><dd>{count('error')}</dd></div>
    <div><dt>Duration</dt><dd title="Wall time, including queue and setup">{durationMs === null ? 'Not reported' : formatDuration(durationMs)}</dd></div>
  </dl>
  <dl class="readiness" aria-label="Run readiness">
    <div><dt>Verdict</dt><dd><StatusBadge size="sm" label={runLabel(run.state)} /></dd></div>
    <div><dt>Evidence</dt><dd><StatusBadge size="sm" label={evidenceLabel(run.evidenceState)} /></dd></div>
    <div><dt>Replay</dt><dd><StatusBadge size="sm" label={replay.kind === 'expired' ? replayLabel('expired') : replayLabel(run.replayState)} /></dd></div>
    <div><dt>Receipt</dt><dd><StatusBadge size="sm" label={receiptLabel(run.receiptState)} /></dd></div>
    <div><dt>Cleanup</dt><dd><StatusBadge size="sm" label={cleanupLabel(run.cleanupState)} /></dd></div>
  </dl>

  <section class="block" aria-labelledby="shots-heading">
    <strong id="shots-heading">Screenshots</strong>
    {#if shots.length === 0}
      <p>{run.evidenceState === 'ready' || run.evidenceState === 'unavailable' ? 'No screenshots were captured for this Run.' : 'No screenshots yet.'}</p>
    {:else}
      <ol class="shots">
        {#each shots as shot, index (shot.id)}
          {@const step = stepFor(shot.stepId)}
          <li>
            <button type="button" class="shot" aria-pressed={selectedEvidence === shot.id} onclick={() => onSelectEvidence(shot.id)}>
              <img src={evidencePath(run, shot.id)} alt={step ? `Step ${step.sequence} capture: ${step.label}` : `Capture ${index + 1}`} loading="lazy" />
              <span>{step ? `Step ${step.sequence}` : `Capture ${index + 1}`}</span>
            </button>
          </li>
        {/each}
      </ol>
    {/if}
  </section>

  <section class="block" aria-label="Video recording evidence">
    <strong>Video recording</strong>
    {#if recordingUrl}
      <div class="attachment">
        <span><span class="mono">{recording?.file ?? 'Run recording'}</span>{#if recordingType}<small>{recordingType}</small>{/if}</span>
        <span class="attachment__actions">
          <a href={recordingUrl} target="_blank" rel="noreferrer" aria-label="View Run video recording">View</a>
          <a href={recordingUrl} download={recording?.file ?? `${run.runId}-recording`} aria-label="Download Run video recording">Download</a>
        </span>
      </div>
    {:else}
      <p>{run.replayState === 'pending' ? 'Available after the Run finishes and its recording is finalized.' : 'No recording is available for this Run.'}</p>
    {/if}
  </section>

  {#if run.admission.memoryRevisions.length}
    <section class="block" aria-labelledby="memory-heading">
      <strong id="memory-heading">Project Memory</strong>
      {#if run.suppliedMemory}
        {#each run.suppliedMemory as fact (`${fact.id}@${fact.revision}`)}
          <p class="fact"><span class="mono">{fact.kind === 'hermes_skill' ? 'Hermes skill · ' : ''}{fact.id} · revision {fact.revision}</span><span>{fact.text}</span></p>
        {/each}
        <p>Supplied to this Run’s worker</p>
      {:else}
        {#each run.admission.memoryRevisions as pin (`${pin.id}@${pin.revision}`)}<p class="mono">{pin.id} · revision {pin.revision}</p>{/each}
        <p>Pinned at admission. Worker supply has not been recorded.</p>
      {/if}
    </section>
  {/if}

  {#if children}{@render children()}{/if}
  <p class="preview"><span class="overline">Preview</span> <span class="mono">{run.admission.candidate.previewUrl}</span></p>
</section>

<style>
  .summary { --accent: var(--progress); display: grid; gap: 14px; padding: 16px; border-top: 1px solid var(--line-soft); background: var(--surface-raised); }
  .summary--passed { --accent: var(--success); }
  .summary--attention { --accent: var(--error); }
  .summary--neutral { --accent: var(--muted); }
  .summary__heading { display: grid; gap: 2px; padding-left: 10px; box-shadow: inset 3px 0 0 var(--accent); }
  .summary__heading h2 { font-size: 20px; }
  .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px; margin: 0; background: var(--line-soft); border: 1px solid var(--line-soft); }
  .stats div { display: grid; gap: 2px; padding: 8px 10px; background: var(--surface-raised); }
  .stats dt, .readiness dt { color: var(--muted); font: 600 10px / 1.4 var(--font-mono); letter-spacing: 0.06em; text-transform: uppercase; }
  .stats dd { margin: 0; color: var(--ink); font: 600 18px / 1.2 var(--font-mono); }
  .stats .has-issues dd { color: var(--error); }
  .readiness { display: flex; flex-wrap: wrap; gap: 8px 16px; margin: 0; }
  .readiness div { display: grid; gap: 2px; }
  .readiness dd { margin: 0; }
  .block { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--line-soft); }
  .block > strong { color: var(--ink); font: 700 11px var(--font-mono); letter-spacing: 0.04em; text-transform: uppercase; }
  .block p, .preview { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
  .shots { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 8px; margin: 0; padding: 0; list-style: none; }
  .shot { display: grid; gap: 4px; width: 100%; padding: 4px; border: 1px solid var(--line-soft); background: var(--surface); color: var(--muted); font: 500 11px / 1.3 var(--font-mono); text-align: left; cursor: pointer; }
  .shot img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: var(--surface-subtle); }
  .shot[aria-pressed='true'] { border-color: var(--primary); background: var(--progress-surface); color: var(--progress-ink); }
  .attachment { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border: 1px solid var(--line-soft); background: var(--surface); }
  .attachment small { margin-left: 8px; color: var(--muted); font: 11px var(--font-mono); }
  .attachment__actions { display: flex; gap: 12px; }
  .attachment__actions a { color: var(--muted); font: 600 11px var(--font-mono); letter-spacing: 0.04em; text-transform: uppercase; text-decoration: none; }
  .attachment__actions a:hover { color: var(--ink); }
  .fact { display: grid; gap: 2px; color: var(--text) !important; }
  @media (max-width: 900px) { .attachment__actions a { display: inline-flex; align-items: center; min-height: 44px; } }
  @media (max-width: 420px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
