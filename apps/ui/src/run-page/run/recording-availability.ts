import type { RunEvent } from "./model";

const protectedOnboardingTypes = new Set([
  "SIGNUP", "VERIFY_OTP", "VERIFY_LINK", "signup", "verify_otp", "verify_link",
]);

export const protectedOnboardingRecordingMessage =
  "Recording was omitted for this protected sign-up Run so passwords and verification codes are never captured on video. The transcript and screenshots remain available.";

export const recordingNotRequiredMessage = "This Run did not produce a recording.";
export const recordingFinalizationFailedMessage = "Recording finalization failed.";
export const missingAttemptRecordingMessage = "No effective attempt recording is reported for this Run.";

export type RecordingAvailability =
  | { readonly kind: "live" }
  | { readonly kind: "playable"; readonly attempt: number | undefined }
  | { readonly kind: "omitted"; readonly reason: "protected_onboarding" | "not_required"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "missing_attempt"; readonly message: string };

export function hasProtectedOnboardingSteps(
  planSteps?: readonly { readonly type: string }[],
  events: readonly RunEvent[] = [],
): boolean {
  if (planSteps?.some((step) => protectedOnboardingTypes.has(step.type))) return true;
  return events.some((event) => {
    if (event.kind !== "step.state") return false;
    const snapshot = event.safePayload.step;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return false;
    return protectedOnboardingTypes.has(String((snapshot as { readonly type?: unknown }).type));
  });
}

/** Customer replay availability from terminal truth. Never invents video. */
export function projectRecordingAvailability(input: {
  readonly terminal: boolean;
  readonly recordingFinalization: unknown;
  readonly effectiveAttempt: number | null | undefined;
  readonly planSteps?: readonly { readonly type: string }[];
  readonly events?: readonly RunEvent[];
}): RecordingAvailability {
  if (!input.terminal) return { kind: "live" };
  if (input.recordingFinalization === "FAILED") {
    return { kind: "failed", message: recordingFinalizationFailedMessage };
  }
  if (input.effectiveAttempt === null) {
    return { kind: "missing_attempt", message: missingAttemptRecordingMessage };
  }
  if (input.recordingFinalization === "NOT_REQUIRED") {
    if (hasProtectedOnboardingSteps(input.planSteps, input.events)) {
      return { kind: "omitted", reason: "protected_onboarding", message: protectedOnboardingRecordingMessage };
    }
    return { kind: "omitted", reason: "not_required", message: recordingNotRequiredMessage };
  }
  return { kind: "playable", attempt: input.effectiveAttempt };
}
