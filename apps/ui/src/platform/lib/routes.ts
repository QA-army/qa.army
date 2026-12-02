// Hash routes:
//   #/workspaces                            the Global workspace, then the nine team boards, their projects and tests
//   #/workspaces?test=<testId>              the same, with that test's board open and the test outlined
//   #/runs                                  the run list
//   #/runs?testId=<testId>                  the run list, one test's runs only
//   #/runs/<runId>                          one run page
// Anything else, #/overview included, goes to #/workspaces.

export type Route =
  | { readonly name: "workspaces"; readonly testId: string | null }
  | { readonly name: "runs"; readonly testId: string | null }
  | { readonly name: "run"; readonly runId: string };

export const WORKSPACES_HASH = "#/workspaces";
export const RUNS_HASH = "#/runs";

export function runHref(runId: string): string {
  return `${RUNS_HASH}/${encodeURIComponent(runId)}`;
}

/** One test on #/workspaces: its board opens and the page scrolls to it. */
export function workspaceTestHref(testId: string): string {
  return `${WORKSPACES_HASH}?${new URLSearchParams({ test: testId })}`;
}

/** #/runs with only this test's runs. */
export function testRunsHref(testId: string): string {
  return `${RUNS_HASH}?${new URLSearchParams({ testId })}`;
}

function decoded(part: string | undefined): string | null {
  try {
    const value = decodeURIComponent(part ?? "");
    return value || null;
  } catch {
    return null; // A malformed %-escape is not an id.
  }
}

export function parseRoute(hash: string): Route | null {
  const mark = hash.indexOf("?");
  const path = mark === -1 ? hash : hash.slice(0, mark);
  const query = new URLSearchParams(mark === -1 ? "" : hash.slice(mark + 1));
  const param = (name: string) => query.get(name)?.trim() || null;
  if (path === WORKSPACES_HASH || path === `${WORKSPACES_HASH}/`) return { name: "workspaces", testId: param("test") };
  if (path === RUNS_HASH || path === `${RUNS_HASH}/`) return { name: "runs", testId: param("testId") };
  const run = /^#\/runs\/([^/?#]+)\/?$/.exec(path);
  if (run) {
    const runId = decoded(run[1]);
    return runId ? { name: "run", runId } : null;
  }
  return null;
}

/** The current route. An unknown hash is rewritten to #/workspaces without adding a history entry. */
export function currentRoute(): Route {
  const route = parseRoute(window.location.hash);
  if (route) return route;
  history.replaceState(history.state, "", WORKSPACES_HASH);
  return { name: "workspaces", testId: null };
}

export function goToRuns(): void {
  window.location.hash = RUNS_HASH;
}
