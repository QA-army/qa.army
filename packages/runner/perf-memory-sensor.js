// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { createHash } from "node:crypto";

export const MAX_BUGS_PER_RUN = 5;

export const DEFAULT_PERF_MEMORY_THRESHOLDS = Object.freeze({
  inpMs: 500,
  inpCriticalMs: 1200,
  totalBlockingTimeMs: 600,
  stepSettleMs: 4000,
  minBrowserInpForSettleMs: 100,
  minBrowserTbtForSettleMs: 150,
  jsHeapUsedMb: 250,
  jsHeapCriticalMb: 500,
  retainedHeapDeltaMb: 75,
  domNodes: 15000,
  clsScore: 0.25,
  baselineMultiplier: 2.5,
});

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function normalizeRoutePath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "/";
  try {
    const parsed = rawUrl.startsWith("http") ? new URL(rawUrl) : new URL(rawUrl, "https://qa.invalid");
    return (parsed.pathname || "/")
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, "/:uuid")
      .replace(/\/(?:prj|wsp|run|tst|bug|fix|prv)_[a-f0-9]{16,32}(?=\/|$)/gi, "/:id")
      .replace(/\/\d+(?=\/|$)/g, "/:num");
  } catch {
    return "/";
  }
}

export function computeBugFingerprint({ projectId, kind, observedUrlPath, signature }) {
  const input = `${projectId || "default"}::${kind}::${normalizeRoutePath(observedUrlPath)}::${String(signature || "unknown").slice(0, 240)}`;
  return createHash("sha256").update(input).digest("hex");
}

export function normalizeStepSignatureLabel(label) {
  return String(label || "")
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|mb|kb)\b/gi, ":dur")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export function computeLatencyBugFingerprint({ projectId, observedUrlPath, stepId, stepLabel, loafCulpritScript }) {
  const stepKey = String(stepId || "").trim() || normalizeStepSignatureLabel(stepLabel) || "step";
  const culprit = loafCulpritScript ? normalizeRoutePath(loafCulpritScript) : "main-thread";
  return computeBugFingerprint({
    projectId,
    kind: "LATENCY_REGRESSION",
    observedUrlPath,
    signature: `${stepKey}:latency:${culprit}`,
  });
}

