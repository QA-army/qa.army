<script lang="ts">
  // A step's kind, as the run page's chip (run-page's StepKindBadge) with a caret; it opens a small
  // list of the seven kinds, each its chip and what it does. Kinds a mobile test can't use yet are
  // listed, off, with why (create-dialog.ts, STEP_KINDS).
  // A listbox: arrows move, Enter or Space picks, Escape closes it without closing the dialog it is in,
  // Tab or a click elsewhere closes it. Focus goes back to the chip.
  // The list is fixed to the window, placed from the chip, so the dialog's scrolling box never clips
  // it; it opens upward near the window's bottom, and closes on scroll or resize rather than drift.
  import { tick } from 'svelte';
  import StepKindBadge from '../../run-page/run/StepKindBadge.svelte';
  import { stepKinds } from '../../run-page/run/step-kind.ts';
  import { STEP_KINDS, type StepKindKey } from './create-dialog.ts';

  let { id, value, label, disabled = false, onPick }: {
    /** Unique in the dialog, for element ids. */
    id: string;
    value: StepKindKey;
    /** The accessible name, e.g. "Step 2 kind". */
    label: string;
    disabled?: boolean;
    onPick: (kind: StepKindKey) => void;
  } = $props();

  let open = $state(false);
  /** Where the list sits in the window. */
  let place = $state('');
  let active = $state(0);
  let root: HTMLDivElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let list: HTMLUListElement | undefined = $state();

  async function show() {
    active = Math.max(0, STEP_KINDS.findIndex((entry) => entry.kind === value));
    place = 'visibility: hidden';
    open = true;
    await tick();
    if (list && trigger) {
      const chip = trigger.getBoundingClientRect();
      const height = list.offsetHeight;
      const width = list.offsetWidth;
      const below = chip.bottom + 4 + height <= window.innerHeight - 8;
      const top = below ? chip.bottom + 4 : Math.max(8, chip.top - 4 - height);
      const left = Math.max(8, Math.min(chip.left, window.innerWidth - width - 8));
      place = `top: ${top}px; left: ${left}px`;
    }
    // Once it is placed: a hidden list can't take focus.
    await tick();
    list?.focus({ preventScroll: true });
  }

  function close(refocus = true) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function pick(index: number) {
    const entry = STEP_KINDS[index];
    if (!entry || !entry.api) return;
    onPick(entry.kind);
    close();
  }

  function onKeydown(event: KeyboardEvent) {
    const last = STEP_KINDS.length - 1;
    if (event.key === 'ArrowDown') active = active === last ? 0 : active + 1;
    else if (event.key === 'ArrowUp') active = active === 0 ? last : active - 1;
    else if (event.key === 'Home') active = 0;
    else if (event.key === 'End') active = last;
    else if (event.key === 'Enter' || event.key === ' ') pick(active);
    else if (event.key === 'Escape') close();
    else if (event.key === 'Tab') { close(false); return; }
    else return;
    // Escape would also close the dialog, and Enter submit its form.
    event.preventDefault();
    event.stopPropagation();
  }

  // A click anywhere else, a scroll or a resize closes the list.
  $effect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (root && !root.contains(event.target as Node)) close(false); };
    const drift = (event: Event) => { if (!list?.contains(event.target as Node)) close(false); };
    document.addEventListener('pointerdown', away);
    window.addEventListener('scroll', drift, true);
    window.addEventListener('resize', drift);
    return () => {
      document.removeEventListener('pointerdown', away);
      window.removeEventListener('scroll', drift, true);
      window.removeEventListener('resize', drift);
    };
  });
</script>

<div class="qa-kind" bind:this={root}>
  <button class="qa-kind__trigger" type="button" bind:this={trigger} {disabled} aria-haspopup="listbox" aria-expanded={open} aria-controls="{id}-list"
    aria-label="{label}: {stepKinds[value].label}" onclick={() => { if (open) close(); else void show(); }}>
    <StepKindBadge type={value} />
    <svg class="qa-kind__caret" aria-hidden="true" viewBox="0 0 10 10" width="8" height="8"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
  </button>
  {#if open}
    <ul class="qa-kind__list" style={place} id="{id}-list" role="listbox" tabindex="-1" aria-label={label} aria-activedescendant="{id}-opt-{active}" bind:this={list} onkeydown={onKeydown}>
      {#each STEP_KINDS as entry, index (entry.kind)}
        <!-- Keyboard is handled on the listbox (aria-activedescendant); options take the pointer. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li class="qa-kind__option" id="{id}-opt-{index}" role="option" aria-selected={entry.kind === value} aria-disabled={entry.api ? undefined : 'true'}
          class:qa-kind__option--active={index === active} onpointerenter={() => { active = index; }} onclick={() => pick(index)}>
          <StepKindBadge type={entry.kind} />
          <span class="qa-kind__text">{entry.reason ?? stepKinds[entry.kind].description}</span>
        </li>
      {/each}
    </ul>
  {/if}
</div>
