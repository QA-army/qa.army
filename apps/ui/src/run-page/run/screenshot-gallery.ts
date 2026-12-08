import type { RunEvent } from "./model";

export const screenshotCaptureNotReportedMessage = "Capture not reported";
export const screenshotCaptureUnlinkedMessage = "No capture is linked to this screenshot step";
export const screenshotCaptureUnavailableMessage = "Capture unavailable";
export const screenshotDisabledPlanMessage = "Disabled in captured plan";
export const screenshotPendingMessage = "Pending";

export function screenshotGalleryIncompleteMessage(loaded: number, reported: number): string {
  return `Loaded ${loaded} of ${reported} screenshots. The rest could not be verified.`;
}

/** Ledger capture bound to this screenshot step. Never invents a capture from unlabeled evidence. */
export function linkedScreenshotCapture(
  step: { readonly stepId: string; readonly attempts: readonly { readonly attempt: number }[] },
  events: readonly RunEvent[],
): RunEvent | undefined {
  return [...events].reverse().find((event) => (
    event.kind === "evidence.ready"
    && event.safePayload.evidence_kind === "SCREENSHOT"
    && (step.attempts.length === 0 || event.attempt === step.attempts.at(-1)?.attempt)
    && event.correlation.stepId === step.stepId
    && typeof event.safePayload.evidence_id === "string"
  ));
}

export function screenshotPlaceholderStatus(input: {
  readonly terminal: boolean;
  readonly enabled: boolean;
  readonly capturedPlan: boolean;
  readonly evidenceId: string | undefined;
  readonly reportedScreenshotCount: number;
}): string {
  if (input.evidenceId) return screenshotCaptureUnavailableMessage;
  if (!input.enabled && input.capturedPlan) return screenshotDisabledPlanMessage;
  if (!input.terminal) return screenshotPendingMessage;
  if (input.reportedScreenshotCount > 0) return screenshotCaptureUnlinkedMessage;
  return screenshotCaptureNotReportedMessage;
}