const NOT_FOUND_EVIDENCE_RE =
  /\b(?:http\s*(?:404|410)|404\s*(?:not[_\s-]*found|error)?|410\s*gone|page\s+(?:doesn't|does\s+not)\s+exist|route\s+does\s+not\s+exist)\b/i;

export function isSelfInflictedNotFoundNavigation({ stepLabel, observed, networkLines = [], observedUrlPath }) {
  const match = /^Open\s+(https?:\/\/\S+)/i.exec(String(stepLabel || "").trim());
  if (!match) return false;
  let pathname = "/";
  try {
    pathname = new URL(match[1]).pathname || "/";
  } catch {
    return false;
  }
  if (pathname === "/" && (!observedUrlPath || observedUrlPath === "/")) return false;
  if (pathname === "/") return false;
  const combined = [String(observed || ""), ...(Array.isArray(networkLines) ? networkLines.map(String) : [])].join("\n");
  return NOT_FOUND_EVIDENCE_RE.test(combined);
}

export function filterBrowserPerfToActiveWindow(browserPerf, { beginPerfNow = 0, isLlmOrchestrated = false } = {}) {
  const events = Array.isArray(browserPerf?.events) ? browserPerf.events : [];
  const longTasks = Array.isArray(browserPerf?.longTasks) ? browserPerf.longTasks : [];
  const loafs = Array.isArray(browserPerf?.loafs) ? browserPerf.loafs : [];
  const shifts = Array.isArray(browserPerf?.shifts) ? browserPerf.shifts : [];
  const navEnd = Number(browserPerf?.navEnd || 0);
  if (!isLlmOrchestrated) {
    return { events, longTasks, loafs, shifts, navEnd };
  }
  const windows = [];
  if (navEnd > 0 && Number(beginPerfNow || 0) <= navEnd + 3000) {
    windows.push([0, navEnd + 3000]);
  }
  for (const e of events) {
    const start = Number(e?.startTime || 0);
    const dur = Math.max(Number(e?.duration || 0), 50);
    windows.push([Math.max(0, start - 50), start + dur + 1500]);
  }
  const inWindow = (ts) => {
    const t = Number(ts || 0);
    return windows.some(([lo, hi]) => t >= lo && t <= hi);
  };
  return {
    events,
    longTasks: longTasks.filter((l) => inWindow(l?.startTime)),
    loafs: loafs.filter((l) => Number(l?.firstUIEventTimestamp || 0) > 0 || inWindow(l?.startTime)),
    shifts,
    navEnd,
  };
}

function browserInitScript() {
  if (typeof window === "undefined" || window.__qaArmyPerfInstalled) return;
  window.__qaArmyPerfInstalled = true;
  const maxEntries = 200;
  const state = { events: [], longTasks: [], loafs: [], shifts: [] };
  const push = (arr, item) => {
    if (arr.length >= maxEntries) arr.shift();
    arr.push(item);
  };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration >= 16) {
          push(state.events, {
            name: e.name,
            duration: Number(e.duration || 0),
            processingStart: Number(e.processingStart || 0),
            processingEnd: Number(e.processingEnd || 0),
            startTime: Number(e.startTime || 0),
          });
        }
      }
    }).observe({ type: "event", buffered: false, durationThreshold: 16 });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        push(state.longTasks, { duration: Number(e.duration || 0), startTime: Number(e.startTime || 0) });
      }
    }).observe({ type: "longtask", buffered: false });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const scripts = Array.isArray(e.scripts) ? e.scripts : [];
        const culprit = scripts
          .map((s) => ({ url: String(s.sourceURL || ""), dur: Number(s.duration || 0) }))
          .sort((a, b) => b.dur - a.dur)[0];
        push(state.loafs, {
          duration: Number(e.duration || 0),
          blockingDuration: Number(e.blockingDuration || 0),
          startTime: Number(e.startTime || 0),
          firstUIEventTimestamp: Number(e.firstUIEventTimestamp || 0),
          culpritScript: culprit?.url || "",
        });
      }
    }).observe({ type: "long-animation-frame", buffered: false });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          push(state.shifts, { value: Number(e.value || 0) });
        }
      }
    }).observe({ type: "layout-shift", buffered: false });
  } catch {}
  window.__qaArmyDrainPerf = () => {
    let navEnd = 0;
    try {
      const nav = performance.getEntriesByType?.("navigation")?.[0];
      if (nav) {
        navEnd = Math.max(Number(nav.loadEventEnd || 0), Number(nav.domContentLoadedEventEnd || 0), Number(nav.responseEnd || 0));
      }
    } catch {}
    const out = {
      events: state.events.splice(0),
      longTasks: state.longTasks.splice(0),
      loafs: state.loafs.splice(0),
      shifts: state.shifts.splice(0),
      now: typeof performance !== "undefined" && typeof performance.now === "function" ? Number(performance.now()) : 0,
      navEnd,
    };
    return out;
  };
}

function metricsMap(raw) {
  const map = new Map();
  for (const m of raw?.metrics ?? []) {
    if (typeof m?.name === "string" && typeof m?.value === "number") map.set(m.name, m.value);
  }
  return map;
}

