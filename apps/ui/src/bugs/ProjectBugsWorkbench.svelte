<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount, untrack } from "svelte";
  import BugDetailDrawer from "./BugDetailDrawer.svelte";
  import {
    BUGS_PAGE_SIZE,
    bugStateGroupToTab,
    bugTabToStateGroup,
    formatMb,
    formatMs,
    formatOffset,
    isEditableKeyboardTarget,
    normalizeCategoryFilter,
    resolveBugTriageShortcut,
    type BugCategory,
    type BugSeverity,
    type BugStateGroup,
    type BugsWorkbenchAdapter,
    type BugTabFilter,
    type ProjectBug,
    type ProjectBugDetail,
    type ProjectBugList,
    type ProjectBugSettings,
    type ProjectBugTriageInput,
  } from "./bug-model";

  let {
    adapter,
    initialBugId = null,
    initialSelectedBugId = null,
    initialStateGroup = undefined,
    initialCategory = undefined,
    allowCloudFix = true,
    onStateChange = undefined,
    onSelectBug = undefined,
  }: {
    adapter: BugsWorkbenchAdapter;
    initialBugId?: string | null | undefined;
    initialSelectedBugId?: string | null | undefined;
    initialStateGroup?: BugStateGroup | "ALL" | undefined;
    initialCategory?: BugCategory | "ALL" | undefined;
    allowCloudFix?: boolean | undefined;
    onStateChange?: ((stateGroup: BugStateGroup | "ALL", category: BugCategory | "ALL") => void) | undefined;
    onSelectBug?: ((bugKeyOrId: string | null) => void) | undefined;
  } = $props();

  let activeTab = $state<BugTabFilter>(untrack(() => bugStateGroupToTab(initialStateGroup)));
  let categoryFilter = $state<"" | BugCategory>(untrack(() => normalizeCategoryFilter(initialCategory)));
  let severityFilter = $state<"" | BugSeverity>("");
  let visibleLimit = $state(BUGS_PAGE_SIZE);
  let loadedProjectId: string | null = null;
  let loading = $state(true);
  let error = $state("");
  let data = $state<ProjectBugList | null>(null);
  let settings = $state<ProjectBugSettings>({
    continueOnAssertionFailure: false,
    autoFixP0P1PrRegressions: false,
  });
  let selectedDetail = $state<ProjectBugDetail | null>(null);
  let drawerLoading = $state(false);
  let actionBusy = $state(false);
  let settingsBusy = $state(false);
  let busy = $derived(actionBusy || settingsBusy);
  let actionError = $state("");
  let statusMessage = $state("");
  let lastWorkflowId = $state("");

  async function refresh() {
    loading = true;
    error = "";
    try {
      const list = await adapter.listBugs({
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(severityFilter ? { severity: severityFilter } : {}),
      });
      const nextProjectId = list.items[0]?.projectId ?? null;
      if (loadedProjectId !== null && nextProjectId !== null && loadedProjectId !== nextProjectId) {
        visibleLimit = BUGS_PAGE_SIZE;
      }
      if (nextProjectId !== null) loadedProjectId = nextProjectId;
      data = list;
      if (list.settings) settings = list.settings;
      const targetBugId = initialBugId ?? initialSelectedBugId;
      if (targetBugId && !selectedDetail) {
        await openBug(targetBugId, false);
      } else if (!targetBugId && initialStateGroup === undefined && list.counts.triage === 0 && list.counts.open + list.counts.fixing > 0) {
        activeTab = "open";
        visibleLimit = BUGS_PAGE_SIZE;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not load Project bugs.";
    } finally {
      loading = false;
    }
  }

  async function openBug(bugId: string, notify = true) {
    drawerLoading = true;
    actionError = "";
    statusMessage = "";
    try {
      selectedDetail = await adapter.getBug(bugId);
      if (notify) {
        onSelectBug?.(selectedDetail.bug.id);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not load bug details.";
    } finally {
      drawerLoading = false;
    }
  }

  function closeDrawer() {
    if (!selectedDetail) return;
    selectedDetail = null;
    onSelectBug?.(null);
  }

  function selectTab(tab: BugTabFilter) {
    activeTab = tab;
    visibleLimit = BUGS_PAGE_SIZE;
    onStateChange?.(bugTabToStateGroup(tab), categoryFilter || "ALL");
  }

  function handleCategoryChange() {
    visibleLimit = BUGS_PAGE_SIZE;
    onStateChange?.(bugTabToStateGroup(activeTab), categoryFilter || "ALL");
    void refresh();
  }

  function handleSeverityChange() {
    visibleLimit = BUGS_PAGE_SIZE;
    void refresh();
  }

  function showMoreBugs() {
    visibleLimit = Math.min(visibleBugs.length, visibleLimit + BUGS_PAGE_SIZE);
  }

  async function handleTriage(bugId: string, input: ProjectBugTriageInput) {
    actionBusy = true;
    actionError = "";
    statusMessage = "";
    try {
      await adapter.triageBug(bugId, input);
      await refresh();
      selectedDetail = await adapter.getBug(bugId);
      statusMessage = "Updated bug state.";
    } catch (err) {
      actionError = err instanceof Error ? err.message : "Triage failed.";
    } finally {
      actionBusy = false;
    }
  }

  async function handleDispatchFix(bug: ProjectBug) {
    actionBusy = true;
    actionError = "";
    statusMessage = "";
    try {
      const targetMode = bug.prNumber ? "PR_HEAD" : "DEFAULT_BRANCH";
      const res = await adapter.dispatchFix(bug.id, targetMode);
      lastWorkflowId = res.workflowId ?? "";
      statusMessage = res.status === "WORKFLOW_STARTED"
        ? "Verified Fix pipeline started."
        : "Local agent fix handoff ready.";
      await refresh();
      selectedDetail = await adapter.getBug(bug.id);
    } catch (err) {
      actionError = err instanceof Error ? err.message : "Could not start fix workflow.";
    } finally {
      actionBusy = false;
    }
  }

  async function toggleSetting(patch: Partial<ProjectBugSettings>) {
    if (!adapter.updateSettings) return;
    settingsBusy = true;
    error = "";
    try {
      settings = await adapter.updateSettings({ ...settings, ...patch });
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not update Project bug settings.";
    } finally {
      settingsBusy = false;
    }
  }

  const visibleBugs = $derived.by(() => {
    if (!data) return [];
    if (activeTab === "all") return data.items;
    return data.items.filter((b) => {
      if (activeTab === "triage") return b.stateGroup === "TRIAGE";
      if (activeTab === "open") return b.stateGroup === "OPEN" || b.stateGroup === "FIXING";
      if (activeTab === "draft_pr") return b.stateGroup === "DRAFT_PR";
      return b.stateGroup === "RESOLVED" || b.stateGroup === "IGNORED";
    });
  });

  const renderedBugs = $derived(
    visibleBugs.length <= visibleLimit ? visibleBugs : visibleBugs.slice(0, visibleLimit),
  );

  const remainingBugsCount = $derived(Math.max(0, visibleBugs.length - renderedBugs.length));

  const totalBugCount = $derived.by(() => {
    const c = data?.counts;
    if (!c) return 0;
    return c.triage + c.open + c.fixing + c.draftPr + c.resolved + c.ignored;
  });

  function onKeyDown(e: KeyboardEvent) {
    if (isEditableKeyboardTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape" && selectedDetail) {
      e.preventDefault();
      closeDrawer();
      return;
    }
    if ((e.key === "j" || e.key === "k") && visibleBugs.length > 0) {
      const idx = visibleBugs.findIndex((b) => b.id === selectedDetail?.bug.id);
      const next = e.key === "j"
        ? Math.min(visibleBugs.length - 1, idx + 1)
        : Math.max(0, idx <= 0 ? 0 : idx - 1);
      if (next >= visibleLimit) {
        visibleLimit = Math.min(visibleBugs.length, next + BUGS_PAGE_SIZE);
      }
      e.preventDefault();
      void openBug(visibleBugs[next]!.id);
      return;
    }
    if (selectedDetail && !actionBusy && !drawerLoading) {
      const action = resolveBugTriageShortcut(e.key, selectedDetail.bug.stateGroup);
      if (action) {
        e.preventDefault();
        void handleTriage(selectedDetail.bug.id, { action });
      }
    }
  }

  onMount(() => {
    void refresh();
  });
</script>

<svelte:window onkeydown={onKeyDown} />

<section class="bugs-workbench" aria-label="Project Bugs">
  <header class="bugs-toolbar">
    <div class="bugs-tabs" role="tablist" aria-label="Bug state groups">
      <button type="button" role="tab" aria-selected={activeTab === "triage"} class:active={activeTab === "triage"} onclick={() => selectTab("triage")}>
        Triage ({data?.counts.triage ?? 0})
      </button>
      <button type="button" role="tab" aria-selected={activeTab === "open"} class:active={activeTab === "open"} onclick={() => selectTab("open")}>
        Open &amp; Fixing ({(data?.counts.open ?? 0) + (data?.counts.fixing ?? 0)})
      </button>
      <button type="button" role="tab" aria-selected={activeTab === "draft_pr"} class:active={activeTab === "draft_pr"} onclick={() => selectTab("draft_pr")}>
        Draft PRs ({data?.counts.draftPr ?? 0})
      </button>
      <button type="button" role="tab" aria-selected={activeTab === "resolved"} class:active={activeTab === "resolved"} onclick={() => selectTab("resolved")}>
        Resolved ({(data?.counts.resolved ?? 0) + (data?.counts.ignored ?? 0)})
      </button>
      <button type="button" role="tab" aria-selected={activeTab === "all"} class:active={activeTab === "all"} onclick={() => selectTab("all")}>
        All ({totalBugCount})
      </button>
    </div>

    <div class="bugs-filters">
      <select aria-label="Filter by category" bind:value={categoryFilter} onchange={handleCategoryChange}>
        <option value="">All Categories</option>
        <option value="FUNCTIONAL">Functional</option>
        <option value="LATENCY_CPU">Latency &amp; CPU</option>
        <option value="MEMORY">Memory</option>
        <option value="CONSOLE_5XX">Console / 5xx</option>
      </select>
      <select aria-label="Filter by severity" bind:value={severityFilter} onchange={handleSeverityChange}>
        <option value="">All Severities</option>
        <option value="P0">P0</option>
        <option value="P1">P1</option>
        <option value="P2">P2</option>
        <option value="P3">P3</option>
      </select>
    </div>
  </header>

  {#if adapter.updateSettings}
    <div class="bugs-settings" aria-label="Execution and fix automation settings">
      <label class="bugs-toggle">
        <input
          type="checkbox"
          checked={settings.continueOnAssertionFailure}
          disabled={busy}
          onchange={(e) => void toggleSetting({ continueOnAssertionFailure: e.currentTarget.checked })}
        />
        <span>Continue Run on assertion failure (soft checkpoints; default stops on first assertion)</span>
      </label>
      {#if allowCloudFix}
        <label class="bugs-toggle">
          <input
            type="checkbox"
            checked={settings.autoFixP0P1PrRegressions}
            disabled={busy}
            onchange={(e) => void toggleSetting({ autoFixP0P1PrRegressions: e.currentTarget.checked })}
          />
          <span>Auto-fix P0/P1 PR regressions (default requires manual Fix it click)</span>
        </label>
      {/if}
    </div>
  {/if}

  {#if statusMessage}
    <p class="bugs-status-banner" role="status" data-workflow-id={lastWorkflowId || undefined}>{statusMessage}</p>
  {/if}

  {#if actionError}
    <p class="bugs-error" role="alert">{actionError}</p>
  {/if}

  {#if error}
    <p class="bugs-error" role="alert">{error}</p>
  {/if}

  <div class="bugs-layout" class:bugs-layout--split={Boolean(selectedDetail)}>
    <div class="bugs-list-wrap">
      {#if loading && !data}
        <p class="bugs-empty">Loading Project bugs…</p>
      {:else if visibleBugs.length === 0}
        <div class="bugs-empty">
          <strong>No bugs in this view.</strong>
          <p>Runs automatically emit functional, app latency, memory, console, and HTTP 5xx findings here.</p>
        </div>
      {:else}
        <ul class="bugs-list">
          {#each renderedBugs as bug (bug.id)}
            {@const ev = bug.latestEvidence}
            {@const active = selectedDetail?.bug.id === bug.id}
            <li class="bug-row" class:bug-row--active={active}>
              <button type="button" class="bug-row__select" onclick={() => void openBug(bug.id)}>
                <div class="bug-row__top">
                  <span class="bug-row__key">{bug.projectKey}</span>
                  <span class="bug-row__sev bug-row__sev--{bug.severity.toLowerCase()}">{bug.severity}</span>
                  <span class="bug-row__title">{bug.title}</span>
                </div>
                <div class="bug-row__chips">
                  <span>Step {ev.stepSequence}</span>
                  {#if ev.replayOffsetMs !== undefined}<span>Video {formatOffset(ev.replayOffsetMs)}</span>{/if}
                  {#if ev.performance?.inpMs}<span>INP {formatMs(ev.performance.inpMs)}</span>{/if}
                  {#if ev.memory?.jsHeapUsedMb}<span>Heap {formatMb(ev.memory.jsHeapUsedMb)}</span>{/if}
                  {#if bug.occurrencesCount > 1}<span>×{bug.occurrencesCount} Runs</span>{/if}
                  {#if bug.prNumber}<span>PR #{bug.prNumber}</span>{/if}
                </div>
              </button>
              <div class="bug-row__cta">
                {#if bug.draftPrUrl}
                  <a class="bug-row__btn" href={bug.draftPrUrl} target="_blank" rel="noreferrer">PR #{bug.draftPrNumber}</a>
                {:else if allowCloudFix && (bug.stateGroup === "TRIAGE" || bug.stateGroup === "OPEN")}
                  <button type="button" class="bug-row__btn bug-row__btn--fix" disabled={busy} onclick={() => void handleDispatchFix(bug)}>
                    Fix it
                  </button>
                {:else}
                  <span class="bug-row__state">{bug.stateGroup}</span>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
        {#if remainingBugsCount > 0}
          {@const nextBatch = Math.min(BUGS_PAGE_SIZE, remainingBugsCount)}
          <div class="bugs-pagination" role="region" aria-label="Bug list pagination">
            <span class="bugs-pagination__meta">
              Showing {renderedBugs.length} of {visibleBugs.length} bugs
            </span>
            <button type="button" class="bugs-pagination__btn" onclick={showMoreBugs}>
              Show {nextBatch} more ({remainingBugsCount} remaining)
            </button>
          </div>
        {/if}
      {/if}
    </div>

    {#if selectedDetail}
      <BugDetailDrawer
        detail={selectedDetail}
        {busy}
        {allowCloudFix}
        {statusMessage}
        onClose={closeDrawer}
        onTriage={handleTriage}
        onDispatchFix={handleDispatchFix}
        onOpenRun={adapter.openRun ? (runId, replayOffsetMs, testId) => adapter.openRun?.(runId, replayOffsetMs, testId) : undefined}
        openEvidence={adapter.openEvidence}
      />
    {/if}
  </div>
</section>

<style>
  .bugs-workbench { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 12px; }
  .bugs-toolbar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; border-bottom: 1px solid var(--line-soft, #e4e4e7); padding-bottom: 10px; }
  .bugs-tabs { display: flex; flex-wrap: wrap; gap: 4px; }
  .bugs-tabs button { border: 1px solid var(--line-soft, #d4d4d8); background: var(--surface, #fff); color: var(--ink, var(--text, #18181b)); padding: 7px 12px; font: 600 12px / 1.2 var(--font-mono, monospace); border-radius: 0; cursor: pointer; }
  .bugs-tabs button.active { background: var(--ink, #18181b); color: var(--surface, #fff); border-color: var(--ink, #18181b); }
  .bugs-filters { display: flex; gap: 8px; }
  .bugs-filters select { border: 1px solid var(--line-soft, #d4d4d8); background: var(--surface, #fff); color: var(--ink, var(--text, #18181b)); padding: 6px 8px; font-size: 12px; border-radius: 0; }
  .bugs-settings { display: flex; flex-wrap: wrap; gap: 14px; padding: 9px 12px; border: 1px solid var(--line-soft, #e4e4e7); background: var(--surface, #fafafa); font-size: 12px; border-radius: 0; }
  .bugs-toggle { display: flex; align-items: center; gap: 8px; cursor: pointer; }
  .bugs-status-banner { border: 1px solid var(--line-soft, #d4d4d8); background: var(--surface, #f4f4f5); padding: 8px 10px; border-radius: 0; font-size: 12px; margin: 0; font-family: var(--font-mono, monospace); }
  .bugs-layout { display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); min-width: 0; }
  .bugs-layout--split { grid-template-columns: minmax(0, 1.25fr) minmax(320px, 0.95fr); }
  @media (max-width: 960px) { .bugs-layout--split { grid-template-columns: minmax(0, 1fr); } }
  .bugs-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line-soft, #d4d4d8); border-radius: 0; }
  .bug-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; border-bottom: 1px solid var(--line-soft, #e4e4e7); background: var(--surface, #fff); }
  .bug-row:last-child { border-bottom: 0; }
  .bug-row--active { background: color-mix(in srgb, #18181b 5%, var(--surface, #fff)); }
  .bug-row__select { flex: 1; min-width: 0; text-align: left; border: 0; background: transparent; padding: 11px 12px; cursor: pointer; display: grid; gap: 6px; border-radius: 0; }
  .bug-row__top { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .bug-row__key { font: 700 12px / 1.2 var(--font-mono, monospace); flex-shrink: 0; }
  .bug-row__sev { font: 700 10px / 1.2 var(--font-mono, monospace); padding: 2px 5px; border-radius: 0; color: #fff; flex-shrink: 0; }
  .bug-row__sev--p0 { background: #c4372d; }
  .bug-row__sev--p1 { background: #d97706; }
  .bug-row__sev--p2 { background: #2563eb; }
  .bug-row__sev--p3 { background: #52525b; }
  .bug-row__title { font: 600 13px / 1.3 var(--font-display, sans-serif); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bug-row__chips { display: flex; flex-wrap: wrap; gap: 6px; font: 500 11px / 1.2 var(--font-mono, monospace); color: var(--muted, #52525b); }
  .bug-row__chips span { padding: 2px 5px; border: 1px solid var(--line-soft, #e4e4e7); border-radius: 0; }
  .bug-row__cta { padding-right: 12px; flex-shrink: 0; }
  .bug-row__btn { border: 1px solid var(--line-strong, var(--ink, #18181b)); background: var(--surface, #fff); padding: 6px 10px; font: 600 11px / 1.2 var(--font-mono, monospace); border-radius: 0; cursor: pointer; text-decoration: none; color: inherit; }
  .bug-row__btn--fix { background: #5b5bd6; border-color: #5b5bd6; color: #fff; }
  .bug-row__state { font: 600 11px / 1.2 var(--font-mono, monospace); color: var(--muted, #71717a); }
  .bugs-empty { border: 1px solid var(--line-soft, #d4d4d8); padding: 20px; border-radius: 0; background: var(--surface, #fff); }
  .bugs-empty p { margin: 6px 0 0; font-size: 13px; color: var(--muted, #52525b); }
  .bugs-pagination { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border: 1px solid var(--line-soft, #d4d4d8); border-top: 0; border-radius: 0; background: var(--surface, #fafafa); }
  .bugs-pagination__meta { font: 500 11px / 1.2 var(--font-mono, monospace); color: var(--muted, #52525b); }
  .bugs-pagination__btn { border: 1px solid var(--line-strong, #18181b); background: var(--surface, #fff); padding: 6px 10px; font: 600 11px / 1.2 var(--font-mono, monospace); border-radius: 0; cursor: pointer; color: inherit; }
  .bugs-error { border: 1px solid #c4372d; color: #c4372d; padding: 8px 10px; border-radius: 0; font-size: 13px; margin: 0; }
</style>
