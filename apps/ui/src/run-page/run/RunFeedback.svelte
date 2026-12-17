<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { RunClient } from './model';

  let { runs, runId, terminal }: { runs: RunClient; runId: string; terminal: boolean } = $props();
  let useful = $state<boolean | null>(null);
  let loading = $state(true);
  let saving = $state(false);
  let loadFailed = $state(false);
  let message = $state('');
  let failed = $state(false);
  let retry = $state(0);
  let active = true;
  let generation = 0;
  onDestroy(() => { active = false; });

  let feedbackIdentity = $derived(JSON.stringify({ runId, terminal, retry }));
  let feedbackClient = $derived(runs);
  $effect(() => {
    const { runId: id, terminal: finished } = JSON.parse(feedbackIdentity) as { runId: string; terminal: boolean };
    const client = feedbackClient;
    generation += 1;
    let current = true;
    useful = null; message = ''; failed = false; loadFailed = false;
    saving = false;
    loading = finished;
    if (finished) void client.getFeedback(id).then(value => {
      if (current) useful = value?.useful ?? null;
    }).catch(() => {
      if (current) { loadFailed = true; failed = true; message = 'Could not load your feedback.'; }
    }).finally(() => { if (current) loading = false; });
    return () => { current = false; generation += 1; };
  });

  async function vote(value: boolean) {
    if (!terminal || loading || saving || loadFailed || useful === value) return;
    const client = runs, id = runId, operation = generation;
    // Both the write and its ambiguous-response recovery belong to this exact
    // Run/client lifetime. A replacement must not inherit the old vote or lock.
    const current = () => active && generation === operation && runs === client && runId === id && terminal;
    saving = true; failed = false; message = '';
    try {
      const feedback = await client.setFeedback(id, value);
      if (current()) { useful = feedback.useful; message = 'Feedback saved.'; }
    } catch {
      if (!current()) return;
      // A lost response can follow a committed write. Read the confirmed value
      // without automatically submitting another vote.
      try {
        const feedback = await client.getFeedback(id);
        if (current()) {
          useful = feedback?.useful ?? null;
          failed = useful !== value;
          message = failed ? 'Could not save your feedback. Try again.' : 'Feedback saved.';
        }
      } catch {
        if (current()) { failed = true; message = 'Could not confirm your feedback. Try again.'; }
      }
    } finally { if (current()) saving = false; }
  }
</script>

<div class="run-feedback">
  {#if !terminal || (!loading && !loadFailed)}<div class="run-feedback__buttons" role="group" aria-label="Was this Run report useful?" aria-busy={loading || saving}>
    {#each [true, false] as positive}
      <button type="button" aria-label={positive ? 'Thumbs up: useful report' : 'Thumbs down: not useful report'} aria-pressed={useful === positive} disabled={!terminal || loading || saving || loadFailed} title={!terminal ? 'Feedback is available when the Run finishes' : positive ? 'Useful report' : 'Not useful report'} onclick={() => vote(positive)}>
        <svg class:thumb-down={!positive} aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="miter"><path d="M7 10H3v11h4V10Zm0 0 5-7h2v6h5a2 2 0 0 1 2 2l-2 8a2 2 0 0 1-2 2H7" /></svg>
      </button>
    {/each}
  </div>{/if}
  {#if loadFailed}<button type="button" class="qa-run-action-btn qa-run-action-btn--secondary" onclick={() => retry += 1}>Retry feedback</button>{/if}
  {#if message}<p role={failed ? 'alert' : 'status'}>{message}</p>{/if}
</div>

<style>
  .run-feedback { min-width: 0; }
  .run-feedback__buttons { display: flex; gap: 4px; }
  button { display: grid; place-items: center; min-width: 32px; min-height: 32px; padding: 4px; border: 1px solid transparent; border-radius: 0; background: transparent; color: var(--muted); cursor: pointer; }
  button:hover:not(:disabled), button[aria-pressed='true'] { border-color: var(--line-soft); background: var(--surface-raised); color: var(--text); }
  button:disabled { cursor: default; opacity: .45; }
  .thumb-down { transform: rotate(180deg); }
  p { margin: 6px 0 0; color: var(--muted); font-size: 11px; }
  @media (max-width: 900px) { button { min-width: 44px; min-height: 44px; } }
</style>