export function evaluateStepBugCandidates({
  projectId,
  stepId,
  stepSequence,
  stepLabel,
  status,
  observed,
  observedUrlPath,
  replayOffsetMs,
  screenshotEvidenceId,
  performance,
  memory,
  consoleErrors,
  http5xx,
  consoleLines,
  networkLines,
  baselineMedianInpMs,
  thresholds = DEFAULT_PERF_MEMORY_THRESHOLDS,
}) {
  const bugs = [];
  const t = { ...DEFAULT_PERF_MEMORY_THRESHOLDS, ...thresholds };
  const routePath = normalizeRoutePath(observedUrlPath || "/");
  const windowMs = typeof replayOffsetMs === "number"
    ? [Math.max(0, replayOffsetMs - 2000), replayOffsetMs + 4000]
    : undefined;
  const basePacket = {
    schemaVersion: "bug-evidence-packet.v1",
    ...(stepId ? { stepId } : {}),
    stepSequence,
    stepLabel: String(stepLabel || `Step ${stepSequence}`).slice(0, 300),
    observedUrlPath: routePath.slice(0, 512),
    ...(typeof replayOffsetMs === "number" ? { replayOffsetMs } : {}),
    ...(windowMs ? { replayWindowMs: windowMs } : {}),
    performance,
    memory,
    consoleLines: consoleLines.slice(0, 12).map((l) => String(l).slice(0, 512)),
    networkLines: networkLines.slice(0, 10).map((l) => String(l).slice(0, 512)),
    ...(screenshotEvidenceId ? { screenshotEvidenceId } : {}),
    videoEvidenceId: "replay",
  };

  if (status === "failed") {
    const selfInflicted404 = isSelfInflictedNotFoundNavigation({
      stepLabel,
      observed,
      networkLines,
      observedUrlPath: routePath,
    });
    bugs.push({
      ...basePacket,
      kind: "ASSERTION_FAILED",
      category: "FUNCTIONAL",
      severity: selfInflicted404 ? "P3" : "P0",
      title: selfInflicted404
        ? `Test configuration: ${String(stepLabel).slice(0, 120)} returned HTTP 404/410`.slice(0, 240)
        : `Step ${stepSequence} assertion failed: ${String(stepLabel).slice(0, 140)}`,
      summary: selfInflicted404
        ? `This Test navigated directly to an unverified start URL that returned HTTP 404/410. Update the Test's start URL rather than treating this as a product regression. (${String(observed || "").slice(0, 400)})`.slice(0, 2000)
        : String(observed || "Expected UI state did not match.").slice(0, 2000),
      fingerprint: computeBugFingerprint({
        projectId,
        kind: "ASSERTION_FAILED",
        observedUrlPath: routePath,
        signature: `${stepId || stepSequence}:${stepLabel}`,
      }),
    });
  }

  if (http5xx.length > 0) {
    const first = http5xx[0];
    bugs.push({
      ...basePacket,
      kind: "HTTP_5XX",
      category: "CONSOLE_5XX",
      severity: "P0",
      title: `HTTP ${first.status} on ${first.method} ${first.path}`.slice(0, 240),
      summary: `Step ${stepSequence} triggered ${http5xx.length} server error response(s), starting with ${first.method} ${first.path} -> ${first.status}.`.slice(0, 2000),
      fingerprint: computeBugFingerprint({
        projectId,
        kind: "HTTP_5XX",
        observedUrlPath: routePath,
        signature: `${first.method}:${normalizeRoutePath(first.path)}:${first.status}`,
      }),
    });
  }

  if (consoleErrors.length > 0) {
    const first = consoleErrors[0];
    const sigLine = String(first.text || "error").split("\n")[0].replace(/\b[0-9a-f]{8,}\b/gi, ":id").slice(0, 120);
    bugs.push({
      ...basePacket,
      kind: "UNCAUGHT_EXCEPTION",
      category: "CONSOLE_5XX",
      severity: first.isPageError ? "P0" : "P1",
      title: `Runtime error in Step ${stepSequence}: ${sigLine}`.slice(0, 240),
      summary: String(first.text || "").slice(0, 2000),
      fingerprint: computeBugFingerprint({
        projectId,
        kind: "UNCAUGHT_EXCEPTION",
        observedUrlPath: routePath,
        signature: sigLine,
      }),
    });
  }

  const inp = Number(performance?.inpMs ?? 0);
  const tbt = Number(performance?.totalBlockingTimeMs ?? 0);
  const settle = Number(performance?.stepSettleMs ?? 0);
  const inpBreach = inp > t.inpMs;
  const tbtBreach = tbt > t.totalBlockingTimeMs;
  const settleWithBrowserLatency =
    settle > t.stepSettleMs && (inp >= t.minBrowserInpForSettleMs || tbt >= t.minBrowserTbtForSettleMs);
  const baselineBreach =
    typeof baselineMedianInpMs === "number" && baselineMedianInpMs > 20 && inp > 0 && inp >= baselineMedianInpMs * t.baselineMultiplier;
  if (inpBreach || tbtBreach || settleWithBrowserLatency || baselineBreach) {
    const severe = inp > t.inpCriticalMs || tbt > 1500;
    const culprit = performance?.loafCulpritScript ? ` (${performance.loafCulpritScript})` : "";
    bugs.push({
      ...basePacket,
      kind: "LATENCY_REGRESSION",
      category: "LATENCY_CPU",
      severity: severe ? "P1" : "P2",
      title: `Latency / CPU stall on ${routePath}: ${String(stepLabel || `Step ${stepSequence}`).slice(0, 120)}${culprit}`.slice(0, 240),
      summary: `Interaction took ${Math.round(settle)}ms to settle (INP ${Math.round(inp)}ms, blocking ${Math.round(tbt)}ms).`.slice(0, 2000),
      fingerprint: computeLatencyBugFingerprint({
        projectId,
        observedUrlPath: routePath,
        stepId,
        stepLabel,
        loafCulpritScript: performance?.loafCulpritScript,
      }),
    });
  }

  const heapMb = Number(memory?.jsHeapUsedMb ?? 0);
  const heapDelta = Number(memory?.retainedHeapDeltaMb ?? 0);
  const domNodes = Number(memory?.domNodes ?? 0);
  if (heapMb > t.jsHeapUsedMb || heapDelta > t.retainedHeapDeltaMb || domNodes > t.domNodes) {
    const severe = heapMb > t.jsHeapCriticalMb || heapDelta > 150 || domNodes > 30000;
    bugs.push({
      ...basePacket,
      kind: "MEMORY_REGRESSION",
      category: "MEMORY",
      severity: severe ? "P1" : "P2",
      title: `Memory / DOM spike in Step ${stepSequence}: ${round2(heapMb)} MB heap (${heapDelta >= 0 ? "+" : ""}${round2(heapDelta)} MB), ${domNodes} DOM nodes`.slice(0, 240),
      summary: `Step ${stepSequence} retained ${round2(heapDelta)} MB JS heap (total ${round2(heapMb)} MB) with ${domNodes} live DOM nodes.`.slice(0, 2000),
      fingerprint: computeBugFingerprint({
        projectId,
        kind: "MEMORY_REGRESSION",
        observedUrlPath: routePath,
        signature: `${stepId || normalizeStepSignatureLabel(stepLabel)}:memory`,
      }),
    });
  }

  const cls = Number(performance?.clsScore ?? 0);
  if (cls > t.clsScore) {
    bugs.push({
      ...basePacket,
      kind: "LAYOUT_INSTABILITY",
      category: "LATENCY_CPU",
      severity: "P2",
      title: `Layout shift (CLS ${round2(cls)}) during Step ${stepSequence}`.slice(0, 240),
      summary: `Measured unexpected layout shift score of ${round2(cls)} (> ${t.clsScore}) during ${stepLabel}.`.slice(0, 2000),
      fingerprint: computeBugFingerprint({
        projectId,
        kind: "LAYOUT_INSTABILITY",
        observedUrlPath: routePath,
        signature: `${stepId || stepLabel}:cls`,
      }),
    });
  }

  return bugs;
}

