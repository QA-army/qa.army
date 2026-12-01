<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Label } from '../lib/model';
  // The badge always carries its word; color alone never tells two states apart.
  let { label, prefix = null, size = 'md' }: { label: Label; prefix?: string | null; size?: 'sm' | 'md' } = $props();
</script>

<span class="badge badge--{label.tone} badge--{size}">
  <span class="badge__mark" aria-hidden="true"></span>{#if prefix}<span class="visually-hidden">{prefix}: </span>{/if}{label.text}
</span>

<style>
  .badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 7px; font: 600 11px / 1.4 var(--font-mono); letter-spacing: 0.05em; text-transform: uppercase; white-space: nowrap; }
  .badge--md { padding: 4px 8px; font-size: 12px; }
  .badge__mark { width: 8px; height: 8px; flex: 0 0 8px; background: currentColor; }
  .badge--neutral { background: var(--neutral-surface); color: var(--neutral); }
  .badge--neutral .badge__mark { background: transparent; border: 1.5px solid currentColor; }
  .badge--progress { background: var(--progress-surface); color: var(--progress-ink); }
  .badge--progress .badge__mark { background: var(--progress); animation: pulse 1.2s ease-in-out infinite; }
  .badge--success { background: var(--success-surface); color: var(--success); }
  .badge--error { background: var(--error-surface); color: var(--error); }
  .badge--warning { background: var(--warning-surface); color: var(--warning); }
  @keyframes pulse { 50% { opacity: 0.35; } }
</style>
