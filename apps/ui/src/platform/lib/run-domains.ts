// The run list's domain filter. STOPGAP: the API does not tag a project with its domain yet, so
// this table maps the API's project ids to one by hand. When GET /v1/projects returns a domain,
// read it from there and delete PROJECTS_BY_DOMAIN. Names come from the workspace model.
import { DOMAINS, type Domain } from "../global/model.ts";

export type RunDomain = Exclude<Domain, "shared">;

/** Filter order on the page. */
export const RUN_DOMAINS: readonly RunDomain[] = ["arcade", "storefront", "catx", "loyalty"];

const PROJECTS_BY_DOMAIN: Readonly<Record<RunDomain, readonly string[]>> = {
  arcade: ["94f032dc-f1c0-466a-9993-5ec20f2182fc"], // APP Arcade Android (real TEST)
  storefront: ["dc8d8cb0-e0ff-4fd4-8d09-8addb0ed3126"], // Storefront Android (real TEST)
  catx: [],
  loyalty: [],
};

export function domainName(domain: RunDomain): string {
  return DOMAINS.find((entry) => entry.id === domain)?.name ?? domain;
}

export function domainProjects(domain: RunDomain): readonly string[] {
  return PROJECTS_BY_DOMAIN[domain];
}
