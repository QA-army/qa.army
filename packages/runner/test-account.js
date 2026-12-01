// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { approvedUrl, RunnerError } from "./registry.js";

const refused = () => new RunnerError("Test Account login is outside the approved Project and candidate.");
const invalidForm = () => new RunnerError("Test Account requires a visible, labeled native sign-in form.");

export function checkTestAccount(test, account, project, adapter, scope) {
  if (!test.testAccountId && !account) return;
  if (!account || !/^tac_[0-9a-f]{32}$/.test(account.id) || account.id !== test.testAccountId
      || account.workspaceId !== project.workspaceId || account.projectId !== project.id
      || !Array.isArray(account.allowedOrigins) || !account.allowedOrigins.includes(project.origin)) throw refused();
  if (adapter !== "e2e") throw new RunnerError("Use the deterministic Web adapter with a Test Account.");
  const login = loginDestination(account.loginUrl, project.origin, scope);
  if (login.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(login.hostname)) throw refused();
}

function loginDestination(input, origin, scope) {
  try {
    const url = new URL(approvedUrl(input, origin));
    if (url.search || url.hash || !scope.permitsDocument(url.href)) throw refused();
    return url;
  } catch { throw refused(); }
}

async function readLoginForm(page, account) {
  const user = page.getByLabel(account.usernameLabel, { exact: true });
  const pass = page.getByLabel(account.passwordLabel, { exact: true });
  const submit = page.getByRole("button", { name: account.submitLabel, exact: true });
  const options = { timeout: 5000 };
  try {
    for (const field of [user, pass, submit]) {
      await field.waitFor({ state: "visible", ...options });
      if (!(await field.isEnabled())) throw invalidForm();
    }
    const handles = await Promise.all([user, pass, submit].map(field => field.elementHandle(options)));
    try {
      return await page.evaluate(([username, password, button]) => {
        const form = username.form;
        if (!(form instanceof HTMLFormElement) || !(username instanceof HTMLInputElement)
            || !["text", "email"].includes(username.type) || !username.name || username.readOnly
            || !(password instanceof HTMLInputElement) || password.type !== "password" || password.readOnly
            || !password.name || username.name === password.name || password.form !== form
            || !(button instanceof HTMLButtonElement || button instanceof HTMLInputElement)
            || button.type !== "submit" || button.form !== form) return null;
        const method = button.hasAttribute("formmethod") ? button.formMethod : form.method;
        const encoding = button.hasAttribute("formenctype") ? button.formEnctype : form.enctype;
        const target = button.hasAttribute("formtarget") ? button.formTarget : form.target;
        if (method.toUpperCase() !== "POST" || encoding !== "application/x-www-form-urlencoded"
            || (target && target !== "_self")) return null;
        const fields = [];
        for (const [key, value] of new FormData(form, button)) {
          if (typeof value !== "string") return null;
          fields.push([key, value]);
        }
        return {
          action: button.hasAttribute("formaction") ? button.formAction : form.action,
          username: username.name, password: password.name, fields,
        };
      }, handles);
    } finally {
      await Promise.all(handles.map(handle => handle?.dispose()));
    }
  } catch { throw invalidForm(); }
}

// Resolve secrets only after inspecting the actual top-level document and native form.
// The isolated request client shares this browser context's cookies. Password bytes never
// enter the page's DOM, JavaScript, screenshots, recordings, or model requests.
export async function signInWithTestAccount({ page, origin, scope, account, resolveCredentials, signal, assertNetwork }) {
  const login = loginDestination(account.loginUrl, origin, scope);
  assertNetwork();
  if (page.url() !== login.href) throw refused();
  const marker = page.getByText(account.identityText, { exact: true }).first();
  if (await marker.isVisible()) throw new RunnerError("The signed-in marker was already visible before login.");
  const form = await readLoginForm(page, account);
  if (!form) throw invalidForm();
  const action = loginDestination(form.action, origin, scope);
  if (page.url() !== login.href) throw refused();
  assertNetwork();
  signal?.throwIfAborted();
  let credentials;
  try { credentials = await resolveCredentials(); }
  catch { throw new RunnerError("Local Test Account credentials are unavailable."); }
  if (typeof credentials?.username !== "string" || !credentials.username
      || typeof credentials?.password !== "string" || !credentials.password) {
    throw new RunnerError("Local Test Account credentials are unavailable.");
  }
  // The request uses the already checked action, with redirects disabled. The page cannot
  // redirect the body by changing its form or field names after secret resolution.
  if (page.url() !== login.href) throw refused();
  signal?.throwIfAborted();
  const fields = new URLSearchParams(form.fields);
  fields.set(form.username, credentials.username);
  fields.set(form.password, credentials.password);
  let response;
  try {
    response = await page.context().request.post(action.href, {
      headers: { "content-type": "application/x-www-form-urlencoded", origin, referer: login.href },
      data: fields.toString(), maxRedirects: 0, maxRetries: 0, timeout: 15000,
    });
    if ([302, 303].includes(response.status())) {
      const location = response.headers().location;
      if (!location) throw refused();
      return loginDestination(new URL(location, action).href, origin, scope).href;
    }
    if (!response.ok()) throw new RunnerError("The sign-in endpoint refused the Test Account.");
  } catch (error) {
    if (error instanceof RunnerError) throw error;
    throw new RunnerError("Test Account sign-in could not complete.");
  } finally { await response?.dispose(); }
}
