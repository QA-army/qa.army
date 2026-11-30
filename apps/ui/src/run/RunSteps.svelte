<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Run, TestVersion } from '../lib/api';
  import { isTerminal, pathWithin, stepLabel } from '../lib/model';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { run, test, origin, selectedEvidence, onSelectEvidence, onSeek }: {
    run: Run; test: TestVersion | null; origin: string | null;
    onSeek?: (ms: number) => void;
    selectedEvidence: string | null; onSelectEvidence: (id: string) => void;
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
</script>

<section class="panel" aria-labelledby="steps-heading">
  <div class="panel__head">
    <h2 id="steps-heading">Steps</h2>
    <span class="overline">{run.steps.filter((step) => step.status !== 'pending').length} of {Math.max(run.steps.length, test?.steps.length ?? 0)} reported</span>
  </div>
  {#if rows.recorded.length === 0 && rows.planned.length === 0}
    <p class="panel__body muted">{terminal ? 'This Run ended without a recorded step. Its verdict is shown above.' : 'Waiting for the first step to be recorded.'}</p>
  {:else}
    <ol class="steps">
      {#each rows.recorded as step (step.id)}
        {@const saved = definition(step.id)}
        <li class="step step--{step.status}">
          <div class="step__head">
            <span class="step__number mono">{step.sequence}</span>
            <h3>{step.label}</h3>
            <StatusBadge size="sm" label={stepLabel(step.status)} prefix="Step status" />
          </div>
          {#if saved && origin}<p class="mono muted step__url">{pathWithin(saved.url, origin)}</p>{/if}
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
            {#if onSeek && step.replayStartMs !== undefined}
              <button class="button chip" onclick={() => onSeek?.(step.replayStartMs!)}>Show step in replay</button>
            {/if}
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
        </li>
      {/each}
      {#each rows.planned as step, index (step.id)}
        <li class="step step--planned">
          <div class="step__head">
            <span class="step__number mono">{rows.recorded.length + index + 1}</span>
            <h3>{step.label}</h3>
            <StatusBadge size="sm" label={terminal ? { text: 'Not executed', tone: 'neutral' } : { text: 'Not run yet', tone: 'neutral' }} prefix="Step status" />
          </div>
          {#if origin}<p class="mono muted step__url">{pathWithin(step.url, origin)}</p>{/if}
          <div class="compare">
            <div class="compare__cell"><span class="overline">Expected</span><p>{step.expectedText}</p></div>
            <div class="compare__cell compare__cell--observed"><span class="overline">Observed</span><p class="muted">{terminal ? 'Not executed.' : 'Not observed yet.'}</p></div>
          </div>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .small { font-size: 13px; }
  .steps { margin: 0; padding: 0; list-style: none; }
  .step { display: grid; gap: 10px; padding: 14px 16px; border-bottom: 1px solid var(--line-soft); }
  .step:last-child { border-bottom: 0; }
  .step--running { box-shadow: inset 3px 0 0 var(--progress); }
  .step--failed, .step--error { box-shadow: inset 3px 0 0 var(--error); }
  .step__head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 10px; }
  .step__number { min-width: 20px; padding-top: 2px; color: var(--muted); }
  .step__head h3 { font: 500 15px / 1.4 var(--font-body); letter-spacing: 0; color: var(--ink); }
  .step__url { margin-left: 30px; }
  .compare { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; margin-left: 30px; background: var(--line-soft); border: 1px solid var(--line-soft); }
  .compare__cell { display: grid; align-content: start; gap: 4px; padding: 10px 12px; background: var(--surface-subtle); overflow-wrap: anywhere; }
  .compare__cell--observed { background: var(--surface-raised); }
  .compare__cell--mismatch { background: var(--error-surface); }
  .compare__cell--mismatch .overline { color: var(--error); }
  .step__evidence { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: 30px; }
  .step__evidence ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; }
  .chip { min-height: 28px; padding: 4px 8px; font: 500 12px / 1.3 var(--font-mono); }
  .chip[aria-pressed='true'] { background: var(--progress-surface); color: var(--progress-ink); }
  @media (max-width: 560px) {
    .compare, .step__evidence, .step__url { margin-left: 0; }
    .compare { grid-template-columns: minmax(0, 1fr); }
    .step__head { grid-template-columns: auto minmax(0, 1fr); }
    .step__head :global(.badge) { grid-column: 2; justify-self: start; }
  }
</style>
