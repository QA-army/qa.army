const VIEWPORT_ENV = /^(\d+)x(\d+)$/;

/** QAARMY_VIEWPORT is RunJob.viewport, set by the farm. Malformed or out of bounds is undefined. */
export function viewportFromJobEnv(raw: string | undefined): { readonly width: number; readonly height: number } | undefined {
  if (!raw) return undefined;
  const match = VIEWPORT_ENV.exec(raw.trim());
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height)) return undefined;
  if (width < 320 || width > 3840 || height < 320 || height > 2160) return undefined;
  return { width, height };
}
