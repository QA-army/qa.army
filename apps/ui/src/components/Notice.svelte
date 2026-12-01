<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { FailureKind } from '../lib/api';
  // One shape for loading, empty, unavailable and denied states, so a failed read
  // can never look like an empty list.
  let { kind, title, detail = null, onRetry = null, children }: {
    kind: 'loading' | 'empty' | FailureKind;
    title: string;
    detail?: string | null;
    onRetry?: (() => void) | null;
    children?: Snippet;
  } = $props();
  const failed = $derived(kind !== 'loading' && kind !== 'empty');
  const word = $derived(({ loading: 'Loading', empty: 'Nothing yet', denied: 'Access denied', missing: 'Not found', unavailable: 'Unavailable', invalid: 'Unreadable response', conflict: 'Conflict' } as const)[kind]);
</script>

<div class="notice notice--{kind}" role={failed ? 'alert' : 'status'} aria-live={failed ? 'assertive' : 'polite'} aria-busy={kind === 'loading'}>
  <span class="overline">{word}</span>
  <p class="notice__title">{title}</p>
  {#if detail}<p class="notice__detail">{detail}</p>{/if}
  {#if children}{@render children()}{/if}
  {#if onRetry}<button class="button" type="button" onclick={onRetry}>Try again</button>{/if}
</div>

<style>
  .notice { display: grid; justify-items: start; gap: 6px; padding: 16px; border: 1px solid var(--line-soft); background: var(--surface-raised); }
  .notice__title { color: var(--ink); font-weight: 600; }
  .notice__detail { color: var(--muted); font-size: 14px; overflow-wrap: anywhere; }
  .notice--denied, .notice--unavailable, .notice--invalid, .notice--conflict { border-color: var(--error); }
  .notice--denied .overline, .notice--unavailable .overline, .notice--invalid .overline, .notice--conflict .overline { color: var(--error); }
  .notice--missing { border-color: var(--warning); }
  .notice--missing .overline { color: var(--warning); }
  .notice--loading .overline { color: var(--progress-ink); }
</style>
