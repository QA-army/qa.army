// The live part of #/workspaces, and its only I/O: one GET /v1/x/global, shaped for the page by
// global-view.ts. Every board, project, test, run status and ticket on the page is the API's; the page
// fetches this again on an interval, so it follows the API as runs end and QA.army-Soldier moves tickets.
import { getGlobal } from "../lib/api.ts";
import { toPageView, type PageView } from "./global-view.ts";

/** How often the page asks again. */
export const REFRESH_MS = 10_000;

export async function loadGlobal(): Promise<PageView> {
  return toPageView(await getGlobal());
}
