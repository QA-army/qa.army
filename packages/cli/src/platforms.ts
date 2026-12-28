// SPDX-License-Identifier: MIT

/** Values accepted by platform pull request 536 on test create and run create. */
export const EXECUTION_PLATFORMS = ["web", "ios", "android", "desktop", "mac"] as const;
export type ExecutionPlatform = (typeof EXECUTION_PLATFORMS)[number];

export function parseExecutionPlatform(value: string): ExecutionPlatform {
  if ((EXECUTION_PLATFORMS as readonly string[]).includes(value)) return value as ExecutionPlatform;
  throw new Error("--platform must be web, ios, android, desktop, or mac");
}

/** Copies a valid --platform onto the request body. Plan checks stay on the server. */
export function applyPlatformFlag(
  body: Record<string, unknown>,
  platform: string | undefined,
): Record<string, unknown> {
  if (platform === undefined) return body;
  const declared = parseExecutionPlatform(platform);
  if (body.platform !== undefined && body.platform !== declared) {
    throw new Error("--platform does not match platform in --input");
  }
  return { ...body, platform: declared };
}
