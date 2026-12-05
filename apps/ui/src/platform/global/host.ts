import { getContext, setContext } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import type { GlobalPayload } from '../lib/global-payload.ts';
import type { CreateRequest } from './create-dialog.ts';

/** Optional bindings for an application mounting the Global Workspace in its own router. */
export interface GlobalWorkspaceHost {
  readonly links: { readonly workspaces: string; readonly runs: string; readonly guide: string };
  readonly primaryAction?: { readonly label: string; readonly href: string };
  readonly brand?: string;
  readonly eyebrow?: string;
  readonly title?: string;
  readonly lede?: string;
  readonly themeStorageKey?: string;
  loadGlobal(): Promise<GlobalPayload>;
  openCreate(request: CreateRequest): void;
  startRun(testId: string): Promise<void>;
  runHref(runId: string): string;
  onNavigate?(href: string): void;
  projectActions(projectId: string): Attachment<HTMLElement>;
  testPreview(testId: string, close: () => void): Attachment<HTMLElement>;
}

const contextKey = Symbol('GlobalWorkspaceHost');
export function provideWorkspaceHost(host: () => GlobalWorkspaceHost | undefined) {
  setContext(contextKey, host);
}
export function readWorkspaceHost(): () => GlobalWorkspaceHost | undefined {
  return getContext<() => GlobalWorkspaceHost | undefined>(contextKey) ?? (() => undefined);
}