export async function attachPerfMemorySensor({ context, getPage, redactText, safePathUrl, startedAtMs, projectId, thresholds }) {
  if (context?.addInitScript) {
    await context.addInitScript(browserInitScript).catch(() => {});
  }
  const cdpByPage = new WeakMap();
  const ensureCdp = async (page) => {
    if (!page || !context?.newCDPSession) return null;
    if (cdpByPage.has(page)) return cdpByPage.get(page);
    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable").catch(() => {});
      cdpByPage.set(page, cdp);
      return cdp;
    } catch {
      cdpByPage.set(page, null);
      return null;
    }
  };
  const readCdp = async (page) => {
    const cdp = await ensureCdp(page);
    if (!cdp) return null;
    try {
      return metricsMap(await cdp.send("Performance.getMetrics"));
    } catch {
      return null;
    }
  };
  const drainPage = async (page) => {
    if (!page?.evaluate) return { events: [], longTasks: [], loafs: [], shifts: [], now: 0, navEnd: 0 };
    try {
      await page.evaluate(browserInitScript);
      const drained = await page.evaluate(() => (typeof window.__qaArmyDrainPerf === "function" ? window.__qaArmyDrainPerf() : null));
      return drained || { events: [], longTasks: [], loafs: [], shifts: [], now: 0, navEnd: 0 };
    } catch {
      return { events: [], longTasks: [], loafs: [], shifts: [], now: 0, navEnd: 0 };
    }
  };

  let peakHeapMb = 0;
  const stepSnapshots = [];
  const bugCandidates = [];
  const seenFingerprints = new Set();

  return {
    async beginStep({ consoleCount = 0, networkCount = 0, consoleSeq, networkSeq } = {}) {
      const page = getPage?.();
      const drained = await drainPage(page);
      const startMetrics = await readCdp(page);
      return {
        startedAt: Date.now(),
        beginPerfNow: Number(drained?.now || 0),
        monotonicStartMs: Math.max(0, Date.now() - startedAtMs),
        consoleCount,
        networkCount,
        consoleSeq,
        networkSeq,
        startMetrics,
      };
    },

    async endActionWindow() {
      const page = getPage?.();
      const endedAt = Date.now();
      const endMetrics = await readCdp(page);
      const browserPerf = await drainPage(page);
      return { endedAt, endMetrics, browserPerf };
    },

    async endStep(beginState, {
      stepId,
      stepSequence,
      stepLabel,
      status,
      observed,
      observedUrl,
      replayOffsetMs,
      screenshotEvidenceId,
      consoleLogs = [],
      networkLogs = [],
      isProtectedAccount = false,
      baselineMedianInpMs,
      actionWindow,
      isLlmOrchestrated = false,
    }) {
      const page = getPage?.();
      const endMs = actionWindow?.endedAt ?? Date.now();
      const endMetrics = actionWindow ? actionWindow.endMetrics : await readCdp(page);
      const rawBrowserPerf = actionWindow ? actionWindow.browserPerf : await drainPage(page);
      const browserPerf = filterBrowserPerfToActiveWindow(rawBrowserPerf, {
        beginPerfNow: beginState?.beginPerfNow ?? 0,
        isLlmOrchestrated: Boolean(isLlmOrchestrated),
      });

      const startHeapBytes = beginState?.startMetrics?.get("JSHeapUsedSize");
      const endHeapBytes = endMetrics?.get("JSHeapUsedSize");
      const startNodes = beginState?.startMetrics?.get("Nodes");
      const endNodes = endMetrics?.get("Nodes");
      const endListeners = endMetrics?.get("JSEventListeners");
      const startLayout = beginState?.startMetrics?.get("LayoutDuration") ?? 0;
      const endLayout = endMetrics?.get("LayoutDuration") ?? startLayout;
      const startRecalc = beginState?.startMetrics?.get("RecalcStyleDuration") ?? 0;
      const endRecalc = endMetrics?.get("RecalcStyleDuration") ?? startRecalc;

      const jsHeapUsedMb = typeof endHeapBytes === "number" ? round2(endHeapBytes / (1024 * 1024)) : undefined;
      if (typeof jsHeapUsedMb === "number" && jsHeapUsedMb > peakHeapMb) peakHeapMb = jsHeapUsedMb;
      const retainedHeapDeltaMb =
        typeof endHeapBytes === "number" && typeof startHeapBytes === "number"
          ? round2((endHeapBytes - startHeapBytes) / (1024 * 1024))
          : undefined;

      const sliceEntries = (entries, seqCursor, countCursor) => {
        if (typeof seqCursor === "number" && entries.some((entry) => typeof entry?.sequence === "number")) {
          return entries.filter((entry) => typeof entry?.sequence === "number" && entry.sequence > seqCursor);
        }
        return entries.slice(countCursor ?? 0);
      };
      const stepConsole = sliceEntries(consoleLogs, beginState?.consoleSeq, beginState?.consoleCount);
      const stepNetwork = sliceEntries(networkLogs, beginState?.networkSeq, beginState?.networkCount);

      const consoleErrors = isProtectedAccount
        ? []
        : stepConsole
            .filter((entry) => entry?.payload?.level === "error")
            .map((entry) => ({
              text: redactText(`[${(entry.monotonicMs / 1000).toFixed(3)}s] ${entry.payload.source}: ${entry.payload.text}`),
              isPageError: entry?.payload?.source === "pageerror",
            }));

      const reqStartById = new Map();
      for (const entry of networkLogs) {
        if (entry?.kind === "network.request" && entry.requestId) {
          reqStartById.set(entry.requestId, entry.monotonicMs);
        }
      }
      const httpResponses = [];
      for (const entry of stepNetwork) {
        if (entry?.kind === "network.response") {
          const started = reqStartById.get(entry.requestId);
          const durationMs = typeof started === "number" ? Math.max(0, entry.monotonicMs - started) : 0;
          const cleanPath = isProtectedAccount ? "/protected" : normalizeRoutePath(safePathUrl(entry.payload?.url || ""));
          const method = String(entry.payload?.method || "GET");
          httpResponses.push({
            method,
            path: cleanPath,
            status: Number(entry.payload?.status || 0),
            durationMs: round2(durationMs),
            monotonicMs: entry.monotonicMs,
          });
        }
      }
      const http5xx = isProtectedAccount ? [] : httpResponses.filter((r) => r.status >= 500 && r.status <= 599);
      const slowest = [...httpResponses].sort((a, b) => b.durationMs - a.durationMs)[0];

      const inpMs = round2(
        browserPerf.events.reduce((max, e) => Math.max(max, Number(e.duration || 0)), 0),
      );
      const longTaskBlocking = browserPerf.longTasks.reduce((sum, l) => sum + Math.max(0, Number(l.duration || 0) - 50), 0);
      const loafBlocking = browserPerf.loafs.reduce((sum, l) => sum + Number(l.blockingDuration || 0), 0);
      const totalBlockingTimeMs = round2(Math.max(longTaskBlocking, loafBlocking));
      const topLoaf = [...browserPerf.loafs].sort((a, b) => b.blockingDuration - a.blockingDuration)[0];
      const loafCulpritScript = !isProtectedAccount && topLoaf?.culpritScript
        ? normalizeRoutePath(safePathUrl(topLoaf.culpritScript))
        : undefined;
      const clsScore = round2(browserPerf.shifts.reduce((sum, s) => sum + Number(s.value || 0), 0));
      const layoutThrashMs = round2(Math.max(0, (endLayout - startLayout + (endRecalc - startRecalc)) * 1000));
      const stepSettleMs = isLlmOrchestrated
        ? round2(Math.max(inpMs, totalBlockingTimeMs))
        : Math.max(0, endMs - (beginState?.startedAt ?? endMs));

      const performance = {
        inpMs,
        totalBlockingTimeMs,
        stepSettleMs: round2(stepSettleMs),
        ...(slowest ? { apiTtfbMs: slowest.durationMs, slowestRequest: { method: slowest.method, path: slowest.path, status: slowest.status, durationMs: slowest.durationMs } } : {}),
        ...(loafCulpritScript ? { loafCulpritScript } : {}),
        clsScore,
        ...(endMetrics ? { layoutThrashMs } : {}),
      };
      const memory = {
        ...(jsHeapUsedMb !== undefined ? { jsHeapUsedMb, peakHeapMb: round2(peakHeapMb) } : {}),
        ...(retainedHeapDeltaMb !== undefined ? { retainedHeapDeltaMb } : {}),
        ...(typeof endNodes === "number" ? { domNodes: Math.round(endNodes), ...(typeof startNodes === "number" ? { domNodesDelta: Math.round(endNodes - startNodes) } : {}) } : {}),
        ...(typeof endListeners === "number" ? { jsEventListeners: Math.round(endListeners) } : {}),
      };

      const consoleLines = [
        ...consoleErrors.map((e) => e.text),
        ...(loafCulpritScript && totalBlockingTimeMs > 200 ? [`LoAF ${Math.round(totalBlockingTimeMs)}ms culprit: ${loafCulpritScript}`] : []),
      ].slice(0, 12);

      const networkLines = isProtectedAccount
        ? []
        : httpResponses
            .filter((r) => r.status >= 400 || r.durationMs >= 500)
            .slice(0, 10)
            .map((r) => `[${(r.monotonicMs / 1000).toFixed(3)}s] HTTP ${r.status} ${r.method} ${r.path} (${Math.round(r.durationMs)}ms)`);

      const observedUrlPath = isProtectedAccount ? "/protected" : normalizeRoutePath(observedUrl || "/");

      const snapshot = { stepId, stepSequence, stepLabel, observedUrlPath, performance, memory };
      stepSnapshots.push(snapshot);

      const emitted = evaluateStepBugCandidates({
        projectId,
        stepId,
        stepSequence,
        stepLabel,
        status,
        observed,
        observedUrlPath,
        replayOffsetMs,
        screenshotEvidenceId,
        performance,
        memory,
        consoleErrors,
        http5xx,
        consoleLines,
        networkLines,
        baselineMedianInpMs,
        thresholds,
      });

      for (const bug of emitted) {
        if (bugCandidates.length >= MAX_BUGS_PER_RUN) break;
        if (seenFingerprints.has(bug.fingerprint)) continue;
        seenFingerprints.add(bug.fingerprint);
        bugCandidates.push(bug);
      }

      return { snapshot, bugs: emitted };
    },

    summary() {
      return {
        stepTelemetry: [...stepSnapshots],
        bugCandidates: [...bugCandidates],
      };
    },
  };
}
