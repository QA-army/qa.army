// The run list's status chips (RunsList.svelte): one cell per row. The API computes every status;
// this only says which chip draws it, and what a row with none says.
import type { RunPageStatus } from "./api.ts";

export type StatusCell =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly status: RunPageStatus }
  | { readonly state: "none"; readonly message: string };

export const PENDING: StatusCell = Object.freeze({ state: "loading" });

/** The ten statuses StatusBadge can draw. Anything else is shown with the API's label. */
export type BadgeStatus = "ready" | "queued" | "provisioning" | "running" | "passed" | "flaky" | "failed" | "error" | "cancelled" | "mocked";
const BADGES: ReadonlySet<string> = new Set<BadgeStatus>(["ready", "queued", "provisioning", "running", "passed", "flaky", "failed", "error", "cancelled", "mocked"]);

/** The StatusBadge for a status, or null for one it can't draw. */
export function badgeOf(status: RunPageStatus): BadgeStatus | null {
  const key = String(status.status).toLowerCase();
  return BADGES.has(key) ? (key as BadgeStatus) : null;
}

/** Each row's cell from GET /v1/x/runs/statuses: its status, or "No status" and why (the call failed, or the API left the run out). */
export function statusCells(runIds: readonly string[], answer: ReadonlyMap<string, RunPageStatus> | Error): Record<string, StatusCell> {
  return Object.fromEntries(
    runIds.map((id): [string, StatusCell] => {
      if (answer instanceof Error) return [id, { state: "none", message: answer.message || "The statuses could not be loaded." }];
      const status = answer.get(id);
      return [id, status ? { state: "ready", status } : { state: "none", message: "The API has no status for this run." }];
    }),
  );
}
