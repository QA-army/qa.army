<script lang="ts">
  // One run's status as a square: its colour (tone) plus a glyph, so colour alone never carries it.
  // `unavailable` hatches it: the platform has no lane yet, so "not run" means "can't run here yet".
  // `decorative` hides it from assistive tech and drops its tooltip, for a square inside a link that
  // already names the status.
  import StatusGlyph from './StatusGlyph.svelte';
  import { STATUS_LABEL, TONE_OF, type RunStatus } from './model.ts';

  // `label` replaces the default tooltip and accessible name, e.g. with the test's title.
  let { status, size = 'md', label, unavailable = false, decorative = false }: { status: RunStatus; size?: 'sm' | 'md' | 'lg'; label?: string; unavailable?: boolean; decorative?: boolean } = $props();
  const tone = $derived(TONE_OF[status]);
  const name = $derived(label ?? `Status: ${STATUS_LABEL[status]}`);
</script>

<span class="gw-square gw-square--{size === 'lg' ? 'md gw-square--lg' : size} gw-tone-{tone}" class:gw-square--unavailable={unavailable}
  role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : name} aria-hidden={decorative ? 'true' : undefined} title={decorative ? undefined : name}>
  {#if size !== 'sm'}<StatusGlyph {status} />{/if}
</span>
