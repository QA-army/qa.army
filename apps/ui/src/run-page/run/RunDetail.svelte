<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onDestroy } from 'svelte';
  import { MediaQuery, SvelteSet } from 'svelte/reactivity';
  import '../tokens.css';
  import './run-design-tokens.css';
  import './run-workbench.css';
  import './run-page.css';
  import OutcomeIcon from './OutcomeIcon.svelte';
  // A sub-step's outcome: the shared icon, which draws ERROR as its own mark, not as a failure.
  import SubstepOutcomeIcon from '../components/OutcomeIcon.svelte';
  import type { EvidencePanel, RunClient, RunExploration, RunMetric, RunPageState, RunTest } from './model';
  import { projectRecordingAvailability } from './recording-availability';
  import { projectNativeDevice, projectRunActivity, projectRunMediaKind, type NativeRunDevice } from './run-presentation';
  import { projectTimelineFromTranscript, projectTranscript, type TranscriptStep } from './run-transcript';
  import { judgedFromText } from './judged-from';
  import { hitlText, liveActivityLabel, logLinesText, memoryText, policyText, substepRow } from './substep-row';
  import { stepLogsOf } from './step-logs';
  import type { BrowserDebuggerRecord } from './model';
  import { finalDuration, formatCompactDate, formatDate, formatDuration, isTerminalStatus, resultSummary } from './run-detail-model';
