<script lang="ts">
  // The glyph for a run status, so colour alone never carries it. Used by StatusSquare and by each
  // cell of a split square (TestSquare).
  import type { RunStatus } from './model.ts';

  let { status, size = 14 }: { status: RunStatus; size?: number } = $props();
</script>

<svg aria-hidden="true" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square">
  {#if status === 'passed'}
    <path d="M3.5 8.5l3 3 6-7" />
  {:else if status === 'failed'}
    <path d="M8 3.5v6" /><path d="M8 12.2v.3" stroke-width="2.4" />
  {:else if status === 'mocked'}
    <path d="M3 9.5c1.6-2.4 3.2-2.4 5 0s3.4 2.4 5 0" />
  {:else if status === 'flaky'}
    <path d="M12.5 6.5a4.6 4.6 0 1 0 .3 3" /><path d="M12.8 3.5v3h-3" />
  {:else if status === 'error'}
    <path d="M4.5 4.5l7 7" /><path d="M11.5 4.5l-7 7" />
  {:else if status === 'cancelled'}
    <path d="M4 8h8" />
  {:else if status === 'running' || status === 'provisioning'}
    <circle class="gw-square__spin" cx="8" cy="8" r="4.5" stroke-dasharray="20 9" />
  {:else if status === 'queued'}
    <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
  {:else}
    <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
  {/if}
</svg>
