// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

// History-based routes. Every route is a real URL, so reload and deep links restore it.
//   /workspace?workspace=W&project=P&test=T
//   /run/:runId

export type ProjectTab = "overview" | "bugs" | "accounts" | "memory" | "skill-review";
export type WorkspaceTab = "projects" | "memory" | "skill-review" | "accounts";
export type Route =
  | { name: "workspace"; workspaceId: string | null; projectId: string | null; testId: string | null; groupId: string | null; tab: ProjectTab; wtab: WorkspaceTab }
  | { name: "run"; runId: string }
  | { name: "notfound"; path: string };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const id = (value: string | null) => (value && ID.test(value) ? value : null);

export function parseRoute(url: URL): Route {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/workspace") {
    const tab = url.searchParams.get("tab");
    const wtab = url.searchParams.get("wtab");
    const view = url.searchParams.get("view");
    return {
      name: "workspace",
      tab: tab === "memory" && view === "skills" ? "skill-review"
        : tab === "bugs" || tab === "accounts" || tab === "memory" ? tab : "overview",
      wtab: wtab === "memory" && view === "skills" ? "skill-review"
        : wtab === "accounts" || wtab === "memory" ? wtab : "projects",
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

export function workspaceHref(
  workspaceId?: string | null,
  projectId?: string | null,
  testId?: string | null,
  tab: ProjectTab = "overview",
  groupId?: string | null,
  wtab: WorkspaceTab = "projects",
) {
  const params = new URLSearchParams();
  if (workspaceId) params.set("workspace", workspaceId);
  if (wtab !== "projects") {
    params.set("wtab", wtab === "skill-review" ? "memory" : wtab);
    if (wtab === "skill-review") params.set("view", "skills");
  } else {
    if (projectId) params.set("project", projectId);
    if (testId) params.set("test", testId);
    if (groupId) params.set("group", groupId);
    if (tab !== "overview") params.set("tab", tab === "skill-review" ? "memory" : tab);
    if (tab === "skill-review") params.set("view", "skills");
  }
  const query = params.toString();
  return `/workspace${query ? `?${query}` : ""}`;
}

export const runHref = (runId: string) => `/run/${encodeURIComponent(runId)}`;

class Router {
  route = $state<Route>(parseRoute(new URL(window.location.href)));
  constructor() {
    window.addEventListener("popstate", () => { this.route = parseRoute(new URL(window.location.href)); });
  }
  go(href: string, options: { replace?: boolean } = {}) {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) { window.location.assign(url.href); return; }
    if (options.replace) window.history.replaceState(null, "", url.pathname + url.search);
    else window.history.pushState(null, "", url.pathname + url.search);
    this.route = parseRoute(url);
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
  router.go(href);
}
