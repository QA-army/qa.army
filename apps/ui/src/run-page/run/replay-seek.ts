/** Sparse HTML5 GOP snap: do not reassign currentTime to the requested
 *  offset after the decoder lands on an earlier keyframe — that snaps again. */
export const KEYFRAME_CATCH_UP_SEC = 0.5;

export function clampSeekSeconds(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration < 0) return 0;
  return Math.max(0, Math.min(duration, seconds));
}

/** True when a paused seek landed more than half a second before the
 *  requested time (typical ~32s keyframe snap, e.g. 2:27 → 1:55). */
export function keyframeSeekNeedsCatchUp(
  currentTimeSec: number,
  targetSec: number,
  paused: boolean,
): boolean {
  return paused && Number.isFinite(currentTimeSec) && Number.isFinite(targetSec)
    && targetSec - currentTimeSec > KEYFRAME_CATCH_UP_SEC;
}
