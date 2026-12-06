// SPDX-License-Identifier: MIT

/** Where claimed agent identities are registered (WorkOS issuer), sent (Product API) and
 * claimed (app). Production values are fixed. A separate test environment can be selected
 * only with QA_ARMY_TEST_ENV=1 plus all three QA_ARMY_TEST_* origins, so a stray variable can
 * never redirect production credentials and test registrations never use the production
 * WorkOS environment's rate limit. */
export interface AgentEndpoints {
  readonly issuer: string;
  readonly apiOrigin: string;
  readonly appOrigin: string;
  readonly test: boolean;
}

export const PRODUCTION_AGENT_ENDPOINTS: AgentEndpoints = Object.freeze({
  issuer: "https://heavenly-experience-04.authkit.app",
  apiOrigin: "https://api.qa.army",
  appOrigin: "https://app.qa.army",
  test: false,
});

/** Keyring slots for the test environment, so test credentials never touch production ones. */
export const TEST_ENV_IDENTITY_ACCOUNT = "agent-identity.test-env";
export const TEST_ENV_API_KEY_ACCOUNT = "profile-api-key.test-env";

const testVariables = ["QA_ARMY_TEST_WORKOS_ISSUER", "QA_ARMY_TEST_API_ORIGIN", "QA_ARMY_TEST_APP_ORIGIN"] as const;

export function agentEndpoints(environment: Readonly<Record<string, string | undefined>>): AgentEndpoints {
  if (environment.QA_ARMY_TEST_ENV !== "1") {
    if (testVariables.some((name) => environment[name] !== undefined)) {
      throw new Error("QA_ARMY_TEST_* endpoint overrides require QA_ARMY_TEST_ENV=1");
    }
    return PRODUCTION_AGENT_ENDPOINTS;
  }
  const issuer = httpsOrigin(environment.QA_ARMY_TEST_WORKOS_ISSUER, "QA_ARMY_TEST_WORKOS_ISSUER");
  const apiOrigin = httpsOrigin(environment.QA_ARMY_TEST_API_ORIGIN, "QA_ARMY_TEST_API_ORIGIN");
  const appOrigin = httpsOrigin(environment.QA_ARMY_TEST_APP_ORIGIN, "QA_ARMY_TEST_APP_ORIGIN");
  if (!new URL(issuer).hostname.endsWith(".authkit.app")) {
    throw new Error("QA_ARMY_TEST_WORKOS_ISSUER must be a WorkOS AuthKit (*.authkit.app) origin");
  }
  if (issuer === PRODUCTION_AGENT_ENDPOINTS.issuer || apiOrigin === PRODUCTION_AGENT_ENDPOINTS.apiOrigin
    || appOrigin === PRODUCTION_AGENT_ENDPOINTS.appOrigin) {
    throw new Error("QA_ARMY_TEST_ENV must use a separate WorkOS environment, API and app, never production");
  }
  return Object.freeze({ issuer, apiOrigin, appOrigin, test: true });
}

function httpsOrigin(value: string | undefined, name: string): string {
  let url: URL;
  try { url = new URL(value ?? ""); } catch { throw new Error(`${name} must be an HTTPS origin when QA_ARMY_TEST_ENV=1`); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash
    || (url.pathname !== "/" && url.pathname !== "") || value !== url.origin) {
    throw new Error(`${name} must be an HTTPS origin when QA_ARMY_TEST_ENV=1`);
  }
  return url.origin;
}