import { displayRunOutcomeSummary } from './run-presentation';
import RunDiagnosticNotice from '../components/RunDiagnosticNotice.svelte';
  import RunMedia from './RunMedia.svelte';
  import RunEvidence from './RunEvidence.svelte';
  import RunSplit from './RunSplit.svelte';
  import RunOverlay from './RunOverlay.svelte';
  import RunSummary from './RunSummary.svelte';
  import RunFeedback from './RunFeedback.svelte';
  import StepKindBadge from './StepKindBadge.svelte';
  import RunTitleMenu from './RunTitleMenu.svelte';
  import RunScreenshots from './RunScreenshots.svelte';

  let { page, test = null, client, shareUrl = null, initialSeekMs = null, liveElapsedMs = undefined, sourceTestHref = undefined, onNavigateLink = undefined, onClose, onRefresh, onRerun, onCancel, onRunAssistant = undefined, productName = 'qa-army-platform', themeStorageKey = 'qa-army-platform-ui-theme', hasRecording = true, mediaKind = 'unknown', nativeDevice = null, awaitingFinalResult = false, cancellationRequested = false, historyOnly = false, rerunDisabled = false, rerunDisabledTitle = undefined, rerunError = null, cancelError = null, externalCancelling = undefined, externalRerunning = undefined, recordingNote = null, panels = undefined, metrics = undefined, exploration = null, details, review, reviewedRows = undefined, issues, summaryExtra, overlays, rerunErrorExtra, warningBanner, themeControl, topBar, themeToggle = true }: {
    page: RunPageState; test?: RunTest | null; client: RunClient; shareUrl?: string | null;
    initialSeekMs?: number | null;
    liveElapsedMs?: number | null;
    sourceTestHref?: (testId: string) => string;
    onNavigateLink?: (event: MouseEvent) => void;
    onClose: () => void; onRefresh: () => void;
    onRerun?: () => Promise<void>; onCancel?: () => Promise<void>;
    onRunAssistant?: () => void;
    productName?: string; themeStorageKey?: string; hasRecording?: boolean;
    mediaKind?: 'browser' | 'native' | 'generic' | 'unknown';
    nativeDevice?: NativeRunDevice | { readonly platform: 'ios' | 'android' | 'desktop'; readonly state?: string } | null;
    awaitingFinalResult?: boolean;
    cancellationRequested?: boolean;
    historyOnly?: boolean;
    rerunDisabled?: boolean;
    rerunDisabledTitle?: string;
    rerunError?: string | null;
    cancelError?: string | null;
    externalCancelling?: boolean;
    externalRerunning?: boolean;
    recordingNote?: string | null;
    panels?: readonly EvidencePanel[]; metrics?: readonly RunMetric[];
    /** Set when this page shows an exploration instead of a Run of a Test. */
    exploration?: RunExploration | null;
    details?: Snippet; issues?: Snippet; summaryExtra?: Snippet; overlays?: Snippet; rerunErrorExtra?: Snippet; warningBanner?: Snippet; themeControl?: Snippet;
    /** Drawn right after the status badge, never inside it. */
    review?: Snippet;
    /** The stored rows (as the transcript numbers its steps) a review looked at: each shows Reviewed. */
    reviewedRows?: ReadonlySet<number>;
    topBar?: Snippet; themeToggle?: boolean;
  } = $props();
  let selection = $state<{ eventId: string | null; seekVersion: number }>({ eventId: null, seekVersion: 0 });
  let expanded = $state<Record<string, boolean>>({});
  let hoveredStepId = $state<string | null>(null);
  let focusedStepId = $state<string | null>(null);
  const latchedOpen = new SvelteSet<string>();
  function stepOpen(step: TranscriptStep) {
    return expanded[step.stepId] ?? latchedOpen.has(step.stepId);
  }
  function iconOnlyOutcome(outcome: string, label: string) {
    return outcome === 'PASSED' || outcome === 'FAILED' || outcome === 'ERROR' || label === 'UNEXECUTED' || label === 'QUEUED';
  }
  function quietMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  let cancelling = $state(false);
  let cancelFailure = $state<string | null>(null);
  let rerunning = $state(false);
  let rerunFailure = $state<string | null>(null);
  let activeCancelError = $derived(cancelError ?? cancelFailure);
  let activeRerunError = $derived(rerunError ?? rerunFailure);
  let isCancelling = $derived(externalCancelling ?? cancelling);
  let isRerunning = $derived(externalRerunning ?? rerunning);
  // The device setting applies, live, until someone picks a theme here.
  const deviceDark = new MediaQuery('(prefers-color-scheme: dark)');
  let themeChoice = $state<'light' | 'dark' | null>(null);
  let theme = $derived.by(() => {
    if (themeChoice) return themeChoice;
    const stored = window.localStorage.getItem(themeStorageKey);
    if (stored === 'dark' || stored === 'light') return stored;
    return deviceDark.current ? 'dark' : 'light';
  });
  const pageHadTheme = document.documentElement.dataset.theme !== undefined;
  $effect(() => {
    document.documentElement.dataset.theme = theme;
  });
  // Nobody picked a theme: leave no fixed one behind, so the next page keeps following the device.
  onDestroy(() => {
    if (!pageHadTheme && !themeChoice && !window.localStorage.getItem(themeStorageKey)) delete document.documentElement.dataset.theme;
  });
  let recording = $state<{ runId: string; url: string | null; mediaType: string; error: string | null } | null>(null);
  const receiveRecording = (value: NonNullable<typeof recording>) => { recording = value; };
  let active = true;
  onDestroy(() => { active = false; });
  let run = $derived(page.kind === 'ready' ? page.run : null);
  let isCancellationRequested = $derived(Boolean(cancellationRequested || run?.cancellationRequestedAt));
  $effect(() => {
    if (!run) return;
    const previousTitle = document.title;
    document.title = `${test?.name ?? 'Test Run'} · ${exploration?.label ?? run.status} · ${productName}`;
    return () => { document.title = previousTitle; };
  });
  let prerequisites = $derived(run?.journey?.unresolved_prerequisites.map(message => ({ message })) ?? []);
  let events = $derived(page.kind === 'ready' ? page.events : []);
  // An exploration ends without a result, so it never takes the finished-Run path.
  let terminal = $derived(run && !exploration ? isTerminalStatus(run.status) : false);
  // On a phone the page scrolls as one column: the recording stays pinned on top and gets compact once the steps scroll under it.
  let pageScrollY = $state(0);
  let runShell: HTMLDivElement | undefined = $state();
  // Compact the pinned video past 160px and expand it again only near the top, so the layout change can't flicker.
  let mediaCompact = $state(false);
  $effect(() => { if (pageScrollY > 160) mediaCompact = true; else if (pageScrollY < 40) mediaCompact = false; });

  // The Run page can sit in the window or inside a scrolling dialog, so follow
  // whichever ancestor actually scrolls.
  $effect(() => {
    const shell = runShell;
    if (!shell || typeof window === 'undefined') return;
    let scroller: HTMLElement | null = shell.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const target: HTMLElement | Window = scroller ?? window;
    const read = () => { pageScrollY = target === window ? window.scrollY : (target as HTMLElement).scrollTop; };
    read();
    target.addEventListener('scroll', read, { passive: true });
    return () => target.removeEventListener('scroll', read);
  });
  // Each step's console and network lines: the evidence panels read them, and hand them over here once the Run has ended.
  let stepLogRecords = $state.raw<{ runId: string; console: readonly BrowserDebuggerRecord[]; network: readonly BrowserDebuggerRecord[] } | null>(null);
  let summaryRecording = $derived(terminal && recording?.runId === run?.id ? recording : null);
  let strictTruth = $derived(page.capturedPlan !== undefined);
  let planSteps = $derived(page.capturedPlan === false ? undefined : test?.steps);
  let steps = $derived(projectTranscript(events, test?.steps, page.stepPresentations ?? []));
  $effect(() => {
    for (const step of steps) {
      const attempt = step.attempts.at(-1);
      if (attempt && (['STARTED', 'FAILED', 'ERROR'].includes(attempt.outcome ?? '') || attempt.activities.some(candidate => candidate.kind === 'assertion' && candidate.outcome === 'FAILED'))) latchedOpen.add(step.stepId);
    }
  });
  let progress = $derived.by(() => {
    const counted = steps.filter(step => step.enabled || step.attempts.length > 0);
    let settled = 0, issue = false, current = 0;
    counted.forEach((step, index) => {
      const outcome = step.attempts.at(-1)?.outcome;
      if (outcome === 'PASSED' || outcome === 'FAILED' || outcome === 'ERROR' || outcome === 'CANCELLED' || outcome === 'SKIPPED') settled += 1;
      if (outcome === 'FAILED' || outcome === 'ERROR') issue = true;
      if (outcome === 'STARTED') current = step.position;
    });
    const total = counted.length;
    const known = page.capturedPlan !== false || terminal;
    return { total, settled, current, issue, known, percent: total ? Math.round(settled * 100 / total) : 0 };
  });
  let progressLabel = $derived(!run ? '' : terminal ? `${progress.settled} of ${progress.total} steps settled · ${run.status}`
    : progress.current ? `Step ${progress.current}${progress.known ? ` of ${progress.total}` : ''} running · ${progress.settled} settled`
    : `${progress.settled}${progress.known ? ` of ${progress.total}` : ''} steps settled · ${run.status}`);
  let notes = $derived(new Map((test?.steps ?? []).flatMap(step => step.note ? [[step.id, step.note] as const] : [])));
  let finalResult = $derived([...events].reverse().find(event => event.kind === 'result.final'));
  let mediaAttempt = $derived(strictTruth && terminal && finalResult ? (typeof finalResult.safePayload.effective_attempt === 'number' ? finalResult.safePayload.effective_attempt : null) : undefined);
  let recordingAvailability = $derived(strictTruth
    ? projectRecordingAvailability({ terminal, recordingFinalization: finalResult?.safePayload.recording_finalization, effectiveAttempt: mediaAttempt, planSteps: test?.steps ?? [], events })
    : (terminal ? { kind: 'playable' as const, attempt: undefined } : { kind: 'live' as const }));
  let resolvedNativeDevice = $derived<NativeRunDevice | null>(
    nativeDevice && 'viewport' in nativeDevice && nativeDevice.viewport
      ? nativeDevice as NativeRunDevice
      : projectNativeDevice(events, mediaAttempt),
  );
  let resolvedMediaKind = $derived<'browser' | 'native' | 'unknown'>(
    mediaKind === 'browser' || mediaKind === 'native' ? mediaKind
      : strictTruth ? projectRunMediaKind(events, mediaAttempt)
        : (projectRunMediaKind(events, mediaAttempt) === 'native' ? 'native' : 'browser'),
  );
  let liveViewReady = $derived(run ? (strictTruth ? projectRunActivity(run, events).liveViewReady : events.some(event => (event.kind === 'browser.state' || event.kind === 'device.state') && event.type === 'LIVE_VIEW_READY')) : false);
  let activeAttempt = $derived.by(() => {
    let max = 1;
    for (const event of events) {
      if ((event.attempt ?? 0) > max) max = event.attempt!;
    }
    return max;
  });
  let timeline = $derived(projectTimelineFromTranscript(steps));
  let mediaTimeline = $derived(terminal && typeof mediaAttempt === 'number' ? projectTimelineFromTranscript(steps, mediaAttempt) : timeline);
  let eventsById = $derived.by(() => {
    const map = new Map<string, (typeof events)[number]>();
    for (const event of events) {
      if (!map.has(event.eventId)) map.set(event.eventId, event);
    }
    return map;
  });
  let selectedId = $derived.by(() => {
    const chosen = selection.eventId ? eventsById.get(selection.eventId) : undefined;
    const latest = mediaTimeline.at(-1) ?? timeline.at(-1);
    if (!terminal && latest && chosen?.correlation.stepId !== latest.stepId) return latest.eventId;
    return chosen?.eventId ?? (terminal ? (timeline.find(step => step.outcome === 'FAILED' || step.outcome === 'ERROR') ?? timeline[0])?.eventId : latest?.eventId) ?? null;
  });
  let recordedViewport = $derived.by(() => {
    let attempt: number | null;
    if (mediaAttempt !== undefined) {
      attempt = mediaAttempt;
    } else {
      let max = 0;
      for (const candidate of events) {
        if ((candidate.attempt ?? 0) > max) max = candidate.attempt!;
      }
      attempt = max;
    }
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if ((!strictTruth || event.attempt === attempt) && event.kind === 'browser.state' && (!strictTruth || ['ALLOCATED', 'LIVE_VIEW_READY'].includes(event.type)) && Number.isInteger(event.safePayload.viewport_width) && Number.isInteger(event.safePayload.viewport_height)) {
        return { width: Number(event.safePayload.viewport_width), height: Number(event.safePayload.viewport_height) };
      }
    }
    return null;
  });
  let selectedEvent = $derived(selectedId ? eventsById.get(selectedId) : undefined);
  let mediaSelection = $derived(terminal && typeof mediaAttempt === 'number' && selectedEvent?.attempt !== mediaAttempt ? undefined : selectedEvent);
  let result = $derived(resultSummary(events, strictTruth ? steps.filter(step => step.attempts.length > 0) : steps, strictTruth));
  let outcomeSummaryText = $derived.by(() => {
    if (!run || run.status !== 'ERROR') return null;
    const rawSummary = finalResult?.safePayload.result_summary;
    if (typeof rawSummary === 'string' && rawSummary.trim()) return rawSummary.trim();
    const errEvent = [...events].reverse().find(e => e.error?.message);
    if (errEvent?.error?.message) return errEvent.error.message;
    const fromRun = displayRunOutcomeSummary(run);
    return fromRun && !/^all .*steps passed/i.test(fromRun) ? fromRun : null;
  });
  let failureCodeText = $derived.by(() => {
    if (!run || run.status !== 'ERROR') return null;
    const code = finalResult?.safePayload.runtime_failure_code;
    if (typeof code === 'string' && code.trim()) return code.trim();
    const errEvent = [...events].reverse().find(e => e.error?.code);
    return errEvent?.error?.code ?? null;
  });
  let projectedDuration = $derived(strictTruth ? finalDuration(events, run?.status) : finalDuration(events));
  let duration = $derived(!terminal && liveElapsedMs !== undefined ? liveElapsedMs : projectedDuration);
  let tokenTotals = $derived.by(() => {
    let input = 0;
    let output = 0;
    for (const step of steps) {
      for (const candidate of step.attempts) {
        for (const item of candidate.activities) {
          if (item.substep.tokens) {
            input += item.substep.tokens.input;
            output += item.substep.tokens.output;
          }
        }
      }
    }
    return { input, output };
  });
  let fallbackMetrics = $derived.by<readonly RunMetric[]>(() => {
    const items: RunMetric[] = [];
    if (duration !== null) items.push({ label: 'Duration', value: formatDuration(duration) });
    if (terminal && (result.passedSteps !== null || result.failedSteps !== null || result.errorSteps !== null)) {
      const passed = result.passedSteps ?? 0;
      const issuesCount = (result.failedSteps ?? 0) + (result.errorSteps ?? 0);
      items.push({ label: 'Steps', value: issuesCount > 0 ? `${passed} passed · ${issuesCount} failed` : `${passed} passed` });
    } else if (progress.total > 0) {
      items.push({ label: 'Steps', value: `${progress.settled}${progress.known ? ` of ${progress.total}` : ''} settled` });
    }
    const vp = recordedViewport ?? resolvedNativeDevice?.viewport ?? null;
    if (vp) items.push({ label: 'Viewport', value: `${vp.width} × ${vp.height}` });
    if (tokenTotals.input + tokenTotals.output > 0) {
      items.push({
        label: 'Model tokens',
        value: `${(tokenTotals.input + tokenTotals.output).toLocaleString()} (${tokenTotals.input.toLocaleString()} in / ${tokenTotals.output.toLocaleString()} out)`,
      });
    }
    if (activeAttempt > 1) items.push({ label: 'Attempts', value: String(activeAttempt) });
    return items;
  });
  const select = (eventId: string) => { selection = { eventId, seekVersion: selection.seekVersion + 1 }; };
  const follow = (eventId: string) => { selection = { ...selection, eventId }; };
  // After the run, the step the replay is on stands out in the transcript and fills as it plays.
  // It starts with the first Play and stays while paused. Live keeps the plain selection.
  // The playing step is the selected one: the replay moves the selection as it plays.
  let playhead = $state({ playing: false, positionMs: 0, durationMs: 0 });
  let replayStartedFor = $state<string | null>(null);
  const receivePlayhead = (value: typeof playhead) => { playhead = value; if (value.playing && run) replayStartedFor = run.id; };
  // The selected attempt's span on the replay clock: to its own end, else the next attempt's start, else the clock's end.
  // An earlier attempt of a retried step keeps its own span.
  let attemptStarts = $derived(steps.flatMap(step => step.attempts.flatMap(attempt => attempt.replayOffsetMs === null ? [] : [attempt.replayOffsetMs])).sort((a, b) => a - b));
  let playingSpan = $derived.by(() => {
    if (!terminal || replayStartedFor !== run?.id) return null;
    const step = steps.find(candidate => candidate.stepId === selectedEvent?.correlation.stepId);
    const attempt = step?.attempts.find(candidate => candidate.startedEventId === selectedId || candidate.stepEventId === selectedId || candidate.activities.some(activity => activity.eventId === selectedId)) ?? step?.attempts.at(-1);
    if (!step || !attempt || attempt.replayOffsetMs === null) return null;
    const start = attempt.replayOffsetMs;
    return { stepId: step.stepId, start, end: attempt.completedReplayOffsetMs ?? attemptStarts.find(offset => offset > start) ?? null };
  });
  let playingProgress = $derived.by(() => {
    if (!playingSpan) return 0;
    const span = (playingSpan.end ?? playhead.durationMs) - playingSpan.start;
    return span > 0 ? Math.max(0, Math.min(1, (playhead.positionMs - playingSpan.start) / span)) : 1;
  });
  let playingStepId = $derived(playingSpan?.stepId ?? null);
  let replayPlaying = $derived(playhead.playing);
  // While it plays, the transcript keeps that step in view. A person reading the transcript wins: no move while
  // the pointer is on a step, while a step has keyboard focus, or for 4 s after they scroll it. Then it comes back.
  let transcriptPane = $state<HTMLElement>();
  let keyboardFocus = $state(false);
  let scrollHeld = $state(false);
  let held = $derived(hoveredStepId !== null || keyboardFocus || scrollHeld);
  const scrollKeys = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);
  // Only a person's wheel, touch, pointer or scroll key counts, on the transcript or on what scrolls it.
  $effect(() => {
    const pane = transcriptPane;
    if (!pane) return;
    let release: ReturnType<typeof setTimeout> | undefined;
    const onInput = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || !(pane.contains(target) || target.contains(pane))) return;
      if (event instanceof KeyboardEvent && !scrollKeys.has(event.key)) return;
      scrollHeld = true;
      clearTimeout(release);
      release = setTimeout(() => { scrollHeld = false; }, 4_000);
    };
    const kinds = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const kind of kinds) window.addEventListener(kind, onInput, { capture: true, passive: true });
    return () => { for (const kind of kinds) window.removeEventListener(kind, onInput, { capture: true }); clearTimeout(release); };
  });
  $effect(() => {
    const pane = transcriptPane, stepId = playingStepId;
    if (!pane || !stepId || !replayPlaying || held) return;
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches) return;
    const scrollContainer = pane.closest<HTMLElement>('.run-split__pane') ?? pane;
    if (scrollContainer.scrollHeight <= scrollContainer.clientHeight) return;
    const escapedStepId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(stepId) : stepId.replace(/["\\]/g, '\\$&');
    const row = pane.querySelector<HTMLElement>(`[data-step-id="${escapedStepId}"]`);
    if (!row) return;
    const containerRect = scrollContainer.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top >= containerRect.top && rowRect.bottom <= containerRect.bottom) return;
    const targetTop = scrollContainer.scrollTop + (rowRect.top - containerRect.top) - Math.max(0, (scrollContainer.clientHeight - rowRect.height) / 2);
    scrollContainer.scrollTo?.({ top: Math.max(0, targetTop), behavior: quietMotion() ? 'auto' : 'smooth' });
  });
  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    themeChoice = next;
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem(themeStorageKey, next);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'light' ? '#f2efe9' : '#0b0b0e');
  }
  async function cancel() {
    if (!run || isCancelling || !onCancel || historyOnly || awaitingFinalResult || isCancellationRequested) return;
    if (externalCancelling !== undefined) { await onCancel(); return; }
    cancelling = true; cancelFailure = null;
    try { await onCancel?.(); if (active) onRefresh(); }
    catch (error) { if (active) cancelFailure = error instanceof Error ? error.message : 'Run cancellation failed.'; }
    finally { if (active) cancelling = false; }
  }
  async function rerun() {
    if (!run || !terminal || isRerunning || !onRerun || test?.enabled === false || historyOnly || rerunDisabled) return;
    if (externalRerunning !== undefined) { await onRerun(); return; }
    rerunning = true; rerunFailure = null;
    try { await onRerun(); }
    catch { if (active) rerunFailure = 'Could not create a new Run. Try again.'; }
    finally { if (active) rerunning = false; }
  }
