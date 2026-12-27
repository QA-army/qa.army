<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  // One line on the Run page: a title and its state. The details open on click.
  let { title, status, children }: { title: string; status: Snippet; children: Snippet } = $props();
</script>

<details class="run-disclosure">
  <summary><h2>{title}</h2><span class="run-disclosure__status">{@render status()}</span></summary>
  <div class="run-disclosure__body">{@render children()}</div>
</details>

<style>
  .run-disclosure { border-bottom: 1px solid var(--line-soft); }
  summary { display: flex; align-items: center; gap: 8px; min-height: 40px; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::before { content: ''; flex: 0 0 auto; width: 5px; height: 5px; margin: 0 3px 0 1px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); }
  .run-disclosure[open] > summary::before { transform: rotate(45deg); }
  summary:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  h2 { flex: 0 0 auto; margin: 0; color: var(--text); font: 700 10.5px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; }
  .run-disclosure__status { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; min-width: 0; margin-left: auto; color: var(--muted); font: 11.5px/1.4 var(--font-body); text-align: right; }
  .run-disclosure__body { padding: 4px 0 12px; }
  @media (max-width: 900px) { summary { min-height: 44px; } }
</style>
