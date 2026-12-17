/** CSS pixels from RunJob.viewport. Absent or out of bounds is undefined: this module never invents a size. */
export function viewportFromRunJob(job: {
  viewport?: { width?: number; height?: number } | null;
}): { readonly width: number; readonly height: number } | undefined {
  const width = job.viewport?.width;
  const height = job.viewport?.height;
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  if (!Number.isInteger(width) || !Number.isInteger(height)) return undefined;
  if (width < 320 || width > 3840 || height < 320 || height > 2160) return undefined;
  return { width, height };
}

export function webViewportEnv(viewport: { readonly width: number; readonly height: number }): string {
  return `${viewport.width}x${viewport.height}`;
}

/** ffmpeg -vf for the screenshot-to-MP4 fallback. No viewport: do not scale to a constant size. */
export function screenshotReplayFilter(viewport: { readonly width: number; readonly height: number } | undefined): string {
  if (!viewport) return 'fps=2,format=yuv420p';
  const { width, height } = viewport;
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,fps=2,format=yuv420p`;
}
