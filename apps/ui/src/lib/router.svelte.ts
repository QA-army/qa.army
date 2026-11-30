// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

// History-based routes. Every route is a real URL, so reload and deep links restore it.
//   /workspace?workspace=W&project=P&test=T
//   /run/:runId

export type ProjectTab = "overview" | "accounts" | "memory" | "skill-review" | "integrations";
export type Route =
  | { name: "workspace"; workspaceId: string | null; projectId: string | null; testId: string | null; groupId: string | null; tab: ProjectTab }
  | { name: "run"; runId: string }
  | { name: "notfound"; path: string };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const id = (value: string | null) => (value && ID.test(value) ? value : null);

export function parseRoute(url: URL): Route {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/workspace") {
    const tab = url.searchParams.get("tab");
    return {
      name: "workspace",
      tab: tab === "memory" && url.searchParams.get("view") === "skills" ? "skill-review"
        : tab === "accounts" || tab === "memory" || tab === "integrations" ? tab : "overview",
      workspaceId: id(url.searchParams.get("workspace")),
      projectId: id(url.searchParams.get("project")),
      testId: id(url.searchParams.get("test")),
      groupId: id(url.searchParams.get("group")),
    };
  }
  const run = /^\/run\/([^/]+)$/.exec(path);
  if (run?.[1]) {
    let decoded: string | null = null;
    try { decoded = decodeURIComponent(run[1]); } catch { decoded = null; }
    if (decoded && ID.test(decoded)) return { name: "run", runId: decoded };
  }
  return { name: "notfound", path };
}

export function workspaceHref(workspaceId?: string | null, projectId?: string | null, testId?: string | null, tab: ProjectTab = "overview", groupId?: string | null) {
  const params = new URLSearchParams();
  if (workspaceId) params.set("workspace", workspaceId);
  if (projectId) params.set("project", projectId);
  if (testId) params.set("test", testId);
  if (groupId) params.set("group", groupId);
  if (tab !== "overview") params.set("tab", tab === "skill-review" ? "memory" : tab);
  if (tab === "skill-review") params.set("view", "skills");
  const query = params.toString();
  return `/workspace${query ? `?${query}` : ""}`;
}

export const runHref = (runId: string) => `/run/${encodeURIComponent(runId)}`;

type WorkspaceRoute = Extract<Route, { name: "workspace" }>;
type RunOrigin = { href: string; focusId: string; focusHref: string };

function readRunOrigin(): RunOrigin | null {
  const from = history.state?.qaRunOrigin;
  if (!from || typeof from.href !== "string" || typeof from.focusId !== "string" || typeof from.focusHref !== "string") return null;
  if (!URL.canParse(from.href, window.location.origin)) return null;
  const url = new URL(from.href, window.location.origin);
  return url.origin === window.location.origin && parseRoute(url).name === "workspace" ? from : null;
}

class Router {
  route = $state<Route>(parseRoute(new URL(window.location.href)));
  runOrigin = $state<RunOrigin | null>(this.route.name === "run" ? readRunOrigin() : null);
  get workspace(): WorkspaceRoute | null {
    if (this.route.name === "workspace") return this.route;
    if (this.route.name !== "run" || !this.runOrigin) return null;
    const route = parseRoute(new URL(this.runOrigin.href, window.location.origin));
    return route.name === "workspace" ? route : null;
  }

  constructor() {
    window.addEventListener("popstate", () => {
      const from = this.runOrigin;
      this.route = parseRoute(new URL(window.location.href));
      this.runOrigin = this.route.name === "run" ? readRunOrigin() : null;
      if (from && this.route.name === "workspace" && from.href === window.location.pathname + window.location.search) {
        this.restoreFocus(from);
      }
    });
  }

  private restoreFocus(from: RunOrigin) {
    // On reload the Project may still be loading when the browser restores this entry.
    const focus = () => {
      if (this.route.name !== "workspace" || from.href !== window.location.pathname + window.location.search) return true;
      const target = document.getElementById(from.focusId) ?? Array.from(document.querySelectorAll<HTMLAnchorElement>("main a[href]"))
        .find(link => link.getAttribute("href") === from.focusHref);
      if (!target) return false;
      target.focus();
      return true;
    };
    requestAnimationFrame(() => {
      if (focus()) return;
      const observer = new MutationObserver(() => { if (focus()) observer.disconnect(); });
      observer.observe(document.body, { childList: true, subtree: true });
      window.setTimeout(() => observer.disconnect(), 5000);
    });
  }

  go(href: string, options: { replace?: boolean; opener?: HTMLElement | null; focusId?: string } = {}) {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) { window.location.assign(url.href); return; }
    const route = parseRoute(url);
    let from: RunOrigin | null = null;
    if (route.name === "run" && this.route.name === "workspace" && !options.replace) {
      const opener = options.opener ?? document.activeElement;
      from = { href: window.location.pathname + window.location.search, focusId: options.focusId ?? opener?.id ?? "",
        focusHref: opener?.closest("a")?.getAttribute("href") ?? runHref(route.runId) };
    }
    const state = from ? { qaRunOrigin: from } : null;
    if (options.replace) window.history.replaceState(state, "", url.pathname + url.search);
    else window.history.pushState(state, "", url.pathname + url.search);
    this.runOrigin = from;
    this.route = route;
  }

  closeRun(fallback: string) {
    if (this.runOrigin) window.history.back();
    else this.go(fallback, { replace: true });
  }
}

export const router = new Router();

/** Click handler for in-app links: keep modified clicks (new tab, etc.) native. */
export function follow(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = (event.currentTarget as HTMLElement | null)?.closest("a");
  if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
  const href = anchor.getAttribute("href");
  if (!href || !href.startsWith("/") || href.startsWith("//") || href.startsWith("/v1/")) return;
  event.preventDefault();
  router.go(href, { opener: anchor });
}
