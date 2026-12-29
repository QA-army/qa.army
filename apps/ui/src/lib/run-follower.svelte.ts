// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { api, ApiError, describeFailure, type Run, type RunEvent, type RunLocation } from "./api";
import { eventCursor, isSettled, mergeEvents } from "./model";

export type Connection = "connecting" | "live" | "reconnecting" | "settled" | "stopped";

// These event types change the Run snapshot, so the page reads the Run again after them.
const SNAPSHOT_EVENTS = new Set<RunEvent["type"]>(["started", "step", "evidence", "terminal", "cleanup", "receipt", "replay", "cancel_requested"]);

const ACTIVE_DELAY = 1_000;
const IDLE_DELAY = 2_500;
const MAX_BACKOFF = 15_000;

/**
 * Follows one Run: resolve its authorized location, read the scoped snapshot, then poll
 * events with the exclusive `after` cursor. After a failed poll it backs off, and on
 * recovery it reads the snapshot again before continuing. Events are deduplicated by
 * attempt and sequence. Access errors stop following; they are never retried silently.
 */
export class RunFollower {
  location = $state<RunLocation | null>(null);
  run = $state<Run | null>(null);
  events = $state<RunEvent[]>([]);
  connection = $state<Connection>("connecting");
  failure = $state<ReturnType<typeof describeFailure> | null>(null);
  /** A poll failed but the last good snapshot is still shown. */
  warning = $state<string | null>(null);
  lastSyncedAt = $state<Date | null>(null);

  #controller: AbortController | null = null;
  #wake: (() => void) | null = null;
  readonly runId: string;

  constructor(runId: string) { this.runId = runId; }

  start() {
    this.stop();
    const controller = new AbortController();
    this.#controller = controller;
    this.failure = null;
    this.connection = "connecting";
    if (typeof window !== "undefined") window.addEventListener("online", this.#nudge);
    void this.#loop(controller.signal);
  }

  stop() {
    this.#controller?.abort();
    this.#controller = null;
    this.#wake?.();
    if (typeof window !== "undefined") window.removeEventListener("online", this.#nudge);
  }

  /** Read everything again now (a manual refresh or after cancellation). */
  refresh() {
    if (!this.#controller || this.connection === "settled" || this.connection === "stopped") { this.start(); return; }
    this.#nudge();
  }

  #nudge = () => { if (typeof document === "undefined" || document.visibilityState !== "hidden") this.#wake?.(); };

  #sleep(ms: number, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const hasDocument = typeof document !== "undefined";
      const onVisibilityChange = () => {
        if (document.visibilityState === "hidden") {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        } else {
          done();
        }
      };
      const done = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (hasDocument) document.removeEventListener("visibilitychange", onVisibilityChange);
        signal.removeEventListener("abort", done);
        if (this.#wake === done) this.#wake = null;
        resolve();
      };
      this.#wake = done;
      if (!hasDocument || document.visibilityState !== "hidden") {
        timer = setTimeout(done, ms);
      }
      if (hasDocument) document.addEventListener("visibilitychange", onVisibilityChange);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  async #snapshot(location: RunLocation, signal: AbortSignal) {
    const run = await api.getRun(location, signal);
    if (signal.aborted) return;
    if (run.runId !== this.runId) throw new ApiError("invalid", null, null, "The API returned a different Run than requested.");
    this.run = run;
    this.lastSyncedAt = new Date();
  }

  async #loop(signal: AbortSignal) {
    try {
      let location: RunLocation;
      try {
        location = this.location ?? await api.resolveRun(this.runId, signal);
        if (signal.aborted) return;
        if (location.runId !== this.runId) throw new ApiError("invalid", null, null, "The Run location does not match the requested Run.");
        this.location = location;
        await this.#snapshot(location, signal);
      } catch (error) {
        if (signal.aborted) return;
        this.failure = describeFailure(error, "this Run");
        this.connection = "stopped";
        return;
      }

      let backoff = ACTIVE_DELAY;
      let needsSnapshot = false;
      while (!signal.aborted) {
        try {
          if (needsSnapshot) await this.#snapshot(location, signal);
          const page = await api.getRunEvents(location, eventCursor(this.events), signal);
          if (signal.aborted) return;
          const before = this.events.length;
          let fresh: RunEvent[] = [];
          if (page.length > 0) {
            const merged = mergeEvents(this.events, page, this.runId);
            if (merged.length !== before) {
              this.events = merged;
              fresh = merged.slice(before);
            }
          }
          needsSnapshot = fresh.some((event) => SNAPSHOT_EVENTS.has(event.type))
            || (this.run !== null && eventCursor(this.events) > this.run.lastSequence);
          if (needsSnapshot) { await this.#snapshot(location, signal); needsSnapshot = false; }
          this.warning = null;
          backoff = ACTIVE_DELAY;
          const run = this.run;
          if (run && isSettled(run) && eventCursor(this.events) >= run.lastSequence) {
            this.connection = "settled";
            return;
          }
          this.connection = "live";
          await this.#sleep(run?.state === "running" ? ACTIVE_DELAY : IDLE_DELAY, signal);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApiError && (error.kind === "denied" || error.kind === "missing")) {
            // Authorization changed while following. Show it; do not keep the stale Run as current.
            this.failure = describeFailure(error, "this Run");
            this.connection = "stopped";
            return;
          }
          this.connection = "reconnecting";
          this.warning = describeFailure(error, "the Run update stream").title + " Showing the last snapshot; retrying.";
          needsSnapshot = true;
          await this.#sleep(backoff, signal);
          backoff = Math.min(backoff * 2, MAX_BACKOFF);
        }
      }
    } finally {
      if (this.#controller?.signal === signal && typeof window !== "undefined") {
        window.removeEventListener("online", this.#nudge);
      }
    }
  }
}
