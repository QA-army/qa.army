<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import {
    buildBugFixPipelineStages,
    type BugPipelineStageSpec,
    type ProjectBug,
  } from "./bug-model";

  let {
    bug = null,
    stages = undefined,
    ariaLabel = "Verified Fix 4-stage pipeline",
  }: {
    bug?: Pick<
      ProjectBug,
      | "projectKey"
      | "stateGroup"
      | "draftPrUrl"
      | "draftPrNumber"
      | "occurrencesCount"
      | "prNumber"
      | "lastSeenRunId"
      | "latestEvidence"
    > | null | undefined;
    stages?: readonly BugPipelineStageSpec[] | undefined;
    ariaLabel?: string | undefined;
  } = $props();

  let resolvedStages = $derived(stages ?? buildBugFixPipelineStages(bug));
</script>

<div class="vf-rail-wrap" role="group" aria-label={ariaLabel} data-verified-fix-pipeline="">
  <ol class="vf-rail">
    {#each resolvedStages as stage, idx (stage.id)}
      <li class="vf-node vf-node--{stage.status}" data-stage={stage.id} data-stage-status={stage.status}>
        <div class="vf-node__head">
          <span class="vf-node__num">{stage.number}</span>
          <span class="vf-node__label">{stage.label}</span>
          <span class="vf-node__dot" aria-hidden="true"></span>
        </div>

        <div class="vf-node__art">
          {#if stage.id === "reproduce"}
            <span class="vf-repro-squares" aria-hidden="true">
              <i></i><i></i><i></i>
            </span>
            <span class="vf-node__primary">{stage.primary}</span>
          {:else if stage.id === "patch"}
            <svg class="vf-icon" width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
              <circle cx="4.5" cy="3.5" r="1.5" />
              <circle cx="4.5" cy="12.5" r="1.5" />
              <circle cx="11.5" cy="5.5" r="1.5" />
              <path d="M4.5 5v6M11.5 7v1.5c0 1.2-.8 2-2 2H4.5" />
            </svg>
            <code class="vf-node__branch">{stage.primary}</code>
            <span class="vf-diff-meter" aria-hidden="true">
              <i class="vf-diff-add"></i>
              <i class="vf-diff-add"></i>
              <i class="vf-diff-add"></i>
              <i class="vf-diff-add"></i>
              <i class="vf-diff-del"></i>
            </span>
          {:else if stage.id === "verify"}
            <svg class="vf-replay-rail" width="18" height="10" viewBox="0 0 18 10" fill="none" aria-hidden="true">
              <path d="M2 5h14" stroke="#079447" stroke-width="1.4" />
              <rect x="0.5" y="3" width="4" height="4" fill="#079447" />
              <rect x="7" y="3" width="4" height="4" fill="#079447" />
              <rect x="13.5" y="2.5" width="4" height="5" fill="#079447" />
            </svg>
            <span class="vf-node__primary">{stage.primary}</span>
          {:else}
            <span class="vf-ba-pair" aria-hidden="true">
              <i class="vf-ba-before">✕</i>
              <i class="vf-ba-after">✓</i>
            </span>
            <span class="vf-node__primary">{stage.primary}</span>
          {/if}
        </div>

        <div class="vf-node__sub">
          {#if stage.id === "verify"}
            <span class="vf-check" aria-hidden="true">✓</span>
          {/if}
          <span>{stage.secondary}</span>
        </div>
      </li>

      {#if idx < resolvedStages.length - 1}
        <li
          class="vf-conn"
          class:vf-conn--mid={idx === 1}
          class:vf-conn--lit={stage.status === "done"}
          aria-hidden="true"
        >
          <svg width="16" height="12" viewBox="0 0 16 12" fill="none">
            <path d="M0 6h12" stroke="currentColor" stroke-width="1.2" />
            <path d="M10 2.5L14.5 6 10 9.5" stroke="currentColor" stroke-width="1.2" fill="none" />
          </svg>
        </li>
      {/if}
    {/each}
  </ol>
</div>

<style>
  .vf-rail-wrap {
    container: vf-rail / inline-size;
    min-width: 0;
    border-radius: 0;
  }

  .vf-rail {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr) 16px minmax(0, 1fr) 16px minmax(0, 1fr);
    align-items: stretch;
    gap: 0;
    border-radius: 0;
  }

  .vf-node {
    min-width: 0;
    display: grid;
    align-content: space-between;
    gap: 5px;
    padding: 7px 8px;
    border: 1px solid var(--line-soft, #d4d4d8);
    border-top-width: 2px;
    border-radius: 0;
    background: var(--surface, #ffffff);
    color: var(--ink, var(--text, #18181b));
  }

  .vf-node--done {
    border-color: color-mix(in srgb, #079447 38%, var(--line-soft, #d4d4d8));
    border-top-color: #079447;
    background: color-mix(in srgb, #079447 5%, var(--surface, #ffffff));
  }

  .vf-node--active {
    border-color: #5b5bd6;
    border-top-color: #5b5bd6;
    background: color-mix(in srgb, #5b5bd6 7%, var(--surface, #ffffff));
  }

  .vf-node--failed {
    border-color: color-mix(in srgb, #c4372d 45%, var(--line-soft, #d4d4d8));
    border-top-color: #c4372d;
    background: color-mix(in srgb, #c4372d 6%, var(--surface, #ffffff));
  }

  .vf-node--pending {
    border-top-color: var(--line-soft, #d4d4d8);
    background: var(--surface-raised, #fafafa);
  }

  .vf-node__head {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .vf-node__num {
    font: 700 10px / 1 var(--font-mono, monospace);
    color: var(--muted, #71717a);
    flex: none;
  }

  .vf-node--done .vf-node__num {
    color: #079447;
  }

  .vf-node--active .vf-node__num {
    color: #5b5bd6;
  }

  .vf-node__label {
    font: 700 10px / 1.1 var(--font-mono, monospace);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ink, var(--text, #18181b));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 1;
    min-width: 0;
  }

  .vf-node--pending .vf-node__label {
    color: var(--muted, #71717a);
  }

  .vf-node__dot {
    width: 6px;
    height: 6px;
    flex: none;
    border-radius: 0;
    border: 1px solid var(--line-soft, #d4d4d8);
    background: transparent;
  }

  .vf-node--done .vf-node__dot {
    border-color: #079447;
    background: #079447;
  }

  .vf-node--active .vf-node__dot {
    border-color: #5b5bd6;
    background: #5b5bd6;
  }

  .vf-node--failed .vf-node__dot {
    border-color: #c4372d;
    background: #c4372d;
  }

  .vf-node__art {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    padding: 3px 5px;
    border: 1px solid var(--line-soft, #e4e4e7);
    border-radius: 0;
    background: var(--surface-raised, #f4f4f6);
  }

  .vf-repro-squares {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }

  .vf-repro-squares i {
    display: inline-block;
    width: 5px;
    height: 5px;
    border-radius: 0;
    background: #c4372d;
  }

  .vf-replay-rail {
    flex: none;
  }

  .vf-ba-pair {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
  }

  .vf-ba-pair i {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 10px;
    height: 10px;
    font: 700 7px / 1 var(--font-mono, monospace);
    font-style: normal;
    border-radius: 0;
  }

  .vf-ba-before {
    border: 1px solid color-mix(in srgb, #c4372d 55%, transparent);
    background: color-mix(in srgb, #c4372d 10%, var(--surface, #ffffff));
    color: #c4372d;
  }

  .vf-ba-after {
    border: 1px solid color-mix(in srgb, #079447 55%, transparent);
    background: color-mix(in srgb, #079447 12%, var(--surface, #ffffff));
    color: #079447;
  }

  .vf-icon {
    flex: none;
    color: var(--muted, #71717a);
  }

  .vf-node--done .vf-icon {
    color: #079447;
  }

  .vf-node--active .vf-icon {
    color: #5b5bd6;
  }

  .vf-node__primary,
  .vf-node__branch {
    font: 600 11px / 1.2 var(--font-mono, monospace);
    color: var(--ink, var(--text, #18181b));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .vf-diff-meter {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    margin-left: auto;
    flex: none;
  }

  .vf-diff-meter i {
    display: inline-block;
    width: 3px;
    height: 7px;
    border-radius: 0;
  }

  .vf-diff-add {
    background: #079447;
  }

  .vf-diff-del {
    background: #c4372d;
  }

  .vf-node__sub {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font: 500 10.5px / 1.2 var(--font-mono, monospace);
    color: var(--muted, #71717a);
  }

  .vf-node__sub span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .vf-check {
    color: #079447;
    font-weight: 700;
    flex: none;
  }

  .vf-conn {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--muted, #a1a1aa);
    border-radius: 0;
  }

  .vf-conn--lit {
    color: #079447;
  }

  @container vf-rail (max-width: 620px) {
    .vf-rail {
      grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr);
      row-gap: 8px;
    }

    .vf-conn--mid {
      display: none;
    }
  }
</style>
