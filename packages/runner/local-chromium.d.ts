// SPDX-License-Identifier: MIT
import type { BrowserContext } from "playwright";

export interface LocalChromiumRef {
  readonly runId: string;
  readonly attemptId: string;
  readonly workspaceId?: string;
  readonly projectId?: string;
}

export interface LocalChromiumLaunchOptions {
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly recordVideo?: { readonly dir: string; readonly size?: { readonly width: number; readonly height: number } };
  readonly extraHTTPHeaders?: Readonly<Record<string, string>>;
  /** Sends all of the browser's traffic through this proxy, with no exceptions. */
  readonly proxyServer?: string;
  readonly onContext?: (context: BrowserContext) => void;
}

export interface LocalChromiumOdrReceipt {
  readonly schema?: string;
  readonly id: string;
  readonly closure: {
    readonly status: "verified" | "unverified" | "not_started";
    readonly method?: string;
    readonly detail?: string;
  };
  readonly error?: unknown;
  readonly health?: { readonly dropped?: boolean };
}

export interface LocalChromiumOdrSession {
  readonly id: string;
  handle(): { readonly cdpEndpoint: string };
  release(status?: "ok" | "error" | "cancelled"): Promise<LocalChromiumOdrReceipt>;
}

export function acquireBrowser(
  root: string,
  ref: LocalChromiumRef,
  launchOptions?: LocalChromiumLaunchOptions,
): Promise<LocalChromiumOdrSession>;

export function recoverBrowser(
  root: string,
  ref: LocalChromiumRef,
): Promise<{ readonly state: string }>;

export function sweepAttemptOdr(root: string): Promise<unknown>;