</script>


<RunOverlay title={test?.name ? `${test.name} · Run` : 'Test Run'} onClose={onClose} {topBar}>
{#if page.kind === 'loading'}
  <main class="callback-page"><p role="status">Loading Run transcript…</p></main>
{:else if page.kind === 'error'}
  <main class="callback-page callback-page--diagnostic">
    <RunDiagnosticNotice
      tone="error"
      code={page.forbidden ? 'FORBIDDEN' : 'RUN_UNAVAILABLE'}
      title={page.forbidden ? 'Run access denied' : 'Run unavailable'}
      headingLevel={1}
      detail={page.message}
      actionLabel="Try again"
      onAction={onRefresh}
      secondaryLabel="Close"
      onSecondary={onClose}
    />
  </main>
{:else if run}
  <div class="run-shell" bind:this={runShell} data-renderer="svelte" class:pins-media={hasRecording || !terminal} class:is-scrolled={mediaCompact}>
    <header class="run-header">
      <div class="run-header__identity"><span class="run-status-dot run-status-dot--{exploration ? (exploration.active ? 'running' : 'ready') : run.status.toLowerCase()}" aria-hidden="true"></span><div><div class="run-title-row"><h1 id="run-title">{test?.name ?? 'Test Run'}</h1>{#if !exploration}<RunTitleMenu url={shareUrl} {onRunAssistant} />{/if}</div><p>{formatDate(run.resolvedAt)}</p>{#if details}<div class="run-provenance">{@render details()}</div>{/if}</div></div>
      <div class="run-header__actions">
        <!-- Rerun and Stop Test are the rightmost header controls.
             Passed, Failed, and Error sit to the left of the elapsed time.
             Ready, Syncing, and Reconnecting keep a quiet status. A healthy Live run does not.
             While the run is in progress the elapsed time is green and blinks on its own. No dot beside it.
             The header does not show a RUNNING badge. -->
        {#if page.connection === 'reconnecting' || page.connection === 'refreshing' || (!terminal && run.status === 'READY')}
        <div class="run-header__execution">
          <span class="run-connection run-connection--{page.connection}" role="status"><i aria-hidden="true"></i>{page.connection === 'reconnecting' ? 'Reconnecting' : page.connection === 'refreshing' ? 'Syncing' : 'Ready'}</span>
        </div>
        {/if}
        {#if exploration}<strong class="run-badge run-badge--ready" role="status">{exploration.label}</strong>{:else if run.status !== 'RUNNING'}<strong class="run-badge run-badge--{run.status.toLowerCase()}">{run.status}</strong>{/if}{#if review}{@render review()}{/if}{#if !exploration || steps.length > 0}<strong class="run-header__duration" class:run-header__duration--live={!terminal && exploration?.active !== false && run.status !== 'READY' && run.status !== 'QUEUED' && !awaitingFinalResult && !historyOnly}>{formatDuration(duration)}</strong>{/if}<span class="run-header__mobile-date" aria-hidden="true">{formatCompactDate(run.resolvedAt)}</span>
        {#if terminal}<button class="run-header-cta run-rerun" title={rerunDisabledTitle ?? (test?.enabled === false ? 'Enable this Test to rerun it' : 'Run the latest saved Test again')} onclick={rerun} disabled={historyOnly || isRerunning || rerunDisabled || !onRerun || test?.enabled === false} aria-describedby={activeRerunError ? 'run-rerun-error' : undefined}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></svg><span class="run-rerun__label" aria-live="polite">{isRerunning ? 'Starting…' : 'Rerun'}</span></button>
        {:else if run.status !== 'READY' && !exploration}<button class="run-header-cta run-stop" onclick={cancel} disabled={historyOnly || awaitingFinalResult || isCancelling || !onCancel || isCancellationRequested} aria-describedby={activeCancelError ? 'run-cancel-error' : undefined}><span aria-hidden="true">■</span><span aria-live="polite">{awaitingFinalResult ? (nativeDevice ? 'Device unavailable' : 'Browser stopped') : isCancelling || isCancellationRequested ? (run.status === 'QUEUED' ? 'Cancelling…' : 'Stopping…') : run.status === 'QUEUED' ? 'Cancel queued Run' : 'Stop Test'}</span></button>{/if}
      </div>
    </header>
    {#if activeCancelError}<div id="run-cancel-error" class="run-cancel-error" role="alert">{activeCancelError}</div>{/if}
    {#if activeRerunError}<div id="run-rerun-error" class="run-cancel-error" role="alert">{activeRerunError}{#if rerunErrorExtra} {@render rerunErrorExtra()}{/if}</div>{/if}
    {#if page.warning}<div class="run-connection-warning" role="status">{page.warning}</div>{/if}
    {#if warningBanner}{@render warningBanner()}{/if}
    <main class="run-workbench" aria-labelledby="run-title">
      <RunSplit label={resolvedMediaKind === 'browser' ? 'Resize transcript and browser columns' : 'Resize transcript and media columns'} initial={45} minimum={25} maximum={65}>
      {#snippet first()}
      <section class="run-transcript-pane" aria-label="Trusted Run transcript" bind:this={transcriptPane} onfocusin={event => { keyboardFocus = event.target instanceof Element && event.target.matches(':focus-visible'); }} onfocusout={() => { keyboardFocus = false; }}>
        <div class="run-transcript-heading">
          <strong>{exploration ? 'Exploration steps' : 'Execution Transcript'}</strong><span>{page.capturedPlan === true ? `${test?.steps.length ?? steps.length} captured steps` : page.capturedPlan === false ? `${steps.length} recorded steps` : `${steps.length} steps`}</span>{#if !exploration || steps.length > 0}<span class="run-transcript-heading__time">{formatDuration(duration)}</span>{/if}
        </div>
        {#if strictTruth && progress.total > 0}<div class="run-progress" class:is-live={!terminal} class:is-indeterminate={!progress.known} class:is-passed={terminal && run.status === 'PASSED'} class:is-issue={progress.issue || (terminal && run.status !== 'PASSED')}>
          <div class="run-progress__track" role="progressbar" aria-label="Run step progress" aria-valuemin={progress.known ? 0 : undefined} aria-valuemax={progress.known ? progress.total : undefined} aria-valuenow={progress.known ? progress.settled : undefined} aria-valuetext={progressLabel}><span class="run-progress__fill" style:width="{progress.percent}%"></span></div>
          <span class="run-progress__label" aria-live="polite">{progressLabel}</span>
        </div>{/if}
        {#if page.capturedPlan === false}<p class="run-connection-warning">Captured plan unavailable. Showing recorded steps.</p>{/if}
        {#if steps.length === 0}<div class="run-empty"><h2>{exploration ? (exploration.active ? 'Waiting for the first step' : 'No steps recorded') : terminal ? 'No journey steps recorded' : 'Waiting for journey steps'}</h2><p>{exploration ? (exploration.active ? 'Each thing QA.army tries on the website appears here.' : 'The browser closed before QA.army could try anything.') : terminal ? 'This Run ended without a recorded step result. Its final status is shown below.' : 'The trusted transcript will appear when execution starts.'}</p></div>{/if}
        {#if run.handoff && run.handoff.mode !== 'NONE'}
          {@const handoff = run.handoff}
          {@const outputEntries = Object.entries(handoff.verifiedOutputs ?? {})}
          <section class="run-handoff-banner" class:is-blocked={handoff.mode === 'BLOCKED'} aria-label="Step handoff provenance" role={handoff.mode === 'BLOCKED' ? 'alert' : undefined}>
            <div class="run-handoff-banner__head">
              <strong>{handoff.mode === 'BLOCKED' ? (handoff.blockedCode ?? 'Prerequisite check stopped') : handoff.mode === 'REUSED_EXISTING_STATE' ? 'Reused verified target state' : 'Reused verified prefix'}</strong>
              <span class="run-handoff-banner__cleanup" class:is-failed={handoff.cleanupStatus === 'CLEANUP_FAILED'}>Cleanup: {handoff.cleanupStatus}</span>
            </div>
            <p class="run-handoff-banner__summary">
              {#if handoff.mode === 'BLOCKED'}
                {handoff.statusMessage}
              {:else if handoff.mode === 'REUSED_EXISTING_STATE'}
                Reused existing verified state on target. Continued with {test?.name ?? 'this Test'}.
              {:else if handoff.sourceTestName}
                Used {#if sourceTestHref && handoff.sourceTestId}<a href={sourceTestHref(handoff.sourceTestId)} onclick={onNavigateLink}>{handoff.sourceTestName}</a>{:else}{handoff.sourceTestName}{/if}{#if handoff.includedStepRange}, Steps {handoff.includedStepRange.start}–{handoff.includedStepRange.end}{/if}. Continued with {test?.name ?? 'this Test'}.
              {:else}
                {handoff.statusMessage}
              {/if}
            </p>
            <div class="run-handoff-banner__chips">
              {#if handoff.omittedStepCount > 0}<span>Omitted {handoff.omittedStepCount} trailing source {handoff.omittedStepCount === 1 ? 'step' : 'steps'}</span>{/if}
              {#each outputEntries as [key, value] (key)}<span>Verified {key}={value}</span>{/each}
              <span>Hermes calls: {handoff.telemetry.hermesCalls}</span>
              <span>e2e cache hits: {handoff.telemetry.e2eCacheHits}</span>
              <span>Live assertions: {handoff.telemetry.freshAssertionsExecuted}</span>
            </div>
            {#if handoff.cleanupError}<p class="run-handoff-banner__error">{handoff.cleanupError}</p>{/if}
          </section>
        {/if}
        {#if run.journey}<details class="journey-details">
          <summary>Journey sources and identities</summary>
          <p>{run.journey.goal}</p><p>Source steps describe existing Tests. Each Run checks the behavior again.</p>
          <ul>{#each run.journey.sources as source (source.fragment_id)}<li>{#if sourceTestHref}<a href={sourceTestHref(source.test_id)} onclick={onNavigateLink}>Source Test · version {source.test_version}</a>{:else}Source Test · version {source.test_version}{/if} · {source.primitive}</li>{/each}</ul>
          {#each run.journey.bindings as binding (binding.name)}<fieldset><legend>Observe {binding.name}</legend><p>Step {binding.source_position + 1}: {binding.query}</p></fieldset>{/each}
          {#each run.journey.binding_checks as check (check)}<fieldset><legend>Verify {check.binding}</legend><p>Step {check.position + 1}: {check.query}</p></fieldset>{/each}
          {#if run.journey.unresolved_prerequisites.length}<div role="alert"><strong>Resolve before running</strong><ul>{#each prerequisites as prerequisite (prerequisite)}<li>{prerequisite.message}</li>{/each}</ul></div>{/if}
          <details><summary>How steps connect</summary><ol>{#each run.journey.steps as journeyStep (journeyStep.position)}<li>{journeyStep.inferred_connection ?? 'Adapted from the cited source step.'}</li>{/each}</ol></details>
        </details>{/if}
        <ol class="transcript-steps">
          {#each steps as step (step.stepId)}
            {@const attempt = step.attempts.at(-1)}
            {@const assertionFailed = attempt?.activities.some(candidate => candidate.kind === 'assertion' && candidate.outcome === 'FAILED')}
            {@const outcome = attempt?.outcome && attempt.outcome !== 'STARTED' ? attempt.outcome : assertionFailed ? 'FAILED' : attempt?.outcome ?? (strictTruth ? 'Waiting' : step.enabled ? 'Waiting' : 'SKIPPED')}
            {@const isExpanded = stepOpen(step)}
            {@const engaged = hoveredStepId === step.stepId || focusedStepId === step.stepId}
            {@const actionReveal = engaged ? (quietMotion() ? 'full' : 'type') : 'icon'}
            {@const outcomeLabel = attempt?.outcome === 'SKIPPED' && attempt.presentation?.disposition === 'UNREACHED' ? 'UNEXECUTED'
              : attempt?.outcome === 'SKIPPED' && attempt.presentation?.disposition === 'DISABLED' ? 'DISABLED'
              : !step.enabled && !attempt ? (strictTruth ? 'DISABLED (CAPTURED PLAN)' : 'DISABLED (EDITOR)')
              : exploration && outcome === 'PASSED' ? 'DONE'
              : exploration && outcome === 'SKIPPED' ? 'NOT COMPLETED'
              : outcome === 'STARTED' ? (awaitingFinalResult || terminal ? 'RESULT PENDING' : 'RUNNING')
              : outcome === 'Waiting' ? (terminal ? (strictTruth ? 'RESULT NOT REPORTED' : 'UNEXECUTED') : run.status === 'READY' ? 'READY' : 'QUEUED') : outcome}
            <li class={step.stepId === selectedEvent?.correlation.stepId ? 'is-selected' : ''} class:is-playing={step.stepId === playingStepId} style:--step-progress={step.stepId === playingStepId ? `${playingProgress * 100}%` : undefined} aria-current={step.stepId === playingStepId ? 'step' : undefined} data-step-id={step.stepId} onmouseenter={() => { hoveredStepId = step.stepId; }} onmouseleave={() => { if (hoveredStepId === step.stepId) hoveredStepId = null; }}>
              <div class="transcript-step-row">
                <!-- A step with a place on the replay takes the video there too, as its ▶ time does. -->
                <button class="transcript-step" aria-expanded={isExpanded} onclick={() => { expanded[step.stepId] = !isExpanded; if (attempt?.replayOffsetMs !== null && attempt?.replayOffsetMs !== undefined) select(attempt.startedEventId); }} onfocus={() => { focusedStepId = step.stepId; }} onblur={() => { if (focusedStepId === step.stepId) focusedStepId = null; }}>
                  <span class="transcript-step__number">{step.position}</span>
                  <span class="transcript-step__content"><StepKindBadge type={step.stepType} reveal={actionReveal} /><span class="transcript-step__title" class:is-pending={outcome === 'Waiting' || outcome === 'SKIPPED'}>{step.title}</span>{#if notes.get(step.stepId)}<span class="step-note">{notes.get(step.stepId)}</span>{/if}{#if strictTruth && page.capturedPlan && !step.capturedPlan}<small>Recorded step outside captured plan</small>{/if}{#if reviewedRows?.has(step.position)}<span class="step-reviewed" title="The review looked at this step">Reviewed</span>{/if}</span>
                  <!-- Passed, failed, error, unexecuted, and queued are the square only. The word stays for assistive tech. -->
                  <span class="step-outcome step-outcome--{outcomeLabel === 'RESULT PENDING' ? 'pending' : outcome.toLowerCase()}" class:step-outcome--mark={iconOnlyOutcome(outcome, outcomeLabel)}><OutcomeIcon outcome={outcomeLabel === 'UNEXECUTED' || outcomeLabel === 'RESULT PENDING' || outcome === 'Waiting' ? outcomeLabel : outcome} />{#if iconOnlyOutcome(outcome, outcomeLabel)}<span class="visually-hidden">{outcomeLabel}</span>{:else}{outcomeLabel}{/if}</span>
                </button>
                {#if attempt?.replayOffsetMs !== null && attempt?.replayOffsetMs !== undefined}<button class="transcript-step__seek" aria-label="Go to {formatDuration(attempt.replayOffsetMs)}" onclick={() => select(attempt.startedEventId)}>▶ {formatDuration(attempt.replayOffsetMs)}</button>{/if}
              </div>
              {#if isExpanded}<div class="transcript-attempts">
                {#if step.attempts.length === 0}<section class="transcript-attempt" aria-label={`Step ${step.position} ${step.enabled ? (terminal ? (strictTruth ? "result not reported" : "unexecuted") : "waiting") : "disabled"}`}><p>{!step.enabled ? (strictTruth ? 'Disabled in the captured Run plan. No execution result reported.' : 'Disabled in the Test editor') : terminal ? (strictTruth ? 'No execution result was reported for this captured step.' : 'This step was not executed.') : 'Waiting…'}</p></section>{/if}
                {#each step.attempts as candidate (candidate.attempt)}
                  <section class="transcript-attempt" aria-label="Attempt {candidate.attempt}">
                    <div class="attempt-divider"><span>Attempt {candidate.attempt}</span><span>{candidate.activities.length} {candidate.activities.length === 1 ? 'substep' : 'substeps'} · {candidate.presentation?.disposition === 'UNREACHED' ? 'Unexecuted · recorded SKIPPED' : candidate.presentation?.disposition === 'DISABLED' ? 'Disabled · recorded SKIPPED' : candidate.outcome === 'STARTED' ? (awaitingFinalResult || terminal || candidate !== attempt ? 'Result not recorded' : 'Running') : exploration && candidate.outcome === 'PASSED' ? 'Done' : exploration && candidate.outcome === 'SKIPPED' ? 'Not completed' : candidate.outcome ?? 'Pending'}</span></div>
                    <ul>{#each candidate.activities as activity (activity.id)}{@const row = substepRow(activity.substep, activity.outcome)}<li><button class={activity.eventId === selectedId ? 'is-selected' : ''} onclick={() => select(activity.eventId)}>
                      <span class="activity-branch" aria-hidden="true"></span><span>{#if row.decision}<span class="substep-mark"><SubstepOutcomeIcon outcome={row.decision === 'allowed' ? 'PASSED' : 'QUEUED'} /><span class="visually-hidden">{row.decision}</span></span>{:else if activity.substep.hitl}<span class="substep-mark"><SubstepOutcomeIcon outcome={activity.substep.hitl.outcome === 'answered' ? 'PASSED' : 'QUEUED'} /><span class="visually-hidden">{hitlText(activity.substep.hitl, terminal)}</span></span>{:else if row.outcome}<span class="substep-mark"><SubstepOutcomeIcon outcome={row.outcome} /><span class="visually-hidden">{row.outcome.toLowerCase()}</span></span>{:else if row.tag}<span class="substep-mark" aria-hidden="true"></span>{/if}{#if activity.substep.hitl}<span class="substep-tag substep-tag--human">human</span>{:else if activity.substep.memory}<span class="substep-tag">memory</span>{:else if row.tag}<span class="substep-tag">{row.tag}</span>{/if}{activity.label}{#if row.meta}<span class="substep-meta">{row.meta}</span>{/if}
                        {#if activity.reason}<span class="verification-detail"><span>Why: {activity.reason}</span></span>{/if}
                        {#if activity.substep.screenDiff}<span class="verification-detail"><span>Screen: {activity.substep.screenDiff}</span></span>{/if}
                        {#if activity.substep.memory || activity.substep.policy}{@const policy = activity.substep.policy}<span class="verification-detail">{#if activity.substep.memory}<span>Memory: {memoryText(activity.substep.memory)}</span>{/if}{#if policy}<span>{policy.from ? 'Switch' : 'Policy'}: {policyText(policy)}{#if policy.reason && !activity.reason?.includes(policy.reason)}{' · '}{policy.reason}{/if}</span>{/if}</span>{/if}
                        {#if activity.substep.hitl}{@const hitl = activity.substep.hitl}<span class="verification-detail substep-hitl"><span>Question: {hitl.ask}</span>{#if hitl.options}<span class="substep-hitl__choices">{#each hitl.options as choice (choice)}<span class="substep-tag">{choice}</span>{/each}</span>{/if}<span class="substep-hitl__state">{hitlText(hitl, terminal)}</span></span>{/if}
                        {#if activity.verification}<span class="verification-detail">
                          {#if activity.verification.journey}<span>{[...activity.verification.journey.captured.map(binding => `Observed ${binding.name}: ${String(binding.value)}`), ...activity.verification.journey.checked.map(binding => `Checked ${binding.name}: ${String(binding.value)}`)].join(' · ')}</span>{/if}
                          <span>Expected{activity.verification.inferred ? ' (inferred before execution)' : ''}: {activity.verification.expectation}</span>{#if activity.verification.observed}<span>Observed: {activity.verification.observed}</span>{/if}{#if activity.verification.judgedFrom}<span class="judged-from">{judgedFromText(activity.verification.judgedFrom)}</span>{/if}</span>{/if}
                      </span><small>{activity.replayOffsetMs === null ? '—' : formatDuration(activity.replayOffsetMs)}</small>
                    </button>{#if activity.substep.reasoning}<details class="substep-thinking" open={activity.outcome === 'FAILED' || activity.outcome === 'ERROR' || activity.outcome === null}><summary>Thinking</summary><p>{activity.substep.reasoning}</p></details>{/if}{#if activity.substep.tools}<details class="substep-lines substep-tools" open={activity.outcome === 'FAILED' || activity.outcome === 'ERROR'}><summary>{activity.substep.tools.length === 1 ? '1 tool call' : `${activity.substep.tools.length} tool calls`}</summary><pre>{activity.substep.tools.map(tool => `${tool.name}(${tool.args ?? ''})${tool.result ? `\n  → ${tool.result}` : ''}`).join('\n')}</pre></details>{/if}{#if activity.logCheck && logLinesText(activity.logCheck)}<details class="substep-lines"><summary>{logLinesText(activity.logCheck)}</summary><pre>{activity.logCheck.lines.join('\n')}</pre></details>{/if}</li>{/each}
                    {#if stepLogRecords?.runId === run.id}{@const logs = stepLogsOf(stepLogRecords, candidate.replayOffsetMs, candidate.completedReplayOffsetMs)}{#if logs}<li><details class="substep-lines step-logs" open={logs.lines.length > 0 && (candidate.outcome === 'FAILED' || candidate.outcome === 'ERROR')}><summary>Logs during this step · {logs.console} console · {logs.network} network{#if logs.lines.length && logs.lines.length < logs.console + logs.network}{' · '}{logs.lines.length} shown{/if}</summary>{#if logs.lines.length}<pre>{#each logs.lines as line, index (index)}<span class="step-logs__line" class:is-error={/^\S+ {2}(error|failed|[45]\d\d)\b/.test(line) || / {2}(failed|[45]\d\d)$/.test(line)} class:is-warn={/^\S+ {2}warn\b/.test(line)}>{line}</span>{/each}</pre>{:else}<p>No errors, warnings or failed requests.</p>{/if}</details></li>{/if}{/if}
                    {#if candidate.outcome === 'STARTED'}{@const activePhase = [...candidate.activities].reverse().map(item => liveActivityLabel(item.substep.liveActivity)).find(Boolean) ?? 'Waiting…'}<li class="transcript-waiting"><span aria-hidden="true"></span><em>{activePhase}</em></li>{/if}</ul>
                  </section>
                {/each}
              </div>{/if}
            </li>
          {/each}
        </ol>
      <div class="run-summary-pane">
        {#if exploration}
        {#if steps.length > 0}<section class="run-exploration" aria-label="Exploration status">
          <strong>{exploration.label}</strong><p>{exploration.detail}</p>
        </section>{/if}
        {#if themeControl}<div class="run-exploration__theme">{@render themeControl()}</div>{/if}
        {:else}
        <RunSummary {awaitingFinalResult} status={run.status} passedSteps={result.passedSteps} failedSteps={result.failedSteps} errorSteps={result.errorSteps} elapsedMs={duration} outcomeSummary={outcomeSummaryText} failureCode={failureCodeText}>
          {#snippet footer()}
          <div class="run-footer-actions">
            {#if themeControl}{@render themeControl()}{:else if themeToggle}<button class="theme-toggle" aria-label="Use {theme === 'light' ? 'dark' : 'light'} mode" title={theme === 'light' ? 'Use dark mode' : 'Use light mode'} onclick={toggleTheme}><svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9Z" /></svg></button>{/if}
            {#key run.id}<RunFeedback runs={client} runId={run.id} {terminal} />{/key}
          </div>
          {/snippet}
          {#if issues}<div class="run-issues">{@render issues()}</div>{/if}
          <RunScreenshots {planSteps} runs={client} runId={run.id} {events} {terminal} viewport={recordedViewport} />
          <section class="run-recording-download" aria-label="Video recording evidence">
            <strong>Video recording</strong>
            {#if !hasRecording}
              <p>{recordingNote ?? 'This run records screenshots and does not include a video.'}</p>
            {:else if summaryRecording?.url}
              <div class="run-recording-attachment">
                <span class="run-recording-attachment__file">
                  <span>{resolvedNativeDevice ? `${resolvedNativeDevice.platform === 'ios' ? 'iOS' : resolvedNativeDevice.platform === 'desktop' ? 'Desktop' : 'Android'} recording` : resolvedMediaKind === 'browser' ? 'Full-Chrome recording' : 'Run recording'}</span>
                  <small>{summaryRecording.mediaType === 'video/webm' ? 'WebM' : 'MP4'}</small>
                </span>
                <span class="run-evidence-actions">
                  <a href={summaryRecording.url} target="_blank" rel="noreferrer" aria-label="View Run video recording">View</a>
                  <a href={summaryRecording.url} download={`${run.id}-recording.${summaryRecording.mediaType === 'video/webm' ? 'webm' : 'mp4'}`} aria-label="Download Run video recording">Download</a>
                </span>
              </div>
            {:else}<p>{recordingNote ?? (historyOnly ? 'Recording viewing is unavailable in this environment.' : awaitingFinalResult ? 'The final Run result and recording are not confirmed.' : !terminal ? (strictTruth ? 'Available after the Run finishes.' : 'Follow this Run in the browser view.') : recordingAvailability.kind === 'omitted' || recordingAvailability.kind === 'failed' || recordingAvailability.kind === 'missing_attempt' ? recordingAvailability.message : summaryRecording?.error ? 'Recording unavailable. See Replay for details and retry.' : 'Loading verified recording…')}</p>{/if}
          </section>
          {#if summaryExtra}{@render summaryExtra()}{/if}
        </RunSummary>
        {/if}
      </div>
      </section>
      {/snippet}
      {#snippet second()}
      <RunSplit label={resolvedMediaKind === 'browser' ? 'Resize browser evidence and Screengraph' : 'Resize media and screenshots'} direction="horizontal" initial={55} minimum={30} maximum={85}>
      {#snippet first()}
      <section class="run-visual-pane" aria-label={resolvedMediaKind === 'browser' ? 'Browser Live View, recording replay, and evidence' : !hasRecording && terminal ? 'Screenshots' : 'Run Live View, recording replay, and evidence'}>
        {#if terminal && !hasRecording}
          <RunScreenshots {planSteps} runs={client} runId={run.id} {events} {terminal} viewport={recordedViewport} />
        {:else}
          <RunMedia mediaKind={resolvedMediaKind} nativeDevice={resolvedNativeDevice} attempt={activeAttempt} {cancellationRequested} recording={recordingAvailability} evidenceRevision={events.filter(event => event.kind === 'evidence.ready' && event.safePayload.evidence_kind === 'REPLAY').map(event => event.eventId).join(':')} runs={client} runId={run.id} {terminal} {awaitingFinalResult} {liveViewReady} {exploration} selectedOffsetMs={mediaSelection?.replayOffsetMs ?? initialSeekMs ?? null} selectedStepId={mediaSelection?.correlation.stepId ?? null} seekVersion={selection.seekVersion} timeline={mediaTimeline} totalSteps={page.capturedPlan !== false && test?.steps ? test.steps.filter(step => step.enabled).length : steps.filter(step => step.enabled).length} elapsedMs={duration} viewport={recordedViewport} onSelect={select} onPlayback={follow} onPlayhead={receivePlayhead} onRecording={receiveRecording} />
        {/if}
      </section>
      {/snippet}
      {#snippet second()}
      <section class="run-screengraph-pane" aria-label={resolvedMediaKind === 'browser' ? 'Diagnostic panels' : 'Run screenshots'}>
        {#if resolvedMediaKind !== 'browser' && strictTruth && !client.loadScreengraph}
          <RunScreenshots {planSteps} runs={client} runId={run.id} {events} {terminal} viewport={recordedViewport} title="Screenshots" graph selectedStepId={selectedEvent?.correlation.stepId ?? null} onSelect={select} />
        {:else}
          <RunEvidence runs={client} runId={run.id} {terminal} {awaitingFinalResult} {events} viewport={recordedViewport} {planSteps} selectedStepId={selectedEvent?.correlation.stepId ?? null} onSelect={select} {panels} suppliedMetrics={metrics} {fallbackMetrics} onDebuggerRecords={(runId, records) => { if (runId === run?.id && (stepLogRecords?.runId !== runId || stepLogRecords.console !== records.console || stepLogRecords.network !== records.network)) stepLogRecords = { runId, ...records }; }} />
        {/if}
      </section>
      {/snippet}
      </RunSplit>
      {/snippet}
      </RunSplit>
    </main>
  </div>
{/if}
{#if overlays}{@render overlays()}{/if}
</RunOverlay>
<style>
  .run-workbench { display: block; overflow: hidden; }
  .run-progress { --progress-fill: var(--muted); display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 8px 16px; border-bottom: 1px solid var(--line-soft); }
  .run-progress.is-live { --progress-fill: var(--run-progress); }
  .run-progress.is-passed { --progress-fill: var(--run-passed, #079447); }
  .run-progress.is-issue { --progress-fill: var(--run-failed, #c4372d); }
  .run-progress__track { flex: 1 1 120px; height: 6px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface); overflow: hidden; }
  .run-progress__fill { display: block; height: 100%; border-radius: 0; background: var(--progress-fill); transition: width .3s ease; }
  .run-progress__label { flex: none; font: 600 12px / 1.3 var(--font-mono); font-variant-numeric: tabular-nums; color: var(--text); }
  .run-progress.is-indeterminate .run-progress__fill { width: 30% !important; animation: run-progress-sweep 1.4s linear infinite; }
  @keyframes run-progress-sweep { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
  @media (prefers-reduced-motion: reduce) { .run-progress__fill { transition: none; } .run-progress.is-indeterminate .run-progress__fill { animation: none; width: 100% !important; opacity: .35; } }
  .run-transcript-pane, .run-visual-pane, .run-summary-pane, .run-screengraph-pane { min-width: 0; min-height: 0; height: 100%; border: 0; background: var(--surface-raised); }
  .run-transcript-pane { display: flex; flex-direction: column; height: auto; min-height: 100%; overflow: visible; }
  .run-summary-pane { display: flex; flex-direction: column; flex: 1 0 auto; height: auto; overflow: visible; }
  .run-summary-pane :global(.run-summary) { box-sizing: border-box; flex: 1; }
  .run-exploration { display: grid; gap: 4px; padding: 12px 16px; border-top: 1px solid var(--line-soft); }
  .run-exploration strong { font-size: 13px; }
  .run-exploration p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .run-exploration__theme { margin-top: auto; padding: 8px 16px; }
  .run-recording-download { display: flex; flex-direction: column; align-items: stretch; gap: 4px; padding: 12px 0; border-bottom: 1px solid var(--line-soft); }
  .run-recording-download > strong { font: 700 10.5px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; }
  .run-recording-download p { width: 100%; margin: 0; color: var(--muted); font-size: 11.5px; }
  .run-recording-attachment { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 28px; padding: 3px 8px; border: 1px solid var(--line-soft); background: var(--surface); }
  .run-recording-attachment__file { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .run-recording-attachment__file > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 12px var(--font-mono); }
  .run-recording-attachment__file small { color: var(--muted); font: 11px var(--font-mono); }
  .run-recording-attachment .run-evidence-actions { display: flex; align-items: center; gap: 12px; flex: 0 0 auto; }
  .run-recording-attachment .run-evidence-actions a { padding: 0; border: 0; background: transparent; color: var(--muted); font: 600 11px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; text-decoration: none; }
  .run-recording-attachment .run-evidence-actions a:hover { color: var(--text); }
  .run-recording-attachment .run-evidence-actions a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  @media (max-width: 900px) { .run-recording-attachment .run-evidence-actions a { min-height: 44px; display: inline-flex; align-items: center; } }
  .run-visual-pane { display: block; overflow: visible; }
  @media (max-width: 900px) {
    .run-workbench { overflow: visible; }
    .run-transcript-pane, .run-visual-pane, .run-summary-pane, .run-screengraph-pane { height: auto; }
    .run-workbench > :global(.run-split) > :global(.run-split__pane:last-child) { order: -1; }
    .run-screengraph-pane { border-top: 1px solid var(--line-soft); }
  }

  .run-title-row { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .run-provenance, .run-issues, .step-note { color: var(--muted); font: 11px/1.5 var(--font-mono); }
  .run-handoff-banner { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 10px 16px; border-bottom: 1px solid var(--line-soft); border-radius: 0; background: var(--surface); }
  .run-handoff-banner.is-blocked { border-left: 3px solid var(--run-failed, #c4372d); }
  .run-handoff-banner__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .run-handoff-banner__head strong { font: 700 11px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; color: var(--ink); }
  .run-handoff-banner__cleanup { padding: 2px 6px; border: 1px solid var(--line-soft); border-radius: 0; font: 600 10px var(--font-mono); letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
  .run-handoff-banner__cleanup.is-failed { border-color: var(--run-failed, #c4372d); color: var(--run-failed, #c4372d); }
  .run-handoff-banner__summary { margin: 0; font-size: 12px; line-height: 1.45; color: var(--text); }
  .run-handoff-banner__summary a { color: var(--ink); text-decoration: underline; }
  .run-handoff-banner__chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .run-handoff-banner__chips span { padding: 2px 6px; border: 1px solid var(--line-soft); border-radius: 0; background: var(--surface-raised); color: var(--muted); font: 11px/1.3 var(--font-mono); }
  .run-handoff-banner__error { margin: 0; color: var(--run-failed, #c4372d); font: 11px/1.4 var(--font-mono); }
  @media (max-width: 760px) { .run-handoff-banner { padding: 10px 14px; } }
  .run-provenance, .run-issues { margin-top: 6px; }
  .step-note { display: block; }
  .step-reviewed { margin-inline-start: 8px; padding: 0 6px; border: 1px solid var(--line-soft); color: var(--muted); font: 10px/1.6 var(--font-mono); text-transform: uppercase; letter-spacing: .04em; vertical-align: middle; }
  .run-footer-actions { display: flex; align-items: center; justify-content: flex-start; gap: 8px; width: max-content; }
  .theme-toggle { display: grid; place-items: center; width: 32px; min-height: 32px; padding: 4px; border: 0; background: transparent; color: var(--muted); box-shadow: none; }
  .theme-toggle:hover { color: var(--text); }
  @media (max-width: 900px) { .theme-toggle { width: 40px; min-height: 44px; } }

  .transcript-step__content { display: block; min-width: 0; line-height: 1.6; }
  .transcript-step__content :global(.step-kind-badge) { margin-inline-end: 6px; vertical-align: middle; }
  .transcript-step__content .transcript-step__title { vertical-align: middle; }
  .run-shell :global(button:focus-visible), .run-shell :global(a:focus-visible), .run-shell :global(summary:focus-visible) { outline: 2px solid var(--accent-strong); outline-offset: 3px; }
  .run-shell :global(button) { min-height: 32px; }
  @media (max-width: 760px) { .run-workbench { display: flex; flex-direction: column; } .run-visual-pane { order: -1; } .run-shell :global(button:not(.run-rerun):not(.run-title-menu__trigger):not(.run-stop)) { min-height: 44px; } }
</style>
