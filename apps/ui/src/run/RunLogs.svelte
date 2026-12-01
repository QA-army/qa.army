<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { untrack } from 'svelte';
  import { api, evidencePath, type Run } from '../lib/api';
  import { formatBytes } from '../lib/model';

  // Recorded text evidence (transcripts, traces and reports), read as served. Nothing is summarized.
  let { run }: { run: Run } = $props();
  const logs = $derived(run.evidence.filter((item) => item.kind !== 'screenshot' && item.kind !== 'video'
    && (item.mediaType.startsWith('text/') || item.mediaType === 'application/json' || item.mediaType === 'application/x-ndjson')));
  const key = $derived(logs.map((item) => `${item.id}:${item.sha256}`).join('|'));
  let texts = $state<Record<string, { value: string | null; error: string | null }>>({});
  $effect(() => {
    key;
    const controller = new AbortController();
    // Snapshots refresh while the Run settles; only a changed set of logs is read again.
    const { items, scope } = untrack(() => ({ items: logs, scope: { workspaceId: run.workspaceId, projectId: run.projectId, runId: run.runId } }));
    texts = Object.fromEntries(items.map((item) => [item.id, { value: null, error: null }]));
    for (const item of items) {
      api.getEvidenceBytes(scope, item.id, controller.signal)
        .then((bytes) => { texts[item.id] = { value: new TextDecoder().decode(bytes), error: null }; })
        .catch((error: unknown) => { if (!controller.signal.aborted) texts[item.id] = { value: null, error: error instanceof Error ? error.message : 'Log could not be read.' }; });
    }
    return () => controller.abort();
  });
  const stepName = (stepId: string | undefined) => run.steps.find((step) => step.id === stepId)?.label ?? null;
</script>

{#if logs.length === 0}
  <p class="empty muted">{run.evidenceState === 'ready' || run.evidenceState === 'unavailable' ? 'No logs were recorded for this Run.' : 'Logs appear as the Run records them.'}</p>
{:else}
  <ol class="logs">
    {#each logs as item (item.id)}
      {@const text = texts[item.id]}
      <li>
        <div class="log__head">
          <span><strong>{item.kind}</strong> · <span class="mono">{item.file}</span>{#if stepName(item.stepId)} · step “{stepName(item.stepId)}”{/if}</span>
          <span class="muted mono">{formatBytes(item.bytes)} · <a href={evidencePath(run, item.id)} download={item.file}>Download</a></span>
        </div>
        {#if text?.value !== null && text?.value !== undefined}<pre>{text.value}</pre>
        {:else if text?.error}<p class="error" role="alert">{text.error}</p>
        {:else}<p class="muted" role="status">Loading {item.file}…</p>{/if}
      </li>
    {/each}
  </ol>
{/if}

<style>
  .empty { padding: 16px; font-size: 13px; }
  .logs { display: grid; gap: 1px; margin: 0; padding: 0; list-style: none; background: var(--line-soft); }
  .logs li { display: grid; gap: 6px; padding: 10px 16px; background: var(--surface-raised); }
  .log__head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; font-size: 13px; }
  pre { max-height: 32vh; overflow: auto; padding: 10px 12px; background: var(--surface-subtle); border: 1px solid var(--line-soft); color: var(--ink); font-size: 12px; }
  .error { color: var(--error); font-size: 13px; }
</style>
