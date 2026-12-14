// SPDX-License-Identifier: MIT
export const MACOS_DESKTOP_PROFILE_ID: "desktop-macos-arm64";
export const LINUX_DESKTOP_PROFILE_ID: "desktop-linux-1440x900";
export const SUPPORTED_DESKTOP_PROFILES: readonly ("desktop-linux-1440x900" | "desktop-macos-arm64")[];
export const SUPPORTED_DESKTOP_BUILD_FORMATS: readonly (".dmg" | ".app.zip" | ".pkg" | ".html" | ".zip")[];

export interface DesktopTargetInput {
  profileId?: "desktop-linux-1440x900" | "desktop-macos-arm64";
  os?: "macos" | "linux";
  arch?: "arm64" | "x64";
  osVersion?: string;
  bundleId?: string;
  buildFilename?: string;
  buildFormat?: ".dmg" | ".app.zip" | ".pkg" | ".html" | ".zip";
  buildSource?: "local_upload" | "firebase_app_distribution" | "apple_testflight";
  displayScale?: number;
  resolution?: { width: number; height: number };
}

export function validateDesktopBuildFilename(filename: string): {
  filename: string;
  format: ".dmg" | ".app.zip" | ".pkg" | ".html" | ".zip";
};

export function resolveDesktopTarget(input?: DesktopTargetInput): Required<Pick<DesktopTargetInput, "profileId" | "os" | "arch" | "osVersion" | "displayScale" | "resolution">> & DesktopTargetInput;

export function detectMacosHost(options?: {
  execFileFn?: (...args: unknown[]) => Promise<{ stdout: string; stderr: string }>;
  platform?: NodeJS.Platform;
  arch?: string;
  hermesBin?: string;
  odrBin?: string;
}): Promise<{
  platform: string;
  arch: string;
  appleSilicon: boolean;
  macosVersion: string | null;
  hermesAvailable: boolean;
  hermesVersion: string | null;
  odrAvailable: boolean;
  probeDurationMs: number;
}>;

export function sweepOdrMacosSessions(options?: {
  runId?: string;
  execFileFn?: (...args: unknown[]) => Promise<{ stdout: string; stderr: string }>;
  odrBin?: string;
  home?: string;
}): Promise<{ closureStatus: "verified" | "failed"; swept: number; unverified: number; error?: string }>;

export function runMacosDesktopRun(options: {
  runId: string;
  target?: DesktopTargetInput;
  runner?: "e2e" | "midscene" | "hermes";
  steps?: readonly unknown[];
  signal?: AbortSignal;
  e2eExecutor?: (ctx: {
    runId: string;
    target: ReturnType<typeof resolveDesktopTarget>;
    steps: readonly unknown[];
    signal?: AbortSignal;
  }) => Promise<{ verdict?: string; stepResults?: unknown[]; telemetry?: Record<string, unknown> }>;
  midsceneExecutor?: (ctx: {
    runId: string;
    target: ReturnType<typeof resolveDesktopTarget>;
    steps: readonly unknown[];
    signal?: AbortSignal;
  }) => Promise<{ verdict?: string; stepResults?: unknown[]; telemetry?: Record<string, unknown> }>;
  hermesExecutor?: (ctx: {
    runId: string;
    target: ReturnType<typeof resolveDesktopTarget>;
    steps: readonly unknown[];
    signal?: AbortSignal;
  }) => Promise<{ verdict?: string; stepResults?: unknown[]; telemetry?: Record<string, unknown> }>;
  sweepFn?: (input: { runId: string }) => Promise<{ closureStatus: "verified" | "failed"; swept: number; unverified: number }>;
}): Promise<{
  runId: string;
  target: ReturnType<typeof resolveDesktopTarget>;
  runner: "e2e" | "midscene" | "hermes";
  verdict: string;
  stepResults: unknown[];
  closureStatus: "verified" | "failed";
  sweptSessions: number;
  durationMs: number;
  telemetry: Record<string, unknown>;
  error?: string;
}>;
