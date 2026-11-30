<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import type { Run, TestVersion } from '../lib/api';
  import { formatDuration, formatOffset, isTerminal, pathWithin, stepLabel } from '../lib/model';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { run, test, origin, durationMs, selectedEvidence, onSelectEvidence, onSeek = null }: {
    run: Run; test: TestVersion | null; origin: string | null; durationMs: number | null;
    selectedEvidence: string | null; onSelectEvidence: (id: string) => void;
    /** Present only while a finalized replay can play. Runs recorded before offsets existed have none to seek. */
    onSeek?: ((ms: number) => void) | null;
  } = $props();

  // Recorded steps are the truth. Saved-Test steps that have no record yet are shown as
  // not run (or not executed once the Run is over), never as passed.
  const rows = $derived.by(() => {
    const recorded = [...run.steps].sort((a, b) => a.sequence - b.sequence);
    const ids = new Set(recorded.map((step) => step.id));
    const planned = (test?.steps ?? []).filter((step) => !ids.has(step.id));
    return { recorded, planned };
  });
  const definition = (id: string) => test?.steps.find((step) => step.id === id) ?? null;
  const evidenceById = $derived(new Map(run.evidence.map((item) => [item.id, item] as const)));
  const terminal = $derived(isTerminal(run.state));
  const total = $derived(rows.recorded.length + rows.planned.length);

  // A running, failed or errored step opens itself and stays open until a person closes it.
  const expanded = $state<Record<string, boolean>>({});
  const latched = new SvelteSet<string>();
  $effect(() => {
    for (const step of run.steps) if (step.status === 'running' || step.status === 'failed' || step.status === 'error') latched.add(step.id);
  });
  const open = (id: string) => expanded[id] ?? latched.has(id);
</script>

