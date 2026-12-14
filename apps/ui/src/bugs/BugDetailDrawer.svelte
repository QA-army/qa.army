<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import {
    buildAgentFixPrompt,
    buildOpenRunArgs,
    formatMb,
    formatMs,
    formatOffset,
    type ProjectBug,
    type ProjectBugDetail,
    type ProjectBugTriageInput,
  } from "./bug-model";

  let {
    detail,
    busy = false,
    allowCloudFix = true,
    statusMessage = "",
    onClose,
    onTriage,
    onDispatchFix,
    onOpenRun,
  }: {
    detail: ProjectBugDetail;
    busy?: boolean | undefined;
    allowCloudFix?: boolean | undefined;
    statusMessage?: string | undefined;
    onClose: () => void;
    onTriage: (bugId: string, input: ProjectBugTriageInput) => Promise<void>;
    onDispatchFix: (bug: ProjectBug) => Promise<void>;
    onOpenRun?: ((runId: string, replayOffsetMs?: number | undefined, testId?: string | null | undefined) => void) | undefined;
  } = $props();

  let bug = $derived(detail.bug);
  let ev = $derived(bug.latestEvidence);
  let openRunArgs = $derived(buildOpenRunArgs(bug));
  let duplicateTarget = $state("");
  let copiedPrompt = $state(false);

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(buildAgentFixPrompt(bug));
      copiedPrompt = true;
      setTimeout(() => (copiedPrompt = false), 2000);
    } catch {}
  }
</script>

