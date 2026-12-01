<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount, type Snippet } from 'svelte';

  // The Run opens as a modal surface over the Workspace, from a link or a reload alike.
  // Close and Escape return to the Test; neither cancels the Run.
  let { children, title, onClose }: { children: Snippet; title: string; onClose: () => void } = $props();
  let dialog: HTMLDialogElement;
  let closeButton: HTMLButtonElement;

  onMount(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    closeButton.focus({ preventScroll: true });
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  });
</script>

<dialog bind:this={dialog} class="overlay" aria-label={title} oncancel={(event) => { if (event.target === dialog) { event.preventDefault(); onClose(); } }}>
  <button bind:this={closeButton} class="overlay__close" type="button" aria-label="Close Run" title="Close (Esc)" onclick={onClose}>×</button>
  <div class="overlay__content">{@render children()}</div>
</dialog>

<style>
  .overlay { position: fixed; inset: 0; width: calc(100vw - 64px); max-width: 1920px; height: calc(100dvh - 64px); max-height: none; margin: auto; padding: 0; overflow: hidden; border: 1px solid var(--line-soft); background: var(--surface); color: var(--text); box-shadow: none; }
  .overlay::backdrop { background: color-mix(in srgb, var(--ink) 24%, transparent); backdrop-filter: blur(6px); }
  .overlay__content { height: 100%; min-height: 0; }
  .overlay__close { position: absolute; z-index: 2; right: 14px; top: 14px; display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; box-shadow: none; background: transparent; color: var(--muted); font: 22px / 1 var(--font-body); cursor: pointer; }
  .overlay__close:hover { color: var(--ink); }
  @media (max-width: 900px) {
    .overlay { width: 100vw; max-width: none; height: 100dvh; border: 0; overflow: auto; }
    .overlay__content { height: auto; min-height: 100%; }
    .overlay__close { top: 8px; right: 8px; width: 44px; height: 44px; }
  }
</style>
