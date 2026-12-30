<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import VerifiedFixPipelineRail from "./VerifiedFixPipelineRail.svelte";
  import {
    buildAgentFixPrompt,
    buildOpenRunArgs,
    formatMb,
    formatMs,
    formatOffset,
    readStructuredBugEvidence,
    type OpenedBugEvidence,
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
    openEvidence = undefined,
  }: {
    detail: ProjectBugDetail;
    busy?: boolean | undefined;
    allowCloudFix?: boolean | undefined;
    statusMessage?: string | undefined;
    onClose: () => void;
    onTriage: (bugId: string, input: ProjectBugTriageInput) => Promise<void>;
    onDispatchFix: (bug: ProjectBug) => Promise<void>;
    onOpenRun?: ((runId: string, replayOffsetMs?: number | undefined, testId?: string | null | undefined) => void) | undefined;
    openEvidence?: ((evidenceId: string) => Promise<OpenedBugEvidence>) | undefined;
  } = $props();

  let bug = $derived(detail.bug);
  let ev = $derived(bug.latestEvidence);
  let structured = $derived(readStructuredBugEvidence(ev));
  let openRunArgs = $derived(buildOpenRunArgs(bug));
  let duplicateTarget = $state("");
  let copiedPrompt = $state(false);
  let screenshotUrl = $state<string | null>(null);
  let videoUrl = $state<string | null>(null);
  let mediaLoading = $state(false);

  $effect(() => {
    const _bugId = bug.id;
    const shotId = ev.screenshotEvidenceId ?? null;
    const vidId = ev.videoEvidenceId ?? null;
    const loader = openEvidence;
    duplicateTarget = "";
    screenshotUrl = null;
    videoUrl = null;
    if (!loader || (!shotId && !vidId)) {
      mediaLoading = false;
      return;
    }
    let cancelled = false;
    mediaLoading = true;
    void Promise.all([
      shotId ? loader(shotId).catch(() => null) : Promise.resolve(null),
      vidId ? loader(vidId).catch(() => null) : Promise.resolve(null),
    ]).then(([shot, vid]) => {
      if (cancelled) return;
      screenshotUrl = shot?.url ?? null;
      videoUrl = vid?.url ?? null;
      mediaLoading = false;
    });
    return () => {
      cancelled = true;
    };
  });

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

  {#if structured.expected || structured.actual}
    <section class="bug-section" aria-label="Expected vs observed behavior">
      <div class="bug-compare-grid">
        {#if structured.expected}
          <div class="bug-compare-box">
            <span class="bug-compare-box__label">Expected</span>
            <p class="bug-compare-box__text">{structured.expected}</p>
          </div>
        {/if}
        {#if structured.actual}
          <div class="bug-compare-box">
            <span class="bug-compare-box__label">Observed on site</span>
            <p class="bug-compare-box__text">{structured.actual}</p>
          </div>
        {/if}
      </div>
    </section>
  {/if}

  {#if structured.reproduction.length > 0}
    <section class="bug-section" aria-label="Steps to reproduce">
      <strong>Steps to reproduce</strong>
      <ol class="bug-repro-list">
        {#each structured.reproduction as step, idx (`${bug.id}-repro-${idx}`)}
          <li>{step}</li>
        {/each}
      </ol>
    </section>
  {/if}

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
    {#if videoUrl}
      <video class="bug-evidence-video" src={videoUrl} controls playsinline preload="metadata">
        <track kind="captions" />
      </video>
    {/if}
    {#if screenshotUrl}
      <img class="bug-evidence-shot" src={screenshotUrl} alt={`Captured browser state for ${bug.projectKey}`} />
    {/if}
    {#if mediaLoading && !screenshotUrl && !videoUrl}
      <p class="bug-muted">Loading screenshot and replay video…</p>
    {:else if !screenshotUrl && !videoUrl}
      <p class="bug-muted">
        Run <code>{bug.lastSeenRunId || "—"}</code> · Screenshot <code>{ev.screenshotEvidenceId || "none"}</code> · Replay offset {formatOffset(ev.replayOffsetMs)}
      </p>
    {/if}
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
    {#if allowCloudFix || bug.draftPrUrl}
      <div class="bug-pipeline-block">
        <div class="bug-pipeline-block__head">
          <span class="bug-pipeline-block__title">Verified Fix Loop</span>
          <span class="bug-pipeline-block__trust">Draft PR · Never auto-merges</span>
        </div>
        <VerifiedFixPipelineRail {bug} />
      </div>
    {/if}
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
      <form class="bug-dup-form" onsubmit={(e) => {
        e.preventDefault();
        const target = duplicateTarget.trim();
        if (!target) return;
        void onTriage(bug.id, { action: "mark_duplicate", duplicateOfBugId: target }).then(() => {
          duplicateTarget = "";
        });
      }}>
        <input class="bug-input" type="text" aria-label="Duplicate of bug key or ID" placeholder="Duplicate of key or ID (e.g. QAW-12 or bug_...)" bind:value={duplicateTarget} />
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
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    box-sizing: border-box;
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
  .bug-drawer__title { margin: 0; font-size: 16px; line-height: 1.35; min-width: 0; overflow-wrap: anywhere; }
  .bug-drawer__summary { margin: 0; font-size: 13px; color: var(--muted, #52525b); min-width: 0; overflow-wrap: anywhere; }
  .bug-meta-strip { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted, #52525b); min-width: 0; overflow-wrap: anywhere; }
  .bug-section { border-top: 1px solid var(--line-soft, #e4e4e7); padding-top: 12px; display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 8px; }
  .bug-metrics-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line-soft, #e4e4e7); border: 1px solid var(--line-soft, #e4e4e7); margin: 0; min-width: 0; }
  .bug-metrics-grid div { background: var(--surface, #fafafa); padding: 8px; min-width: 0; }
  .bug-metrics-grid dt { font: 600 10px / 1.2 var(--font-mono, monospace); text-transform: uppercase; color: var(--muted, #71717a); }
  .bug-metrics-grid dd { margin: 4px 0 0; font: 600 13px / 1.2 var(--font-mono, monospace); overflow-wrap: anywhere; }
  .bug-logs { margin: 0; padding: 10px; background: #111827; color: #f4f4f5; font: 12px / 1.45 var(--font-mono, monospace); overflow-x: auto; border-radius: 0; max-height: 200px; min-width: 0; max-width: 100%; box-sizing: border-box; }
  .bug-btn { border: 1px solid var(--line-strong, var(--ink, #18181b)); background: var(--surface, #fff); color: var(--ink, var(--text, #18181b)); padding: 7px 11px; font: 600 12px / 1.2 var(--font-mono, monospace); border-radius: 0; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; }
  .bug-kbd { border: 1px solid currentColor; padding: 1px 4px; font: 600 10px / 1.1 var(--font-mono, monospace); opacity: 0.72; border-radius: 0; }
  .bug-btn--primary { background: #5b5bd6; color: #fff; border-color: #5b5bd6; }
  .bug-btn--ghost { border-color: var(--line-soft, #d4d4d8); }
  .bug-btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .bug-pipeline-block { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 6px; border-radius: 0; }
  .bug-pipeline-block__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; min-width: 0; }
  .bug-pipeline-block__title { font: 700 10.5px / 1.2 var(--font-mono, monospace); letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink, var(--text, #18181b)); }
  .bug-pipeline-block__trust { font: 500 11px / 1.2 var(--font-mono, monospace); color: var(--muted, #71717a); }
  .bug-dup-form { display: flex; gap: 6px; min-width: 0; }
  .bug-input { flex: 1; min-width: 0; border: 1px solid var(--line-soft, #d4d4d8); padding: 6px 8px; font-size: 12px; border-radius: 0; }
  .bug-occ-list { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 6px; font-size: 12px; }
  .bug-occ-list li { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; min-width: 0; }
  .bug-occ-list li code { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bug-occ-list li span { flex: 0 0 auto; white-space: nowrap; }
  .bug-muted { margin: 0; font-size: 12px; color: var(--muted, #71717a); min-width: 0; overflow-wrap: anywhere; }
  .bug-muted code { overflow-wrap: anywhere; word-break: break-all; }
  .bug-status { margin: 0; padding: 6px 8px; border: 1px solid var(--line-soft, #d4d4d8); font-size: 12px; border-radius: 0; }
  .bug-compare-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
  .bug-compare-box { border: 1px solid var(--line-soft, #d4d4d8); background: var(--surface, #fafafa); padding: 10px; display: grid; gap: 4px; border-radius: 0; }
  .bug-compare-box__label { font: 700 10px / 1.2 var(--font-mono, monospace); text-transform: uppercase; color: var(--muted, #71717a); }
  .bug-compare-box__text { margin: 0; font-size: 12px; line-height: 1.45; }
  .bug-repro-list { margin: 0; padding-left: 18px; display: grid; gap: 4px; font-size: 12px; line-height: 1.45; }
  .bug-evidence-shot { width: 100%; max-height: 320px; object-fit: contain; display: block; border: 1px solid var(--line-soft, #d4d4d8); background: #fff; border-radius: 0; }
  .bug-evidence-video { width: 100%; max-height: 320px; display: block; border: 1px solid var(--line-soft, #d4d4d8); background: #0b0b0e; border-radius: 0; }
</style>