<aside class="bug-drawer" aria-label={`Bug details for ${bug.projectKey}`}>
  <header class="bug-drawer__head">
    <div class="bug-drawer__keys">
      <span class="bug-key">{bug.projectKey}</span>
      <span class="bug-sev bug-sev--{bug.severity.toLowerCase()}">{bug.severity}</span>
      <span class="bug-state">{bug.stateGroup}</span>
      {#if bug.regressedCount > 0}
        <span class="bug-regressed">REGRESSED ×{bug.regressedCount}</span>
      {/if}
    </div>
    <button type="button" class="bug-btn bug-btn--ghost" onclick={onClose} aria-label="Close bug details" aria-keyshortcuts="Escape">
      Close <kbd class="bug-kbd" aria-hidden="true">Esc</kbd>
    </button>
  </header>

  <h3 class="bug-drawer__title">{bug.title}</h3>
  {#if bug.summary}
    <p class="bug-drawer__summary">{bug.summary}</p>
  {/if}

  <div class="bug-meta-strip">
    <span>Step {ev.stepSequence}: {ev.stepLabel}</span>
    <span>Route: <code>{ev.observedUrlPath || "/"}</code></span>
    <span>Seen: {bug.occurrencesCount}×</span>
    {#if bug.prNumber}<span>PR #{bug.prNumber}</span>{/if}
  </div>

  <section class="bug-section" aria-label="Video and Run proof">
    <div class="bug-section__row">
      <strong>Evidence Timeline</strong>
      {#if openRunArgs && onOpenRun}
        <button type="button" class="bug-btn bug-btn--ghost" onclick={() => onOpenRun(...openRunArgs)}>
          Open Run @ {formatOffset(ev.replayOffsetMs)}
        </button>
      {:else if ev.replayOffsetMs !== undefined}
        <span class="mono">Video @ {formatOffset(ev.replayOffsetMs)}</span>
      {/if}
    </div>
    <p class="bug-muted">
      Run <code>{bug.lastSeenRunId || "—"}</code> · Screenshot <code>{ev.screenshotEvidenceId || "none"}</code> · Replay offset {formatOffset(ev.replayOffsetMs)}
    </p>
  </section>

  {#if ev.performance || ev.memory}
    <section class="bug-section" aria-label="App Performance and Memory">
      <strong>App Performance &amp; Memory</strong>
      <dl class="bug-metrics-grid">
        <div><dt>Click / INP</dt><dd>{formatMs(ev.performance?.inpMs)}</dd></div>
        <div><dt>Main-Thread TBT</dt><dd>{formatMs(ev.performance?.totalBlockingTimeMs)}</dd></div>
        <div><dt>Step Settle</dt><dd>{formatMs(ev.performance?.stepSettleMs)}</dd></div>
        <div><dt>Slowest API</dt><dd>{formatMs(ev.performance?.apiTtfbMs)}</dd></div>
        <div><dt>JS Heap Used</dt><dd>{formatMb(ev.memory?.jsHeapUsedMb)}</dd></div>
        <div><dt>Heap Step Δ</dt><dd>{formatMb(ev.memory?.retainedHeapDeltaMb, true)}</dd></div>
        <div><dt>DOM Nodes</dt><dd>{ev.memory?.domNodes ?? "—"}</dd></div>
        <div><dt>CLS Score</dt><dd>{ev.performance?.clsScore ?? "—"}</dd></div>
      </dl>
      {#if ev.performance?.loafCulpritScript}
        <p class="bug-muted">LoAF Culprit: <code>{ev.performance.loafCulpritScript}</code></p>
      {/if}
    </section>
  {/if}

  {#if ev.networkLines.length > 0 || ev.consoleLines.length > 0}
    <section class="bug-section" aria-label="Exact log lines">
      <strong>Exact Captured Log Lines</strong>
      <pre class="bug-logs">{[...ev.networkLines, ...ev.consoleLines].join("\n")}</pre>
    </section>
  {/if}

  <section class="bug-section bug-actions" aria-label="Fix and Triage actions">
    {#if statusMessage}
      <p class="bug-status" role="status">{statusMessage}</p>
    {/if}
    <div class="bug-action-row">
      {#if bug.draftPrUrl}
        <a class="bug-btn bug-btn--primary" href={bug.draftPrUrl} target="_blank" rel="noreferrer">View Draft PR #{bug.draftPrNumber}</a>
      {:else if allowCloudFix}
        <button type="button" class="bug-btn bug-btn--primary" disabled={busy || bug.stateGroup === "FIXING"} onclick={() => onDispatchFix(bug)}>
          {#if bug.stateGroup === "FIXING"}
            Fix Workflow Running…
          {:else if bug.prNumber}
            Fix it (PR #{bug.prNumber})
          {:else}
            Fix it (Draft PR)
          {/if}
        </button>
      {/if}
      <button type="button" class="bug-btn" onclick={copyPrompt}>
        {copiedPrompt ? "Copied Fix Prompt" : "Copy Agent Fix Prompt"}
      </button>
    </div>

    <div class="bug-triage-row">
      {#if bug.stateGroup === "TRIAGE"}
        <button type="button" class="bug-btn" disabled={busy} aria-keyshortcuts="a" onclick={() => onTriage(bug.id, { action: "accept" })}>
          Accept to Open <kbd class="bug-kbd" aria-hidden="true">a</kbd>
        </button>
      {/if}
      {#if bug.stateGroup !== "RESOLVED"}
        <button type="button" class="bug-btn" disabled={busy} aria-keyshortcuts="r" onclick={() => onTriage(bug.id, { action: "resolve" })}>
          Mark Resolved <kbd class="bug-kbd" aria-hidden="true">r</kbd>
        </button>
      {:else}
        <button type="button" class="bug-btn" disabled={busy} aria-keyshortcuts="r" onclick={() => onTriage(bug.id, { action: "reopen" })}>
          Reopen <kbd class="bug-kbd" aria-hidden="true">r</kbd>
        </button>
      {/if}
      {#if bug.stateGroup !== "IGNORED"}
        <button type="button" class="bug-btn bug-btn--ghost" disabled={busy} aria-keyshortcuts="s" onclick={() => onTriage(bug.id, { action: "snooze" })}>
          Snooze 7d <kbd class="bug-kbd" aria-hidden="true">s</kbd>
        </button>
        <button type="button" class="bug-btn bug-btn--ghost" disabled={busy} aria-keyshortcuts="i" onclick={() => onTriage(bug.id, { action: "ignore" })}>
          Ignore <kbd class="bug-kbd" aria-hidden="true">i</kbd>
        </button>
      {/if}
    </div>

    {#if bug.stateGroup !== "IGNORED"}
      <form class="bug-dup-form" onsubmit={(e) => { e.preventDefault(); if (duplicateTarget.trim()) void onTriage(bug.id, { action: "mark_duplicate", duplicateOfBugId: duplicateTarget.trim() }); }}>
        <input class="bug-input" type="text" placeholder="Duplicate of key (e.g. QAW-12)" bind:value={duplicateTarget} />
        <button type="submit" class="bug-btn bug-btn--ghost" disabled={busy || !duplicateTarget.trim()}>Mark Duplicate</button>
      </form>
    {/if}
  </section>

  {#if detail.occurrences.length > 0}
    <section class="bug-section" aria-label="Recent occurrences">
      <strong>Occurrences ({detail.occurrences.length})</strong>
      <ul class="bug-occ-list">
        {#each detail.occurrences.slice(0, 6) as occ (occ.id)}
          <li>
            <code>{occ.runId || "manual"}</code>
            <span>{new Date(occ.observedAt).toLocaleString()}</span>
            {#if occ.prNumber}<span>PR #{occ.prNumber}</span>{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</aside>

<style>
  .bug-drawer {
    border: 1px solid var(--line-soft, #d4d4d8);
    border-radius: 0;
    background: var(--surface-raised, #ffffff);
    padding: 16px;
    display: grid;
    gap: 14px;
    align-content: start;
  }
  .bug-drawer__head, .bug-section__row, .bug-action-row, .bug-triage-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .bug-drawer__keys { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .bug-key { font: 700 12px / 1.2 var(--font-mono, monospace); padding: 3px 6px; border: 1px solid currentColor; border-radius: 0; }
  .bug-sev { font: 700 11px / 1.2 var(--font-mono, monospace); padding: 3px 6px; border-radius: 0; }
  .bug-sev--p0 { background: #c4372d; color: #fff; }
  .bug-sev--p1 { background: #d97706; color: #fff; }
  .bug-sev--p2 { background: #2563eb; color: #fff; }
  .bug-sev--p3 { background: #52525b; color: #fff; }
  .bug-state, .bug-regressed { font: 600 11px / 1.2 var(--font-mono, monospace); padding: 3px 6px; border: 1px solid var(--line-soft, #d4d4d8); border-radius: 0; }
  .bug-regressed { border-color: #c4372d; color: #c4372d; }
  .bug-drawer__title { margin: 0; font-size: 16px; line-height: 1.35; }
  .bug-drawer__summary { margin: 0; font-size: 13px; color: var(--muted, #52525b); }
  .bug-meta-strip { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted, #52525b); }
  .bug-section { border-top: 1px solid var(--line-soft, #e4e4e7); padding-top: 12px; display: grid; gap: 8px; }
  .bug-metrics-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line-soft, #e4e4e7); border: 1px solid var(--line-soft, #e4e4e7); margin: 0; }
  .bug-metrics-grid div { background: var(--surface, #fafafa); padding: 8px; }
  .bug-metrics-grid dt { font: 600 10px / 1.2 var(--font-mono, monospace); text-transform: uppercase; color: var(--muted, #71717a); }
  .bug-metrics-grid dd { margin: 4px 0 0; font: 600 13px / 1.2 var(--font-mono, monospace); }
  .bug-logs { margin: 0; padding: 10px; background: #111827; color: #f4f4f5; font: 12px / 1.45 var(--font-mono, monospace); overflow-x: auto; border-radius: 0; max-height: 200px; }
  .bug-btn { border: 1px solid var(--line-strong, #18181b); background: var(--surface, #fff); color: var(--text, #18181b); padding: 7px 11px; font: 600 12px / 1.2 var(--font-mono, monospace); border-radius: 0; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  .bug-kbd { border: 1px solid currentColor; padding: 1px 4px; font: 600 10px / 1.1 var(--font-mono, monospace); opacity: 0.72; border-radius: 0; }
  .bug-btn--primary { background: #18181b; color: #fff; border-color: #18181b; }
  .bug-btn--ghost { border-color: var(--line-soft, #d4d4d8); }
  .bug-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .bug-dup-form { display: flex; gap: 6px; }
  .bug-input { flex: 1; min-width: 0; border: 1px solid var(--line-soft, #d4d4d8); padding: 6px 8px; font-size: 12px; border-radius: 0; }
  .bug-occ-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; font-size: 12px; }
  .bug-occ-list li { display: flex; justify-content: space-between; gap: 8px; }
  .bug-muted { margin: 0; font-size: 12px; color: var(--muted, #71717a); }
  .bug-status { margin: 0; padding: 6px 8px; border: 1px solid var(--line-soft, #d4d4d8); font-size: 12px; border-radius: 0; }
</style>