<section class="transcript" aria-labelledby="steps-heading">
  <div class="transcript__head">
    <h2 id="steps-heading">Steps</h2>
    <span>{total} {total === 1 ? 'step' : 'steps'}</span>
    <span>{run.steps.filter((step) => step.status !== 'pending').length} reported</span>
    {#if durationMs !== null}<span class="transcript__time">{formatDuration(durationMs)}</span>{/if}
  </div>
  {#if total === 0}
    <p class="transcript__empty muted">{terminal ? 'This Run ended without a recorded step. Its verdict is shown above.' : 'Waiting for the first step to be recorded.'}</p>
  {:else}
    <ol class="steps">
      {#each rows.recorded as step (step.id)}
        {@const saved = definition(step.id)}
        {@const isOpen = open(step.id)}
        {@const offset = onSeek && typeof step.replayOffsetMs === 'number' ? step.replayOffsetMs : null}
        <li class="step step--{step.status}" data-step-id={step.id}>
          <div class="step__line">
          <button class="step__row" type="button" aria-expanded={isOpen} aria-controls="step-detail-{step.id}" onclick={() => { expanded[step.id] = !isOpen; if (offset !== null) onSeek?.(offset); }}>
            <span class="step__number">{step.sequence}</span>{' '}
            <span class="step__title"><span class="kind" title="Opens the page and verifies its visible text">Verify</span>{' '}<span class="step__label">{step.label}</span></span>{' '}
            <StatusBadge size="sm" label={stepLabel(step.status)} prefix="Step status" />
          </button>
          {#if offset !== null}<button class="step__seek" type="button" aria-label="Play step {step.sequence} from {formatOffset(offset)} in the replay" onclick={() => onSeek?.(offset)}>▶ {formatOffset(offset)}</button>{/if}
          </div>
          {#if isOpen}
            <div class="step__detail" id="step-detail-{step.id}">
              {#if saved && origin}<p class="mono muted">{pathWithin(saved.url, origin)}</p>{/if}
              <div class="compare">
                <div class="compare__cell">
                  <span class="overline">Expected</span>
                  <p>{step.expected}</p>
                </div>
                <div class="compare__cell compare__cell--observed" class:compare__cell--mismatch={step.status === 'failed'}>
                  <span class="overline">Observed</span>
                  {#if step.observed}<p>{step.observed}</p>{:else}<p class="muted">{step.status === 'running' || step.status === 'pending' ? 'Not observed yet.' : 'Not reported.'}</p>{/if}
                </div>
              </div>
              <div class="step__evidence">
                <span class="overline">Evidence</span>
                {#if step.evidenceIds.length === 0}
                  <span class="muted small">None recorded for this step.</span>
                {:else}
                  <ul>
                    {#each step.evidenceIds as id (id)}
                      {@const item = evidenceById.get(id)}
                      <li>
                        <button class="button chip" type="button" aria-pressed={selectedEvidence === id} onclick={() => onSelectEvidence(id)}>
                          {item ? `${item.kind} · ${item.file}` : `${id} (not listed)`}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </div>
            </div>
          {/if}
        </li>
      {/each}
      {#each rows.planned as step, index (step.id)}
        {@const isOpen = expanded[step.id] ?? false}
        <li class="step step--planned" data-step-id={step.id}>
          <button class="step__row" type="button" aria-expanded={isOpen} aria-controls="step-detail-{step.id}" onclick={() => { expanded[step.id] = !isOpen; }}>
            <span class="step__number">{rows.recorded.length + index + 1}</span>{' '}
            <span class="step__title is-pending"><span class="kind">Verify</span>{' '}<span class="step__label">{step.label}</span></span>{' '}
            <StatusBadge size="sm" label={terminal ? { text: 'Not executed', tone: 'neutral' } : { text: 'Not run yet', tone: 'neutral' }} prefix="Step status" />
          </button>
          {#if isOpen}
            <div class="step__detail" id="step-detail-{step.id}">
              {#if origin}<p class="mono muted">{pathWithin(step.url, origin)}</p>{/if}
              <div class="compare">
                <div class="compare__cell"><span class="overline">Expected</span><p>{step.expectedText}</p></div>
                <div class="compare__cell compare__cell--observed"><span class="overline">Observed</span><p class="muted">{terminal ? 'Not executed.' : 'Not observed yet.'}</p></div>
              </div>
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .small { font-size: 13px; }
  .transcript { background: var(--surface-raised); }
  .transcript__head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; padding: 12px 16px; border-bottom: 1px solid var(--line-soft); color: var(--muted); font: 500 11px / 1.4 var(--font-mono); letter-spacing: 0.06em; text-transform: uppercase; }
  .transcript__head h2 { color: var(--ink); font: 700 11px / 1.4 var(--font-mono); letter-spacing: 0.06em; }
  .transcript__time { margin-left: auto; color: var(--ink); }
  .transcript__empty { padding: 16px; }
  .steps { margin: 0; padding: 0; list-style: none; }
  .step { border-bottom: 1px solid var(--line-soft); }
  .step--running { box-shadow: inset 3px 0 0 var(--progress); }
  .step--failed, .step--error { box-shadow: inset 3px 0 0 var(--error); }
  .step__row { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; align-items: start; gap: 10px; width: 100%; min-height: 44px; padding: 10px 16px; border: 0; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
  .step__row:hover { background: var(--surface-subtle); }
  .step__line { display: flex; align-items: stretch; }
  .step__line .step__row { flex: 1 1 auto; min-width: 0; }
  .step__seek { flex: 0 0 auto; min-height: 44px; padding: 0 12px; border: 0; border-left: 1px solid var(--line-soft); box-shadow: none; background: transparent; color: var(--muted); font: 600 11px / 1 var(--font-mono); cursor: pointer; }
  .step__seek:hover { background: var(--surface-subtle); color: var(--ink); }
  .step__number { padding-top: 2px; color: var(--muted); font: 500 12px / 1.4 var(--font-mono); }
  .step__title { min-width: 0; color: var(--ink); font: 500 14px / 1.5 var(--font-body); overflow-wrap: anywhere; }
  .step__title.is-pending { color: var(--muted); }
  .kind { display: inline-block; margin-right: 8px; padding: 2px 5px; background: var(--progress-surface); color: var(--progress-ink); font: 600 10px / 1.35 var(--font-mono); letter-spacing: 0.04em; text-transform: uppercase; vertical-align: 1px; }
  .step__detail { display: grid; gap: 10px; padding: 0 16px 14px 50px; }
  .compare { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line-soft); border: 1px solid var(--line-soft); }
  .compare__cell { display: grid; align-content: start; gap: 4px; padding: 10px 12px; background: var(--surface-subtle); overflow-wrap: anywhere; font-size: 14px; }
  .compare__cell--observed { background: var(--surface-raised); }
  .compare__cell--mismatch { background: var(--error-surface); }
  .compare__cell--mismatch .overline { color: var(--error); }
  .step__evidence { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .step__evidence ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
  .chip { min-height: 28px; padding: 4px 8px; font: 500 12px / 1.3 var(--font-mono); }
  .chip[aria-pressed='true'] { background: var(--progress-surface); color: var(--progress-ink); }
  @media (max-width: 560px) {
    .step__detail { padding-left: 16px; }
    .compare { grid-template-columns: minmax(0, 1fr); }
    .step__row { grid-template-columns: 24px minmax(0, 1fr); }
    .step__row :global(.badge) { grid-column: 2; justify-self: start; }
  }
</style>
