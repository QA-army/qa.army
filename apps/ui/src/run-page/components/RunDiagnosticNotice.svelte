<script lang="ts">
  let {
    tone = 'error',
    code = null,
    title,
    detail = null,
    headingLevel = 3,
    announce = true,
    actionLabel = null,
    onAction = undefined,
    secondaryLabel = null,
    onSecondary = undefined,
    linkHref = null,
    linkLabel = null,
  }: {
    tone?: 'error' | 'warning' | 'info' | 'empty';
    code?: string | null;
    title: string;
    detail?: string | null;
    headingLevel?: 1 | 2 | 3 | null;
    announce?: boolean;
    actionLabel?: string | null;
    onAction?: (() => void) | undefined;
    secondaryLabel?: string | null;
    onSecondary?: (() => void) | undefined;
    linkHref?: string | null;
    linkLabel?: string | null;
  } = $props();

  let liveRole = $derived<'alert' | 'status' | undefined>(
    announce ? (tone === 'error' || tone === 'warning' ? 'alert' : 'status') : undefined,
  );
</script>

<div
  class="qa-diagnostic qa-diagnostic--{tone}"
  data-diagnostic-tone={tone}
>
  <div class="qa-diagnostic__head">
    {#if code}<span class="qa-diagnostic__code">{code}</span>{/if}
    {#if headingLevel === 1}
      <h1 class="qa-diagnostic__title">{title}</h1>
    {:else if headingLevel === 2}
      <h2 class="qa-diagnostic__title">{title}</h2>
    {:else if headingLevel === 3}
      <h3 class="qa-diagnostic__title">{title}</h3>
    {:else}
      <strong class="qa-diagnostic__title" role={!detail ? liveRole : undefined}>{title}</strong>
    {/if}
  </div>
  {#if detail}
    <p class="qa-diagnostic__detail" role={liveRole}>{detail}</p>
  {:else if headingLevel !== null && liveRole}
    <span class="visually-hidden" role={liveRole}>{title}</span>
  {/if}
  {#if (actionLabel && onAction) || (secondaryLabel && onSecondary) || (linkHref && linkLabel)}
    <div class="qa-diagnostic__actions">
      {#if actionLabel && onAction}
        <button type="button" class="qa-run-action-btn" onclick={onAction}>{actionLabel}</button>
      {/if}
      {#if secondaryLabel && onSecondary}
        <button type="button" class="qa-run-action-btn qa-run-action-btn--secondary" onclick={onSecondary}>{secondaryLabel}</button>
      {/if}
      {#if linkHref && linkLabel}
        <a class="qa-run-action-btn qa-run-action-btn--secondary" href={linkHref} download>{linkLabel}</a>
      {/if}
    </div>
  {/if}
</div>

<style>
  .qa-diagnostic {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border: 1px solid var(--qa-diag-border, var(--line-soft));
    border-left: 3px solid var(--qa-diag-accent, var(--line));
    border-radius: 0;
    background: var(--qa-diag-bg, var(--surface));
    color: var(--qa-diag-fg, var(--text));
    text-align: left;
  }
  .qa-diagnostic--error {
    --qa-diag-border: var(--qa-error-border, #e2a49f);
    --qa-diag-accent: var(--qa-error-fg, #a82820);
    --qa-diag-bg: var(--qa-error-bg, #fdf2f1);
    --qa-diag-fg: var(--qa-error-fg, #8d1f18);
  }
  .qa-diagnostic--warning {
    --qa-diag-border: var(--qa-warn-border, #e0bd85);
    --qa-diag-accent: var(--qa-warn-fg, #804f00);
    --qa-diag-bg: var(--qa-warn-bg, #fff7ea);
    --qa-diag-fg: var(--qa-warn-fg, #6e4400);
  }
  .qa-diagnostic--info,
  .qa-diagnostic--empty {
    --qa-diag-border: var(--line-soft);
    --qa-diag-accent: var(--muted);
    --qa-diag-bg: var(--surface);
    --qa-diag-fg: var(--text);
  }
  .qa-diagnostic__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .qa-diagnostic__code {
    padding: 2px 6px;
    border: 1px solid currentColor;
    border-radius: 0;
    font: 600 10px / 1.2 var(--font-mono);
    letter-spacing: .04em;
    text-transform: uppercase;
  }
  .qa-diagnostic__title {
    margin: 0;
    font: 600 13px / 1.4 var(--font-body);
  }
  .qa-diagnostic__detail {
    margin: 0;
    font: 12px / 1.5 var(--font-body);
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .qa-diagnostic__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 2px;
  }
  .qa-diagnostic__actions a {
    text-decoration: none;
    display: inline-flex;
    align-items: center;
  }
</style>
