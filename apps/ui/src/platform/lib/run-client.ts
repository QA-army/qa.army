// run-page's RunClient, backed by our /v1/x/ routes (run-page contract, "UI client").
// The run page asks this for evidence; anything Maestro does not produce is refused plainly.
import type { BrowserMetrics, RunAppMapView, RunClient, RunScreengraph, RunScreenshot } from "../../run-page/run/model.ts";
import { ApiError, getAppMap, getConsole, getEvidence, getRecording, getScreengraph } from "./api.ts";

const NO_METRICS: BrowserMetrics = Object.freeze({ creditsUsed: null, browserTimeCreditsUsed: null, proxyDataCreditsUsed: null });

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null; // Not a secure context: rely on the API's header.
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function loadScreenshot(runId: string, evidenceId: string): Promise<RunScreenshot> {
  const file = await getEvidence(runId, evidenceId);
  const computed = await sha256Hex(file.bytes);
  const recorded = file.sha256?.trim().toLowerCase() ?? null;
  // The page shows these as evidence, so check the bytes are the ones the API recorded.
  if (computed && recorded && /^[0-9a-f]{64}$/.test(recorded) && computed !== recorded) {
    throw new Error(`Screenshot ${evidenceId} does not match its recorded SHA-256.`);
  }
  return {
    evidence: {
      evidenceId,
      runId,
      attempt: 1,
      replayPart: null,
      type: "screenshot",
      mediaType: file.mediaType,
      sha256: recorded ?? computed ?? "",
      byteSize: file.bytes.byteLength,
      capturedAt: file.capturedAt ?? "",
    },
    bytes: file.bytes,
  };
}

// 404s that mean "nothing to draw": no graph or map kept, not the team's run, or a host without the route (QA.army-Soldier's local page).
const NO_SCREENGRAPH = new Set(["no_screengraph", "not_found", "unknown_route"]);
const NO_APP_MAP = new Set(["no_app_map", "not_found", "unknown_route"]);
const isNone = (error: unknown, codes: ReadonlySet<string>) => error instanceof ApiError && error.status === 404 && codes.has(error.code ?? "");

async function loadScreengraph(runId: string): Promise<RunScreengraph | null> {
  let file: Awaited<ReturnType<typeof getScreengraph>>;
  try {
    file = await getScreengraph(runId);
  } catch (error) {
    if (isNone(error, NO_SCREENGRAPH)) return null;
    throw error;
  }
  const computed = await sha256Hex(file.bytes);
  const recorded = file.sha256?.trim().toLowerCase() ?? null;
  // The tab draws it as evidence, so check the bytes are the ones the API recorded, as screenshots are.
  if (computed && recorded && /^[0-9a-f]{64}$/.test(recorded) && computed !== recorded) {
    throw new Error("This screengraph does not match its recorded SHA-256.");
  }
  const { readScreengraph } = await import("../../run-page/run/screengraph-layout.ts");
  // A damaged graph shows as none, never as half a graph.
  return readScreengraph(new TextDecoder().decode(file.bytes));
}

async function loadAppMap(runId: string): Promise<RunAppMapView | null> {
  let body: unknown;
  try {
    body = await getAppMap(runId);
  } catch (error) {
    if (isNone(error, NO_APP_MAP)) return null;
    throw error;
  }
  const { readRunAppMap } = await import("../../run-page/run/screengraph-layout.ts");
  const view = readRunAppMap(body);
  if (!view) throw new ApiError(200, "The app map came back in an unexpected shape.", "bad_response");
  return view;
}

export function createRunClient(): RunClient {
  // The page renders the screenshots twice (summary and visual pane); fetch each one once.
  // A failed fetch is dropped from the cache so "Try screenshots again" really retries.
  const screenshots = new Map<string, Promise<RunScreenshot>>();
  const screenshot = (runId: string, evidenceId: string) => {
    const key = `${runId}/${evidenceId}`;
    let pending = screenshots.get(key);
    if (!pending) {
      pending = loadScreenshot(runId, evidenceId);
      pending.catch(() => screenshots.delete(key));
      screenshots.set(key, pending);
    }
    return pending;
  };
  // A run's graph is built once after it ends: fetch it once per run, and drop a failure so Retry really retries.
  const screengraphs = new Map<string, Promise<RunScreengraph | null>>();
  const screengraph = (runId: string) => {
    let pending = screengraphs.get(runId);
    if (!pending) {
      pending = loadScreengraph(runId);
      pending.catch(() => screengraphs.delete(runId));
      screengraphs.set(runId, pending);
    }
    return pending;
  };
  return {
    loadScreenshots: (runId, evidenceIds) => Promise.all(evidenceIds.map((id) => screenshot(runId, id))),
    // Only asked for when the page says hasRecording: e2e runs keep an MP4, Maestro runs don't.
    loadReplayVideo: async (runId) => {
      const { bytes, sha256 } = await getRecording(runId);
      return { bytes, mediaType: "video/mp4", sha256: sha256 ?? (await sha256Hex(bytes)) ?? "" };
    },
    getLiveView: () => Promise.reject(new Error("Live view is not available yet.")),
    // Kape-mocked traffic is not captured per call yet, so Network is honestly empty.
    loadDebugger: async (runId, type) => (type === "console" ? getConsole(runId) : []),
    loadScreengraph: screengraph,
    // Not cached: the map changes as other runs are placed on it (the API sends no-store too).
    loadAppMap,
    loadMetrics: async () => NO_METRICS,
    getFeedback: async () => null,
    setFeedback: () => Promise.reject(new Error("Feedback is not stored yet.")),
  };
}
