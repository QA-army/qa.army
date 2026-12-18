<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';

  let {
    url,
    onRunAssistant = undefined,
    extraItems = undefined,
  }: {
    url: string | null;
    onRunAssistant?: () => void;
    extraItems?: Snippet<[close: () => void]>;
  } = $props();

  let open = $state(false);
  let copying = $state(false);
  let feedback = $state('');
  let trigger = $state<HTMLButtonElement>();
  let container = $state<HTMLDivElement>();
  let menu = $state<HTMLDivElement>();
  let clearFeedbackTimer: ReturnType<typeof setTimeout> | undefined;

  function setStatus(message: string) {
    feedback = message;
    clearTimeout(clearFeedbackTimer);
    if (message) {
      clearFeedbackTimer = setTimeout(() => {
        feedback = '';
      }, 2500);
    }
  }

  function close(restoreFocus = false) {
    open = false;
    if (restoreFocus) trigger?.focus();
  }

  async function toggle() {
    open = !open;
    if (open) {
      await tick();
      const first = menu?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)');
      first?.focus();
    }
  }

  async function copyLink() {
    if (copying || !url) return;
    copying = true;
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Link copied.');
      close(true);
    } catch {
      try {
        const input = document.createElement('input');
        input.value = url;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(input);
        if (copied) {
          setStatus('Link copied.');
          close(true);
        } else {
          setStatus('Copy failed.');
        }
      } catch {
        setStatus('Copy failed.');
      }
    } finally {
      copying = false;
    }
  }

  function openAssistant() {
    close(false);
    onRunAssistant?.();
  }

  function onMenuKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const items = Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(current + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(current - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  }

  $effect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (container && event.target instanceof Node && !container.contains(event.target)) {
        close(false);
      }
    };
    const onWindowKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onWindowKeydown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onWindowKeydown, true);
    };
  });
</script>

<div class="run-title-menu" bind:this={container}>
  <button
    bind:this={trigger}
    type="button"
    class="run-title-menu__trigger"
    aria-label="Run actions"
    title="Run actions"
    aria-haspopup="menu"
    aria-expanded={open}
    onclick={() => { void toggle(); }}
  >
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="5" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="12" cy="19" r="1.75" />
    </svg>
  </button>
  {#if open}
    <div
      bind:this={menu}
      class="run-title-menu__list"
      role="menu"
      aria-label="Run actions"
      tabindex="-1"
      onkeydown={onMenuKeydown}
    >
      <button
        type="button"
        class="run-title-menu__item"
        role="menuitem"
        disabled={!url || copying}
        onclick={() => { void copyLink(); }}
      >
        {copying ? 'Copying…' : 'Copy link'}
      </button>
      {#if onRunAssistant}
        <button
          type="button"
          class="run-title-menu__item"
          role="menuitem"
          onclick={openAssistant}
        >
          Run assistant
        </button>
      {/if}
      {#if extraItems}
        {@render extraItems(() => close(false))}
      {/if}
    </div>
  {/if}
  {#if feedback}
    <span class="run-title-menu__status" role="status">{feedback}</span>
  {/if}
</div>

<style>
  .run-title-menu {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 0 0 auto;
  }
  .run-title-menu__trigger {
    display: inline-grid;
    place-items: center;
    width: 28px;
    min-height: 32px;
    padding: 4px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .run-title-menu__trigger:hover,
  .run-title-menu__trigger[aria-expanded='true'] {
    color: var(--text);
    background: var(--paper-soft);
  }
  .run-title-menu__list {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    min-width: 168px;
    display: flex;
    flex-direction: column;
    padding: 4px;
    border: 1px solid var(--line-soft);
    border-radius: 0;
    background: var(--surface-raised);
    box-shadow: 0 4px 16px color-mix(in srgb, var(--ink, #0b0b0e) 12%, transparent);
  }
  .run-title-menu__item {
    width: 100%;
    min-height: 32px;
    padding: 6px 10px;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text);
    font: 500 12px / 1.4 var(--font-body, system-ui, sans-serif);
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  .run-title-menu__item:hover:not(:disabled) {
    background: var(--paper-soft);
    color: var(--ink);
  }
  .run-title-menu__item:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .run-title-menu__status {
    color: var(--muted);
    font: 600 10px / 1 var(--font-mono);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  @media (max-width: 900px) {
    .run-title-menu {
      position: absolute;
      top: 6px;
      right: 42px;
      margin-top: 0;
      z-index: 3;
    }
    .run-title-menu__trigger {
      width: 36px;
      height: 36px;
      min-height: 36px;
      padding: 0;
    }
    .run-title-menu__list {
      left: auto;
      right: 0;
    }
    .run-title-menu__status {
      position: absolute;
      top: calc(100% + 4px);
      right: 0;
      padding: 2px 6px;
      border: 1px solid var(--line-soft);
      background: var(--surface-raised);
    }
    .run-title-menu__item {
      min-height: 44px;
    }
  }
</style>
