<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { RunEvent } from '../lib/api';
  import { eventKey, eventLabel, formatTime } from '../lib/model';
  let { events, lastSequence }: { events: readonly RunEvent[]; lastSequence: number } = $props();
  const attempts = $derived(new Set(events.map((event) => event.attemptId)).size);
</script>

<details class="panel events">
  <summary class="panel__head"><h2>Event log</h2><span class="overline">{events.length} event{events.length === 1 ? '' : 's'} · cursor {events.at(-1)?.sequence ?? 0} of {lastSequence}</span></summary>
  {#if events.length === 0}
    <p class="panel__body muted">No events received yet.</p>
  {:else}
    <div class="scroll">
      <table>
        <caption class="visually-hidden">Run events in sequence order</caption>
        <thead><tr><th scope="col">Seq</th>{#if attempts > 1}<th scope="col">Attempt</th>{/if}<th scope="col">Event</th><th scope="col">Step</th><th scope="col">Detail</th><th scope="col">At</th></tr></thead>
        <tbody>
          {#each events as event (eventKey(event))}
            <tr>
              <td class="mono">{event.sequence}</td>
              {#if attempts > 1}<td class="mono">{event.attemptId}</td>{/if}
              <td>{eventLabel(event.type)}</td>
              <td class="mono">{event.stepId ?? '—'}</td>
              <td>{event.detail ?? '—'}</td>
              <td class="mono nowrap"><time datetime={event.at}>{formatTime(event.at)}</time></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</details>

<style>
  .events summary { cursor: pointer; list-style: none; }
  .events summary::-webkit-details-marker { display: none; }
  .events summary h2::before { content: '▸ '; color: var(--muted); }
  .events[open] summary h2::before { content: '▾ '; }
  .events:not([open]) summary { border-bottom: 0; }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { position: sticky; top: 0; padding: 6px 12px; background: var(--surface-subtle); color: var(--muted); font: 500 11px / 1.4 var(--font-mono); letter-spacing: 0.08em; text-align: left; text-transform: uppercase; }
  td { padding: 6px 12px; border-top: 1px solid var(--line-soft); vertical-align: top; }
  tbody tr:nth-child(even) { background: var(--surface-subtle); }
  .nowrap { white-space: nowrap; }
</style>
