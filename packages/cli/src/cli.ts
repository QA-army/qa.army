// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { VenkatApi, type CommandRuntime } from "./api.js";
import { ExecutorInlineFunctionOnlyTransport, parseRunWebCommand, type RunWebTransport } from "./web-run-client.js";
import {
  NativeApiKeyCredentialStore,
  type ApiKeyCredentialStore,
  validApiKey,
} from "./auth-store.js";
import { SystemVerificationUriOpener, WorkosAgentAuthCommand, type AgentAuthCommand, type PendingClaimCommand } from "./agent-auth-flow.js";
import { NativeAgentCredentialStore, agentIdentityAccount, type AgentCredentialStore } from "./agent-auth-store.js";
import { NativePendingAgentClaimStore } from "./agent-pending-claim.js";
import { TEST_ENV_API_KEY_ACCOUNT, TEST_ENV_IDENTITY_ACCOUNT, agentEndpoints } from "./agent-endpoints.js";
import { WorkosAgentAccessTokenProvider } from "./agent-access-token.js";
import { WorkosAgentRegistrationClient, type AgentRegistrationProtocol } from "./workos-agent-registration.js";
import { downloadEvidence, openEvidence } from "./evidence-download.js";
import { runGroup, runProject, type GroupRunInput } from "./group-run.js";
import { applyPlatformFlag, parseExecutionPlatform } from "./platforms.js";
import { runScreenGraphCommand } from "./screen-graph.js";
import { setupProject } from "./setup.js";
import { ADR007_API_ACTIONS, ADR007_SUPPORTED_COMMANDS, executeAdr007Command } from "./adr007-commands.js";

export const QA_ARMY_CLI_VERSION = "0.2.17";
export const QA_ARMY_API_ORIGIN = "https://api.qa.army";
export const CAPABILITY_REQUEST_EXIT_CODE = 2;

const runWorkspace = "/workspace";
const capabilityRequestBase = "https://github.com/QA-army/cli/issues/new";

const supportedCommands = [
  "prs approval-links", "prs list", "prs get", "prs cancel", "prs rerun", "prs promote", "prs amend-intent", "prs settings", "prs configure", "prs usage", "prs watch", "prs watch-update",
  "auth agent-register", "auth agent-claim", "auth status", "auth logout", "status", "logout", "signout",
  "setup", "create test",
  "workspaces list", "workspaces create", "workspaces get", "workspaces update", "workspaces archive", "workspaces unarchive", "workspaces delete", "workspaces star", "workspaces unstar",
  "builds list", "builds reserve", "builds complete", "builds import", "builds sources", "builds sources-connect", "builds sources-disconnect", "builds releases",
  "projects list", "projects create", "projects archive", "projects unarchive", "projects star", "projects unstar", "projects integrations", "projects test-accounts", "projects agent-email", "projects agent-email-prepare",
  "members list", "invitations create",
  "groups list", "groups get", "groups create", "groups update", "groups run", "groups add-test", "groups remove-test",
  "tests list", "tests get", "tests create", "tests update", "tests archive", "tests delete", "tests handoff-preview", "tests handoff-mappings", "tests schedules", "tests schedule", "tests schedule-set", "tests schedule-clear", "tests run", "tests run --group", "tests run --project", "tests run --integration", "tests run --parallel",
  "runs list", "runs create", "runs get", "runs start", "runs watch", "runs wait", "runs cancel", "runs evidence", "runs share", "runs unshare",
  "screen-graph crawl", "screen-graph get", "screen-graph journeys",
  "tests run --platform",
  "evidence open", "evidence download",
  "api-keys list", "api-keys create", "api-keys revoke",
  "memories questions", "memories answer", "memories list", "memories create", "memories update", "memories approve", "memories reject", "memories archive", "memories delete", "memories clear", "memories settings", "memories graph", "memories summary", "memories refresh-summary", "memories code-map", "memories sla", "memories sla-update", "memories ingest-signal", "memories import", "memories history",
  "signals send", "signals list",
  "bugs list", "bugs show", "bugs triage", "bugs fix", "bugs settings",
  ...ADR007_SUPPORTED_COMMANDS,
  "capabilities", "docs", "request capability",
] as const;

const requestedTestRunFlags = [
  "--local", "--env", "--environment", "--project-environment-id",
  "--url", "--mode", "--device-model", "--app-id", "--headed",
  "--browser", "--output", "--debug", "--system-prompt-file",
] as const;

const requestedCommands = [
  "agent init", "run (local browser)", "projects get", "projects update", "projects delete",
  "projects environments", "projects environments-create", "projects environments-delete",
  "projects credentials", "projects credentials-create", "projects files", "groups delete",
  "tests enable", "tests disable",
  ...requestedTestRunFlags.map((flag) => `tests run ${flag}`),
  "upload-app", "ci", "pr run-dynamic",
] as const;

const apiActions: Readonly<Record<string, readonly string[]>> = {
  prs: ["approval-links", "list", "get", "cancel", "rerun", "promote", "amend-intent", "settings", "configure", "usage", "watch", "watch-update"],
  builds: ["list", "reserve", "complete", "import", "sources", "sources-connect", "sources-disconnect", "releases"],
  memories: ["questions", "answer", "list", "create", "update", "approve", "reject", "archive", "delete", "clear", "settings", "graph", "summary", "refresh-summary", "code-map", "sla", "sla-update", "ingest-signal", "import", "history"],
  workspaces: ["list", "create", "get", "update", "archive", "unarchive", "delete", "star", "unstar"],
  projects: ["list", "create", "archive", "unarchive", "star", "unstar", "integrations", "test-accounts", "agent-email", "agent-email-prepare"],
  members: ["list"],
  invitations: ["create"],
  groups: ["list", "get", "create", "update", "run", "add-test", "remove-test"],
  tests: ["list", "get", "create", "update", "archive", "delete", "handoff-preview", "handoff-mappings", "schedules", "schedule", "schedule-set", "schedule-clear", "run"],
  evidence: ["open", "download"],
  runs: ["list", "create", "get", "start", "watch", "wait", "cancel", "evidence", "share", "unshare"],
  signals: ["send", "list"],
  bugs: ["list", "show", "triage", "fix", "settings"],
  ...ADR007_API_ACTIONS,
};

export interface CliIo {
  readonly out: (value: string) => void;
  readonly error: (value: string) => void;
}

export async function runCli(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: CliIo,
  request: typeof fetch = fetch,
  runWeb: RunWebTransport = new ExecutorInlineFunctionOnlyTransport(),
  commandRuntime?: CommandRuntime,
  credentialStoreOverride?: ApiKeyCredentialStore,
  agentAuth?: AgentAuthCommand,
  agentCredentialStoreOverride?: AgentCredentialStore,
  agentProtocolOverride?: AgentRegistrationProtocol,
  pendingClaim?: PendingClaimCommand,
): Promise<number> {
  try {
    if (args.includes("--api-key")) {
      throw new Error("API keys must not be provided in process arguments; use WorkOS agent registration or secret injection");
    }
    if (args.some((arg) => ["--secret", "--p8", "--private-key", "--service-account", "--token"].includes(arg))) {
      throw new Error("Build-source credentials must not be provided in process arguments; use --secret-env");
    }
    if (args.length === 1 && ["-V", "--version"].includes(args[0]!)) {
      io.out(QA_ARMY_CLI_VERSION);
      return 0;
    }
    if (args[0] === "help" || args.includes("-h") || args.includes("--help")) {
      const subject = args[0] === "help" ? args.slice(1) : args.filter((value) => value !== "-h" && value !== "--help");
      io.out(helpText(subject));
      return 0;
    }

    const json = args.includes("--json");
    const command = args.filter((value) => value !== "--json");
    if (command.length === 0) {
      io.out(helpText([]));
      return 0;
    }
    if (command[0] === "capabilities") {
      if (command.length !== 1) throw new Error("Usage: qa-army capabilities [--json]");
      io.out(JSON.stringify(capabilityInventory(), null, 2));
      return 0;
    }
    if (command[0] === "docs") {
      if (command.length > 3) throw new Error("Usage: qa-army docs [resource] [action] [--json]");
      const subject = command.slice(1).flatMap((part) => part.split(".")).filter(Boolean);
      const topic = subject.length === 0 ? "root" : subject.join(" ");
      io.out(JSON.stringify(docsPayload(topic, subject), null, 2));
      return 0;
    }
    if (command[0] === "request" && command[1] === "capability") {
      const capability = command.slice(2).join(" ").trim();
      if (!capability) throw new Error('Usage: qa-army request capability "command or feature"');
      return emitCapabilityRequest(io, capability);
    }

    const alias = rootAlias(command);
    if (alias) command.splice(0, command.length, ...alias);

    const requested = requestedCapability(command);
    if (requested) return emitCapabilityRequest(io, requested);

    if (command[0] === "web") {
      const binding = requiredRunBinding(environment);
      const result = await runWeb.execute(binding, await parseRunWebCommand(command.slice(1), runWorkspace));
      io.out(JSON.stringify(result ?? null, null, 2));
      return 0;
    }
    // Test endpoints apply only with QA_ARMY_TEST_ENV=1 and use their own keyring slot.
    const endpoints = agentEndpoints(environment);
    // In test mode every native credential slot is namespaced to test; production keys are never read or deleted.
    const credentialStore = credentialStoreOverride
      ?? new NativeApiKeyCredentialStore(undefined, endpoints.test ? TEST_ENV_API_KEY_ACCOUNT : undefined);
    // Profiles (QA_ARMY_PROFILE) get their own slot; test mode namespaces every slot to test.
    // Resolved after help/version/docs so an invalid profile is a clear command error.
    const identityAccount = agentIdentityAccount(environment.QA_ARMY_PROFILE);
    const agentCredentialStore = agentCredentialStoreOverride
      ?? new NativeAgentCredentialStore(undefined, endpoints.test
        ? identityAccount.replace(/^agent-identity/, TEST_ENV_IDENTITY_ACCOUNT) : identityAccount);
    const agentProtocol = agentProtocolOverride ?? new WorkosAgentRegistrationClient(request, undefined, endpoints);
    const authCommand = () => new WorkosAgentAuthCommand(agentProtocol, agentCredentialStore, undefined,
      new SystemVerificationUriOpener(undefined, undefined, undefined, endpoints.appOrigin), request,
      new NativePendingAgentClaimStore(agentCredentialStore.location.account), endpoints);
    if (command[0] === "auth" && command.length === 1) {
      io.out(helpText(["auth"]));
      return 0;
    }
    if (command[0] === "auth" && command[1] === "status" && command.length === 2) {
      return await authenticationStatus(environment, io, credentialStore, agentCredentialStore,
        pendingClaim ?? authCommand());
    }
    if (command[0] === "auth" && command[1] === "logout" && command.length === 2) {
      const pendingCommand = pendingClaim ?? authCommand();
      const [profileApiKey, agentIdentity, pendingAgentClaim] = await Promise.all([
        credentialStore.delete(),
        agentCredentialStore.withCredentialLock
          ? agentCredentialStore.withCredentialLock(() => agentCredentialStore.delete())
          : agentCredentialStore.delete(),
        pendingCommand.discardPending ? pendingCommand.discardPending() : Promise.resolve(false),
      ]);
      io.out(JSON.stringify({
        removed: { profile_api_key: profileApiKey, agent_identity: agentIdentity, pending_agent_claim: pendingAgentClaim },
        credential_stores: [credentialStore.location, agentCredentialStore.location],
      }, null, 2));
      return 0;
    }
    if (command[0] === "auth" && command[1] === "agent-register" && command.includes("--print-link")) {
      const options = readFlags(command.slice(2).filter((value) => value !== "--print-link"));
      onlyFlags(options, ["--email"]);
      const pendingCommand = pendingClaim ?? authCommand();
      io.out(JSON.stringify(await pendingCommand.start({ loginHint: required(options, "--email") }), null, 2));
      return 0;
    }
    if (command[0] === "auth" && command[1] === "agent-claim") {
      const options = readFlags(command.slice(2));
      onlyFlags(options, ["--new-link"]);
      const pendingCommand = pendingClaim ?? authCommand();
      if (options.has("--new-link")) {
        if (options.get("--new-link") !== "true") throw new Error("--new-link accepts only true");
        io.out(JSON.stringify(await pendingCommand.newLink(), null, 2));
        return 0;
      }
      io.out(JSON.stringify(await pendingCommand.complete({ productApiBaseUrl: agentApiOrigin(apiUrl(environment), environment) }), null, 2));
      return 0;
    }
    if (command[0] === "auth" && command[1] === "agent-register") {
      const options = readFlags(command.slice(2));
      onlyFlags(options, ["--email"]);
      const productApiBaseUrl = agentApiOrigin(apiUrl(environment), environment);
      const registration = agentAuth ?? authCommand();
      const result = await registration.registerAndClaim({
        loginHint: required(options, "--email"),
        productApiBaseUrl,
        onAwaitingUserCode: (receipt) => io.out(JSON.stringify(receipt, null, 2)),
      });
      io.out(JSON.stringify(result, null, 2));
      return 0;
    }

    const baseUrl = apiUrl(environment);
    if (command[0] === "setup") {
      const options = readFlags(command.slice(1));
      onlyFlags(options, ["--app-url", "--project-name", "--input", "--workspace"]);
      const credential = await apiCredential(environment, baseUrl, credentialStore, agentCredentialStore, agentProtocol);
      const receipt = await setupProject(new VenkatApi(baseUrl, credential, request, commandRuntime, endpoints.appOrigin), {
        appUrl: required(options, "--app-url"),
        projectName: required(options, "--project-name"),
        test: jsonObject(required(options, "--input")),
        ...(options.has("--workspace") ? { workspaceId: rawId(options, "--workspace", "wsp") } : {}),
      }, undefined, (started) => io.out(JSON.stringify(started, null, 2)));
      io.out(JSON.stringify(receipt, null, 2));
      return receipt.setup_status === "COMPLETED" && receipt.run_status === "PASSED" ? 0 : 1;
    }
    if (command[0] === "api-keys") {
      const [, action, ...flags] = command;
      if (!action) {
        io.out(helpText(["api-keys"]));
        return 0;
      }
      if (!["list", "create", "revoke"].includes(action)) {
        throw new Error(`Unknown command: api-keys ${action}`);
      }
      const token = requiredAccessToken(environment);
      const api = new VenkatApi(baseUrl, token, request, commandRuntime, endpoints.appOrigin);
      const options = readFlags(flags);
      const result = await executeApiKeys(api, action, options, credentialStore);
      io.out(JSON.stringify(result, null, 2));
      return 0;
    }

    if (command.length === 1) {
      io.out(helpText(command));
      return 0;
    }
    if (command[0] === "screen-graph") {
      if (!command[1] || !["crawl", "get", "journeys"].includes(command[1])) {
        throw new Error(`Unknown command: screen-graph ${command[1] ?? ""}`.trim());
      }
      const credential = await apiCredential(environment, baseUrl, credentialStore, agentCredentialStore, agentProtocol);
      const api = new VenkatApi(baseUrl, credential, request, commandRuntime, endpoints.appOrigin);
      return await runScreenGraphCommand(command.slice(1), api, io, commandRuntime ?? {
        now: () => performance.now(),
        sleep: (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); }),
      }, json);
    }
    if (command[0] === "create" && command[1] !== "test") {
      throw new Error(`Unknown command: ${command.slice(0, 2).join(" ")}`);
    }
    if (command[0] !== "create" && !apiActions[command[0]!]?.includes(command[1]!)) {
      throw new Error(`Unknown command: ${command.slice(0, 2).join(" ")}`);
    }

    const credential = await apiCredential(environment, baseUrl, credentialStore, agentCredentialStore, agentProtocol);
    const api = new VenkatApi(baseUrl, credential, request, commandRuntime, endpoints.appOrigin);
    if (command[0] === "create" && command[1] === "test") {
      const options = readFlags(command.slice(2));
      onlyFlags(options, ["--project", "--input", "--platform"]);
      const result = await execute(api, "tests", "create", options);
      io.out(JSON.stringify(result, null, 2));
      return 0;
    }
    if (command[0] === "tests" && command[1] === "run") {
      return await executeTestRun(api, command.slice(2), io);
    }

    const [resource, action, ...flags] = command;
    if (!resource || !action) {
      io.out(helpText(resource ? [resource] : []));
      return 0;
    }
    const options = readFlags(flags);
    const result = await execute(api, resource, action, options, environment);
    io.out(JSON.stringify(result, null, 2));
    return resource === "groups" && action === "run" && (result as {status?:string}).status === "INCOMPLETE" ? 1 : 0;
  } catch (error) {
    io.error(error instanceof Error ? error.message : "QA.army CLI failed");
    return 1;
  }
}

async function authenticationStatus(
  environment: Readonly<Record<string, string | undefined>>,
  io: CliIo,
  profileStore: ApiKeyCredentialStore,
  agentStore: AgentCredentialStore,
  pendingClaim?: PendingClaimCommand,
): Promise<number> {
  if (environment.QA_ARMY_API_KEY && !validApiKey(environment.QA_ARMY_API_KEY)) {
    throw new Error("QA_ARMY_API_KEY is invalid");
  }
  const injectedAccessToken = accessToken(environment);
  const shouldReadNativeStores = !environment.QA_ARMY_API_KEY && !injectedAccessToken;
  const profileCredential = shouldReadNativeStores ? await profileStore.get() : undefined;
  const agentCredential = shouldReadNativeStores && !profileCredential ? await agentStore.get() : undefined;
  const source = environment.QA_ARMY_API_KEY
    ? "environment"
    : injectedAccessToken ? "access_token"
    : profileCredential ? "native_credential_store"
    : agentCredential ? "agent_identity" : "none";
  const location = source === "agent_identity" ? agentStore.location : profileStore.location;
  // A claim in flight is reported so a status -> agent-register loop never orphans a sent link.
  const pending = source === "none" && pendingClaim?.pendingStatus ? await pendingClaim.pendingStatus() : undefined;
  io.out(JSON.stringify({ authenticated: source !== "none", source, credential_store: location,
    ...(pending ? { pending_agent_claim: { ...pending, next: pending.registration_expired
      ? "qa-army auth agent-register --email <login-email> --print-link (the registration expired; this starts a new one)"
      : pending.link_expired
        ? "qa-army auth agent-claim --new-link true" : "qa-army auth agent-claim (enter the relayed code)" } } : {}) }, null, 2));
  return source === "none" ? 1 : 0;
}

async function executeApiKeys(
  api: VenkatApi,
  action: string,
  flags: ReadonlyMap<string, string>,
  store: ApiKeyCredentialStore,
) {
  if (action === "list") {
    onlyFlags(flags, []);
    return api.operation("/v1/api-keys");
  }
  if (action === "create") {
    onlyFlags(flags, ["--input"]);
    const response = createdApiKey(await api.operation("/v1/api-keys", "POST", jsonObject(required(flags, "--input"))));
    try {
      await store.set(response.secret);
    } catch {
      try {
        await api.operation(`/v1/api-keys/${encodeURIComponent(String(response.apiKey.id))}`, "DELETE");
      } catch {
        // The native-store failure is actionable; revocation is best effort.
      }
      throw new Error("The native operating-system credential store could not save the API key");
    }
    return { api_key: response.apiKey, credential_store: store.location };
  }
  if (action === "revoke") {
    onlyFlags(flags, ["--key"]);
    const keyId = rawId(flags, "--key", "key");
    await api.operation(`/v1/api-keys/${encodeURIComponent(keyId)}`, "DELETE");
    return { revoked: true, api_key_id: keyId };
  }
  throw new Error("Unknown API-key command");
}

async function apiCredential(
  environment: Readonly<Record<string, string | undefined>>,
  baseUrl: string,
  profileStore: ApiKeyCredentialStore,
  agentStore: AgentCredentialStore,
  agentProtocol: AgentRegistrationProtocol,
): Promise<string | WorkosAgentAccessTokenProvider> {
  const override = environment.QA_ARMY_API_KEY;
  if (override) {
    if (!validApiKey(override)) throw new Error("QA_ARMY_API_KEY is invalid");
    return override;
  }
  const injected = accessToken(environment);
  if (injected) return injected;
  if (baseUrl !== agentEndpoints(environment).apiOrigin) {
    throw new Error(`Native credentials may only be sent to ${agentEndpoints(environment).apiOrigin}; inject a credential explicitly for an alternate API`);
  }
  const stored = await profileStore.get();
  if (stored) return stored;
  const agentCredential = await agentStore.get();
  if (agentCredential) {
    agentApiOrigin(baseUrl, environment);
    return new WorkosAgentAccessTokenProvider(agentStore, agentProtocol, Date.now, agentCredential);
  }
  throw new Error("No QA.army credential is available; run qa-army auth agent-register first");
}

async function executeTestRun(api: VenkatApi, args: readonly string[], io: CliIo): Promise<number> {
  const requestedFlag = requestedTestRunFlag(args);
  if (requestedFlag) return emitCapabilityRequest(io, `tests run ${requestedFlag}`);

  const wait = args.includes("--wait");
  const positional = args[0]?.startsWith("--") ? undefined : args[0];
  const flagArgs = args.filter((value, index) => value !== "--wait" && value !== "--remote" && !(index === 0 && positional));
  const options = readFlags(flagArgs);
  if (options.has("--platform") && (options.has("--group") || options.has("--project") || options.has("--integration"))) {
    throw new Error("--platform applies to a single Test Run. Omit it for a Group or Project run");
  }
  if (options.has("--group")) {
    if (positional || options.has("--test")) {
      throw new Error("Pass either --test or --group, not both");
    }
    onlyFlags(options, ["--group", "--project", "--parallel", "--request-key", "--timeout", "--interval"]);
    const groupId = rawId(options, "--group", "tgr");
    let projectId = options.has("--project") ? rawId(options, "--project", "prj") : undefined;
    if (!projectId) {
      const groupReceipt = record(await api.operation(`/v1/test-groups/${encodeURIComponent(groupId)}`), "QA.army returned an invalid Test Group");
      const group = record(groupReceipt.test_group, "QA.army returned an invalid Test Group");
      projectId = validateId(String(group.project_id ?? ""), "prj", "project ID");
    }
    const seen = new Set<string>();
    const selection: { test_id: string; version: number }[] = [];
    let before: string | undefined;
    while (true) {
      const query = new URLSearchParams({ group_id: groupId, limit: "100" });
      if (before) query.set("before", before);
      const page = record(await api.operation(`/v1/projects/${encodeURIComponent(projectId)}/tests?${query.toString()}`), "QA.army returned an invalid Tests list");
      const tests = Array.isArray(page.tests) ? page.tests : [];
      for (const candidate of tests) {
        const entry = record(candidate, "QA.army returned an invalid Test summary");
        if (entry.enabled !== true) continue;
        if (entry.archived_at !== undefined && entry.archived_at !== null) continue;
        const matchesPrimary = entry.group_id === groupId;
        const matchesMany = Array.isArray(entry.group_ids) && entry.group_ids.some((gid) => gid === groupId);
        if (!matchesPrimary && !matchesMany) continue;
        const testId = validateId(String(entry.id ?? ""), "tst", "test ID");
        if (seen.has(testId)) continue;
        seen.add(testId);
        const ver = Number(entry.version);
        if (!Number.isSafeInteger(ver) || ver < 1) throw new Error("QA.army returned an invalid Test version");
        selection.push({ test_id: testId, version: ver });
      }
      if (page.has_more === true && typeof page.next_before === "string" && page.next_before) {
        before = page.next_before;
      } else {
        break;
      }
    }
    if (selection.length === 0) throw new Error("No enabled Tests belong to this Test Group");
    if (selection.length > 20) throw new Error("Group Run supports up to 20 enabled Tests; pass an explicit selection to qa-army groups run");
    const parallel = options.has("--parallel") ? positiveInteger(required(options, "--parallel"), "--parallel", 20) : undefined;
    const requestKey = options.get("--request-key") ?? randomUUID();
    if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(requestKey)) throw new Error("--request-key must be 8-128 safe characters");
    const receipt = await runGroup(api, { project_id: projectId, group_id: groupId, request_key: requestKey, selection, ...(parallel !== undefined ? { parallel } : {}) });
    if (!wait || receipt.status !== "DISPATCHED") {
      io.out(JSON.stringify(receipt, null, 2));
      return receipt.status === "DISPATCHED" ? 0 : 1;
    }
    const timeout = optionalDuration(options, "--timeout", 15 * 60_000, 1_000, 60 * 60_000);
    const interval = optionalDuration(options, "--interval", 1_000, 100, 30_000);
    const children = (receipt.children ?? []) as readonly { run_id?: unknown }[];
    const terminalRuns = await Promise.all(children.map((child) => api.wait(validateId(String(child.run_id ?? ""), "run", "run ID"), timeout, interval)));
    const allPassed = terminalRuns.every((run) => run.status === "PASSED");
    io.out(JSON.stringify({
      command_status: "COMPLETED",
      ...receipt,
      runs: terminalRuns,
    }, null, 2));
    return allPassed ? 0 : 1;
  }
  if (options.has("--project") || options.has("--integration")) {
    if (positional || options.has("--test")) {
      throw new Error("Pass either --test or --project, not both");
    }
    onlyFlags(options, ["--project", "--integration", "--parallel", "--request-key", "--timeout", "--interval"]);
    const projectId = rawId(options, "--project", "prj");
    let groupIds: string[] | undefined;
    if (options.has("--integration")) {
      const integrationId = rawId(options, "--integration", "int");
      const watchReceipt = record(await api.operation(`/v1/integrations/${encodeURIComponent(integrationId)}/deployment-watch`), "QA.army returned an invalid deployment watch");
      const watch = record(watchReceipt.deployment_watch, "QA.army returned an invalid deployment watch");
      if (watch.project_id !== undefined && watch.project_id !== projectId) {
        throw new Error("Integration deployment watch belongs to a different Project");
      }
      const rawGroupIds = Array.isArray(watch.test_group_ids) ? watch.test_group_ids : [];
      const uniqueGroups = [...new Set(rawGroupIds.map((gid) => validateId(String(gid ?? ""), "tgr", "test group ID")))];
      if (uniqueGroups.length === 0) throw new Error("Integration deployment watch has no configured Regression Test Groups");
      groupIds = uniqueGroups;
    }
    const groupSet = groupIds ? new Set(groupIds) : null;
    const seen = new Set<string>();
    const selection: { test_id: string; version: number }[] = [];
    let before: string | undefined;
    while (true) {
      const query = new URLSearchParams({ limit: "100" });
      if (before) query.set("before", before);
      const page = record(await api.operation(`/v1/projects/${encodeURIComponent(projectId)}/tests?${query.toString()}`), "QA.army returned an invalid Tests list");
      const tests = Array.isArray(page.tests) ? page.tests : [];
      for (const candidate of tests) {
        const entry = record(candidate, "QA.army returned an invalid Test summary");
        if (entry.enabled !== true) continue;
        if (entry.archived_at !== undefined && entry.archived_at !== null) continue;
        if (groupSet) {
          const matchesPrimary = typeof entry.group_id === "string" && groupSet.has(entry.group_id);
          const matchesMany = Array.isArray(entry.group_ids) && entry.group_ids.some((gid) => typeof gid === "string" && groupSet.has(gid));
          if (!matchesPrimary && !matchesMany) continue;
        }
        const testId = validateId(String(entry.id ?? ""), "tst", "test ID");
        if (seen.has(testId)) continue;
        seen.add(testId);
        const ver = Number(entry.version);
        if (!Number.isSafeInteger(ver) || ver < 1) throw new Error("QA.army returned an invalid Test version");
        selection.push({ test_id: testId, version: ver });
      }
      if (page.has_more === true && typeof page.next_before === "string" && page.next_before) {
        before = page.next_before;
      } else {
        break;
      }
    }
    if (selection.length === 0) {
      throw new Error(groupSet ? "No enabled Tests belong to the Regression Test Groups" : "No enabled Tests belong to this Project");
    }
    if (selection.length > 50) throw new Error("Project Run supports up to 50 enabled Tests");
    const parallel = options.has("--parallel")
      ? positiveInteger(required(options, "--parallel"), "--parallel", 50)
      : Math.min(selection.length, 25);
    const requestKey = options.get("--request-key") ?? randomUUID();
    if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(requestKey)) throw new Error("--request-key must be 8-128 safe characters");
    const receipt = await runProject(api, {
      project_id: projectId,
      ...(groupIds ? { group_ids: groupIds } : {}),
      request_key: requestKey,
      selection,
      parallel,
    });
    if (!wait || receipt.status !== "DISPATCHED") {
      io.out(JSON.stringify(receipt, null, 2));
      return receipt.status === "DISPATCHED" ? 0 : 1;
    }
    const timeout = optionalDuration(options, "--timeout", 15 * 60_000, 1_000, 60 * 60_000);
    const interval = optionalDuration(options, "--interval", 1_000, 100, 30_000);
    const children = (receipt.children ?? []) as readonly { run_id?: unknown }[];
    const terminalRuns = await Promise.all(children.map((child) => api.wait(validateId(String(child.run_id ?? ""), "run", "run ID"), timeout, interval)));
    const allPassed = terminalRuns.every((run) => run.status === "PASSED");
    io.out(JSON.stringify({
      command_status: "COMPLETED",
      ...receipt,
      runs: terminalRuns,
    }, null, 2));
    return allPassed ? 0 : 1;
  }
  onlyFlags(options, ["--test", "--timeout", "--interval", "--platform"]);
  const testId = validateId(positional ?? required(options, "--test"), "tst", "test ID");
  const platform = options.has("--platform") ? parseExecutionPlatform(required(options, "--platform")) : undefined;
  const created = platform ? await api.create(testId, platform) : await api.create(testId);
  const started = await api.start(created.id);
  if (!wait) {
    io.out(JSON.stringify({ command_status: "STARTED", run: started }, null, 2));
    return 0;
  }
  const timeout = optionalDuration(options, "--timeout", 15 * 60_000, 1_000, 60 * 60_000);
  const interval = optionalDuration(options, "--interval", 1_000, 100, 30_000);
  const terminal = await api.wait(started.id, timeout, interval);
  io.out(JSON.stringify({ command_status: "COMPLETED", run: terminal }, null, 2));
  return terminal.status === "PASSED" ? 0 : 1;
}

async function execute(
  api: VenkatApi,
  resource: string,
  action: string,
  flags: ReadonlyMap<string, string>,
  environment: Readonly<Record<string, string | undefined>> = {},
) {
  const input = () => jsonObject(required(flags, "--input"));
  const version = () => positiveInteger(required(flags, "--version"), "--version");
  if(resource==='prs'){
    if(action==='approval-links'){onlyFlags(flags,['--project']);return api.operation(`/v1/projects/${id(flags,'--project','prj')}/pr-approval-links`);}
    if(action==='watch'){onlyFlags(flags,['--integration']);return api.operation(`/v1/integrations/${id(flags,'--integration','int')}/deployment-watch`);}
    if(action==='watch-update'){onlyFlags(flags,['--integration','--input']);return api.operation(`/v1/integrations/${id(flags,'--integration','int')}/deployment-watch`,'PUT',input());}
    if(action==='list'){onlyFlags(flags,['--project']);return api.operation(`/v1/projects/${id(flags,'--project','prj')}/pr-verifications`);}
    if(action==='usage'){onlyFlags(flags,['--workspace']);return api.operation(`/v1/workspaces/${id(flags,'--workspace','wsp')}/pr-usage`);}
    if(action==='settings'){onlyFlags(flags,['--integration']);return api.operation(`/v1/integrations/${id(flags,'--integration','int')}/dynamic-tests`);}
    if(action==='get'){onlyFlags(flags,['--verification']);return api.operation(`/v1/pr-verifications/${id(flags,'--verification','prv')}`);}
    onlyFlags(flags,action==='configure'?['--integration','--input','--request-key']:action==='amend-intent'?['--verification','--input','--request-key']:action==='promote'?['--verification','--test','--group','--request-key']:['--verification','--request-key']);
    const key=required(flags,'--request-key');if(!/^[A-Za-z0-9_.:-]{8,128}$/.test(key))throw new Error('--request-key must be 8-128 safe characters');
    if(action==='configure')return api.operation(`/v1/integrations/${id(flags,'--integration','int')}/dynamic-tests`,'PUT',input(),undefined,key);
    if(action==='amend-intent')return api.operation(`/v1/pr-verifications/${id(flags,'--verification','prv')}/amend-intent`,'POST',input(),undefined,key);
    return api.operation(`/v1/pr-verifications/${id(flags,'--verification','prv')}/${action}`,'POST',action==='promote'?{test_id:id(flags,'--test','tst'),group_id:id(flags,'--group','tgr')}:{},undefined,key);
  }
  if(resource==='memories'){
    const path=`/v1/projects/${id(flags,'--project','prj')}/memory`;
    if(action==='questions'){onlyFlags(flags,['--project','--day']);const day=flags.get('--day');if(day&&!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('--day must use YYYY-MM-DD');return api.operation(path+'/clarifications'+(day?'/'+day:''));}
    if(action==='answer'){onlyFlags(flags,['--project','--input']);return api.operation(path+'/clarifications','POST',input());}
    if(action==='list'){
      onlyFlags(flags,['--project','--layer']);
      const layerRaw=flags.get('--layer')?.trim().toLowerCase();
      if(layerRaw!==undefined&&!['business','technical'].includes(layerRaw))throw new Error('--layer must be business or technical');
      const res=await api.operation(path) as {records?: Array<{intent_layer?:string;kind?:string;category?:string}>;[k:string]:unknown};
      if(!layerRaw||!Array.isArray(res?.records))return res;
      const targetLayer=layerRaw==='business'?'BUSINESS_INTENT':'TECHNICAL_INTENT';
      const filtered=res.records.filter((r)=>{const inferred=r.intent_layer??(['REQUIREMENT','GUIDANCE'].includes(String(r.kind))||['PRODUCT_BEHAVIOR','PROJECT_GUIDANCE'].includes(String(r.category))?'BUSINESS_INTENT':'TECHNICAL_INTENT');return inferred===targetLayer;});
      return {...res,records:filtered};
    }
    if(['graph','summary','code-map','sla'].includes(action)){onlyFlags(flags,['--project']);return api.operation(path+`/${action}`);}
    if(action==='refresh-summary'){onlyFlags(flags,['--project']);return api.operation(path+'/summary/refresh','POST',{});}
    if(action==='sla-update'){onlyFlags(flags,['--project','--input']);return api.operation(path+'/sla','PUT',input());}
    if(action==='ingest-signal'){
      onlyFlags(flags,['--project','--input','--request-key']);
      const key=required(flags,'--request-key');if(!/^[A-Za-z0-9_.:-]{8,128}$/.test(key))throw new Error('--request-key must be 8-128 safe characters');
      return api.operation(path+'/signals','POST',input(),undefined,key);
    }
    if(action==='clear'){onlyFlags(flags,['--project']);return api.operation(path,'DELETE');}
    if(action==='history'){onlyFlags(flags,['--project']);return api.operation(path+'/history','POST',{});}
    if(['create','import','settings'].includes(action)){onlyFlags(flags,['--project','--input']);return api.operation(path+(action==='create'?'':action==='import'?'/imports':'/settings'),action==='settings'?'PATCH':'POST',input());}
    onlyFlags(flags,['--project','--memory','--version',...(action==='update'?['--input']:[])]);
    const recordPath=path+`/${id(flags,'--memory','mem')}`;
    return api.operation(recordPath,action==='update'?'PATCH':'POST',action==='update'?{...input(),revision:version()}:{revision:version(),decision:action==='approve'?'APPROVED':action==='reject'?'REJECTED':'ARCHIVED'});
  }
  const adr007 = await executeAdr007Command(api, resource, action, flags);
  if (adr007.handled) return adr007.result;
  switch (`${resource}.${action}`) {
    case "builds.list": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds`);
    case "builds.reserve": {
      onlyFlags(flags, ["--project", "--input", "--request-key"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds`, "POST", input(), undefined, key);
    }
    case "builds.complete": onlyFlags(flags, ["--build"]); return api.operation(`/v1/builds/${id(flags, "--build", "nbd")}/complete`, "POST", {});
    case "builds.import": {
      onlyFlags(flags, ["--project", "--request-key", "--input", "--source", "--app-id", "--project-number", "--build-id", "--display-version", "--build-version", "--platform"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      const rawBody = flags.has("--input")
        ? input()
        : {
            source: required(flags, "--source"),
            ...(flags.has("--app-id") ? { app_id: required(flags, "--app-id") } : {}),
            ...(flags.has("--project-number") ? { project_number: required(flags, "--project-number") } : {}),
            ...(flags.has("--build-id") ? { build_id: required(flags, "--build-id") } : {}),
            ...(flags.has("--display-version") ? { display_version: required(flags, "--display-version") } : {}),
            ...(flags.has("--build-version") ? { build_version: required(flags, "--build-version") } : {}),
            ...(flags.has("--platform") ? { platform: required(flags, "--platform") } : {}),
          };
      const source = rawBody.source;
      if (source !== "firebase_app_distribution" && source !== "apple_testflight") {
        throw new Error("--source must be firebase_app_distribution or apple_testflight");
      }
      if (rawBody.platform !== undefined && !["ios", "android", "desktop"].includes(String(rawBody.platform))) {
        throw new Error("--platform must be ios, android, or desktop");
      }
      for (const forbidden of [
        "api_key",
        "apiKey",
        "secret",
        "p8",
        "private_key",
        "privateKey",
        "token",
        "binary_download_uri",
        "binaryDownloadUri",
        "download_url",
        "downloadUrl",
        "signed_url",
        "signedUrl",
      ]) {
        if (forbidden in rawBody) throw new Error(`Field "${forbidden}" must never be passed to builds import`);
      }
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds/import`, "POST", rawBody, undefined, key);
    }
    case "builds.sources": {
      onlyFlags(flags, ["--project"]);
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds/sources`);
    }
    case "builds.sources-connect": {
      onlyFlags(flags, ["--project", "--provider", "--label", "--key-id", "--issuer-id", "--app-id", "--fad-app-id", "--project-number", "--bundle-id", "--secret-env"]);
      const providerId = required(flags, "--provider");
      if (providerId !== "firebase_app_distribution" && providerId !== "apple_testflight") {
        throw new Error("--provider must be firebase_app_distribution or apple_testflight");
      }
      const secretEnvName = flags.get("--secret-env") ?? "QA_ARMY_BUILD_SOURCE_SECRET";
      if (!/^[A-Z_][A-Z0-9_]{1,127}$/.test(secretEnvName)) {
        throw new Error("--secret-env must name an uppercase environment variable (e.g. QA_ARMY_BUILD_SOURCE_SECRET)");
      }
      const secretValue = environment[secretEnvName]?.trim();
      if (!secretValue || secretValue.length < 6 || secretValue.length > 16384) {
        throw new Error(`Environment variable ${secretEnvName} must hold the build-source credential (6-16384 chars); never pass secrets in CLI flags`);
      }
      const body: Record<string, unknown> = {
        provider_id: providerId,
        api_key: secretValue,
        ...(flags.has("--label") ? { label: required(flags, "--label") } : {}),
        ...(flags.has("--key-id") ? { key_id: required(flags, "--key-id") } : {}),
        ...(flags.has("--issuer-id") ? { issuer_id: required(flags, "--issuer-id") } : {}),
        ...(flags.has("--app-id") ? { app_id: required(flags, "--app-id") } : {}),
        ...(flags.has("--fad-app-id") ? { fad_app_id: required(flags, "--fad-app-id") } : {}),
        ...(flags.has("--project-number") ? { project_number: required(flags, "--project-number") } : {}),
        ...(flags.has("--bundle-id") ? { bundle_id: required(flags, "--bundle-id") } : {}),
      };
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds/sources`, "POST", body);
    }
    case "builds.sources-disconnect": {
      onlyFlags(flags, ["--project", "--provider"]);
      const providerId = required(flags, "--provider");
      if (providerId !== "firebase_app_distribution" && providerId !== "apple_testflight") {
        throw new Error("--provider must be firebase_app_distribution or apple_testflight");
      }
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds/sources/${encodeURIComponent(providerId)}`, "DELETE");
    }
    case "builds.releases": {
      onlyFlags(flags, ["--project", "--provider", "--app-id", "--project-number", "--version", "--limit"]);
      const providerId = required(flags, "--provider");
      if (providerId !== "firebase_app_distribution" && providerId !== "apple_testflight") {
        throw new Error("--provider must be firebase_app_distribution or apple_testflight");
      }
      const qs = new URLSearchParams();
      if (flags.has("--app-id")) qs.set("app_id", required(flags, "--app-id"));
      if (flags.has("--project-number")) qs.set("project_number", required(flags, "--project-number"));
      if (flags.has("--version")) qs.set("version", required(flags, "--version"));
      if (flags.has("--limit")) qs.set("limit", String(positiveInteger(required(flags, "--limit"), "--limit", 100)));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds/sources/${encodeURIComponent(providerId)}/releases${suffix}`);
    }
    case "signals.send": {
      onlyFlags(flags, ["--project", "--message", "--persona", "--source", "--request-key"]);
      const key = flags.get("--request-key");
      if (key !== undefined && !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return api.operation(
        `/v1/projects/${id(flags, "--project", "prj")}/signals`,
        "POST",
        {
          message: required(flags, "--message"),
          ...(flags.has("--persona") ? { persona_id: rawId(flags, "--persona", "per") } : {}),
          ...(flags.has("--source") ? { source: required(flags, "--source") } : {}),
        },
        undefined,
        key,
      );
    }
    case "signals.list": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/signals`);
    case "bugs.list": {
      onlyFlags(flags, ["--project", "--state-group", "--category", "--severity"]);
      const qs = new URLSearchParams();
      if (flags.has("--state-group")) qs.set("stateGroup", required(flags, "--state-group"));
      if (flags.has("--category")) qs.set("category", required(flags, "--category"));
      if (flags.has("--severity")) qs.set("severity", required(flags, "--severity"));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/bugs${suffix}`);
    }
    case "bugs.show": {
      onlyFlags(flags, ["--project", "--bug"]);
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/bugs/${encodeURIComponent(bugRef(flags))}`);
    }
    case "bugs.triage": {
      onlyFlags(flags, ["--project", "--bug", "--action", "--severity", "--snoozed-until", "--duplicate-of"]);
      const triageAction = required(flags, "--action");
      if (!["accept", "ignore", "snooze", "mark_duplicate", "resolve", "reopen"].includes(triageAction)) {
        throw new Error("--action must be accept, ignore, snooze, mark_duplicate, resolve, or reopen");
      }
      const severity = flags.get("--severity");
      if (severity !== undefined && !["P0", "P1", "P2", "P3"].includes(severity)) {
        throw new Error("--severity must be P0, P1, P2, or P3");
      }
      return api.operation(
        `/v1/projects/${id(flags, "--project", "prj")}/bugs/${encodeURIComponent(bugRef(flags))}`,
        "PATCH",
        {
          action: triageAction,
          ...(severity ? { severity } : {}),
          ...(flags.has("--snoozed-until") ? { snoozedUntil: required(flags, "--snoozed-until") } : {}),
          ...(flags.has("--duplicate-of") ? { duplicateOfBugId: rawId(flags, "--duplicate-of", "bug") } : {}),
        },
      );
    }
    case "bugs.fix": {
      onlyFlags(flags, ["--project", "--bug", "--request-key", "--target-mode"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      const targetMode = flags.get("--target-mode");
      if (targetMode !== undefined && targetMode !== "PR_HEAD" && targetMode !== "DEFAULT_BRANCH") {
        throw new Error("--target-mode must be PR_HEAD or DEFAULT_BRANCH");
      }
      return api.operation(
        `/v1/projects/${id(flags, "--project", "prj")}/bugs/${encodeURIComponent(bugRef(flags))}/fix`,
        "POST",
        targetMode ? { targetMode } : {},
        undefined,
        key,
      );
    }
    case "bugs.settings": {
      onlyFlags(flags, ["--project", "--continue-on-assertion-failure", "--auto-fix-p0-p1-pr-regressions"]);
      const cont = optionalBooleanFlag(flags, "--continue-on-assertion-failure");
      const autoFix = optionalBooleanFlag(flags, "--auto-fix-p0-p1-pr-regressions");
      if (cont === undefined || autoFix === undefined) {
        throw new Error("Both --continue-on-assertion-failure and --auto-fix-p0-p1-pr-regressions (true|false) are required");
      }
      return api.operation(
        `/v1/projects/${id(flags, "--project", "prj")}/settings/bugs`,
        "PATCH",
        {
          continueOnAssertionFailure: cont === "true",
          autoFixP0P1PrRegressions: autoFix === "true",
        },
      );
    }
    case "workspaces.list": onlyFlags(flags, ["--include-archived"]); {
      const inc = optionalBooleanFlag(flags, "--include-archived");
      return api.operation(inc === undefined ? "/v1/workspaces" : `/v1/workspaces?include_archived=${inc}`);
    }
    case "workspaces.create": onlyFlags(flags, ["--input"]); return api.operation("/v1/workspaces", "POST", input());
    case "workspaces.get": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}`);
    case "workspaces.update": onlyFlags(flags, ["--workspace", "--input"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}`, "PATCH", input());
    case "workspaces.archive": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/archive`, "PUT");
    case "workspaces.unarchive": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/archive`, "DELETE");
    case "workspaces.delete": {
      onlyFlags(flags, ["--workspace"]);
      const workspaceId = rawId(flags, "--workspace", "wsp");
      await api.operation(`/v1/workspaces/${encodeURIComponent(workspaceId)}`, "DELETE");
      return { deleted: true, workspace_id: workspaceId };
    }
    case "workspaces.star": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/star`, "PUT");
    case "workspaces.unstar": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/star`, "DELETE");
    case "projects.list": onlyFlags(flags, ["--workspace", "--include-archived"]); {
      const inc = optionalBooleanFlag(flags, "--include-archived");
      return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/projects${inc === undefined ? "" : `?include_archived=${inc}`}`);
    }
    case "projects.create": onlyFlags(flags, ["--workspace", "--input"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/projects`, "POST", input());
    case "projects.archive": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/archive`, "PUT");
    case "projects.unarchive": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/archive`, "DELETE");
    case "projects.star": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/star`, "PUT");
    case "projects.integrations": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/integrations`);
    case "projects.test-accounts": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/test-accounts`);
    case "projects.agent-email": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/agent-email`);
    case "projects.agent-email-prepare": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/agent-email/prepare`, "POST", {});
    case "projects.unstar": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/star`, "DELETE");
    case "members.list": onlyFlags(flags, ["--workspace"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/members`);
    case "invitations.create": onlyFlags(flags, ["--workspace", "--input"]); return api.operation(`/v1/workspaces/${id(flags, "--workspace", "wsp")}/invitations`, "POST", input());
    case "groups.run": {
      onlyFlags(flags, ["--project", "--group", "--request-key", "--input"]);
      const body = input();
      return runGroup(api, {project_id:rawId(flags,"--project","prj"),group_id:rawId(flags,"--group","tgr"),request_key:required(flags,"--request-key"),selection:body.selection} as GroupRunInput);
    }
    case "groups.list": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/test-groups`);
    case "groups.create": onlyFlags(flags, ["--project", "--input"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/test-groups`, "POST", input());
    case "groups.get": onlyFlags(flags, ["--group"]); return api.operation(`/v1/test-groups/${id(flags, "--group", "tgr")}`);
    case "groups.update": onlyFlags(flags, ["--group", "--version", "--input"]); return api.operation(`/v1/test-groups/${id(flags, "--group", "tgr")}`, "PATCH", input(), version());
    case "groups.add-test": onlyFlags(flags, ["--group", "--test"]); return api.operation(`/v1/test-groups/${id(flags, "--group", "tgr")}/tests`, "POST", { test_id: rawId(flags, "--test", "tst") });
    case "groups.remove-test": onlyFlags(flags, ["--group", "--test"]); return api.operation(`/v1/test-groups/${id(flags, "--group", "tgr")}/tests/${id(flags, "--test", "tst")}`, "DELETE");
    case "tests.list": {
      onlyFlags(flags, ["--project", "--include-archived", "--group", "--limit", "--before"]);
      const query = new URLSearchParams();
      const inc = optionalBooleanFlag(flags, "--include-archived");
      if (inc !== undefined) query.set("include_archived", inc);
      const groupId = flags.has("--group") ? rawId(flags, "--group", "tgr") : undefined;
      if (groupId !== undefined) query.set("group_id", groupId);
      if (flags.has("--limit")) query.set("limit", String(positiveInteger(required(flags, "--limit"), "--limit", 100)));
      if (flags.has("--before")) query.set("before", required(flags, "--before"));
      const qs = query.toString();
      const result = await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/tests${qs ? `?${qs}` : ""}`);
      if (groupId !== undefined && result && typeof result === "object" && !Array.isArray(result)) {
        const payload = result as Record<string, unknown>;
        if (Array.isArray(payload.tests)) {
          const filtered = payload.tests.filter((candidate) => {
            if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
            const entry = candidate as Record<string, unknown>;
            if (entry.group_id === undefined && entry.group_ids === undefined) return true;
            return entry.group_id === groupId || (Array.isArray(entry.group_ids) && entry.group_ids.includes(groupId));
          });
          return { ...payload, tests: filtered };
        }
      }
      return result;
    }
    case "tests.create": {
      onlyFlags(flags, ["--project", "--input", "--platform"]);
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/tests`, "POST", applyPlatformFlag(input(), flags.get("--platform")));
    }
    case "tests.get": onlyFlags(flags, ["--test"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}`);
    case "tests.update": onlyFlags(flags, ["--test", "--version", "--input"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}`, "PUT", input(), version());
    case "tests.archive": onlyFlags(flags, ["--test", "--version"]); await api.operation(`/v1/tests/${id(flags, "--test", "tst")}`, "DELETE", undefined, version()); return { archived: true };
    case "tests.handoff-preview": {
      onlyFlags(flags, ["--test", "--source-test", "--mode", "--version", "--force-replan"]);
      const testId = id(flags, "--test", "tst");
      const body: Record<string, unknown> = {};
      if (flags.has("--source-test")) body.source_test_id = rawId(flags, "--source-test", "tst");
      if (flags.has("--mode")) {
        const mode = required(flags, "--mode");
        if (mode !== "REUSED_EXISTING_STATE" && mode !== "EXECUTED_SOURCE_PREFIX") {
          throw new Error("--mode must be REUSED_EXISTING_STATE or EXECUTED_SOURCE_PREFIX");
        }
        body.mode = mode;
      }
      if (flags.has("--force-replan")) body.force_replan = flags.get("--force-replan") !== "false";
      const expectedVersion = flags.has("--version") ? version() : undefined;
      return api.operation(`/v1/tests/${testId}/handoff-preview`, "POST", body, expectedVersion);
    }
    case "tests.handoff-mappings": onlyFlags(flags, ["--test"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}/handoff-mappings`);
    case "tests.schedules": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/schedules`);
    case "tests.schedule": onlyFlags(flags, ["--test"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}/schedule`);
    case "tests.schedule-set": {
      onlyFlags(flags, ["--test", "--every-minutes"]);
      const minutes = positiveInteger(required(flags, "--every-minutes"), "--every-minutes", 10_080);
      return api.operation(`/v1/tests/${id(flags, "--test", "tst")}/schedule`, "PUT", { interval_minutes: minutes });
    }
    case "tests.schedule-clear": {
      onlyFlags(flags, ["--test"]);
      const testId = id(flags, "--test", "tst");
      await api.operation(`/v1/tests/${testId}/schedule`, "DELETE");
      return { cleared: true, test_id: decodeURIComponent(testId) };
    }
    case "tests.delete": {
      onlyFlags(flags, ["--test"]);
      const testId = id(flags, "--test", "tst");
      const detail = record(await api.operation(`/v1/tests/${testId}`), "QA.army returned an invalid Test");
      const test = record(detail.test, "QA.army returned an invalid Test");
      const currentVersion = test.version;
      if (!Number.isSafeInteger(currentVersion) || Number(currentVersion) < 1) throw new Error("QA.army returned an invalid Test");
      await api.operation(`/v1/tests/${testId}`, "DELETE", undefined, Number(currentVersion));
      return { archived: true, test_id: decodeURIComponent(testId), version: currentVersion };
    }
    case "runs.list": {
      onlyFlags(flags, ["--test", "--before", "--limit", "--trigger"]);
      const trigger = flags.has("--trigger") ? required(flags, "--trigger") : undefined;
      if (trigger !== undefined && trigger !== "manual" && trigger !== "deploy") {
        throw new Error("--trigger must be manual or deploy");
      }
      const limit = flags.has("--limit") ? positiveInteger(required(flags, "--limit"), "--limit", 50) : 20;
      return api.list(rawId(flags, "--test", "tst"), flags.get("--before"), limit, trigger);
    }
    case "runs.create": {
      onlyFlags(flags, ["--test", "--platform"]);
      const platform = flags.has("--platform") ? parseExecutionPlatform(required(flags, "--platform")) : undefined;
      const testId = rawId(flags, "--test", "tst");
      return platform ? api.create(testId, platform) : api.create(testId);
    }
    case "evidence.open": onlyFlags(flags, ["--evidence"]); return openEvidence(api, rawId(flags, "--evidence", "evd"));
    case "evidence.download": onlyFlags(flags, ["--evidence", "--output"]); return downloadEvidence(api,rawId(flags,"--evidence","evd"),required(flags,"--output"));
    case "runs.evidence": {
      onlyFlags(flags, ["--run", "--open"]);
      const runId = id(flags, "--run", "run");
      if (flags.has("--open")) {
        const evidenceId = rawId(flags, "--open", "evd");
        const listed = record(await api.operation(`/v1/runs/${runId}/evidence`), "QA.army returned an invalid evidence list");
        const artifacts = Array.isArray(listed.evidence) ? listed.evidence : [];
        if (!artifacts.some((item) => item && typeof item === "object" && (item as Record<string, unknown>).evidence_id === evidenceId)) {
          throw new Error(`Evidence ${evidenceId} does not belong to Run ${decodeURIComponent(runId)}`);
        }
        return openEvidence(api, evidenceId);
      }
      return api.operation(`/v1/runs/${runId}/evidence`);
    }
    case "runs.get": onlyFlags(flags, ["--run"]); return api.get(rawId(flags, "--run", "run"));
    case "runs.start": onlyFlags(flags, ["--run"]); return api.start(rawId(flags, "--run", "run"));
    case "runs.watch": onlyFlags(flags, ["--run", "--after"]); return api.watch(rawId(flags, "--run", "run"), optionalCursor(flags));
    case "runs.wait": {
      onlyFlags(flags, ["--run", "--timeout", "--interval"]);
      return api.wait(
        rawId(flags, "--run", "run"),
        optionalDuration(flags, "--timeout", 15 * 60_000, 1_000, 60 * 60_000),
        optionalDuration(flags, "--interval", 1_000, 100, 30_000),
      );
    }
    case "runs.cancel": onlyFlags(flags, ["--run"]); return api.cancel(rawId(flags, "--run", "run"));
    case "runs.share": {
      onlyFlags(flags, ["--run", "--days"]);
      const days = flags.get("--days");
      return api.operation(`/v1/runs/${id(flags, "--run", "run")}/share-links`, "POST",
        days === undefined ? {} : { expires_in_days: positiveInteger(days, "--days", 30) });
    }
    case "runs.unshare": onlyFlags(flags, ["--link"]); return api.operation(`/v1/share-links/${id(flags, "--link", "shl")}`, "DELETE");
    default: throw new Error(`Unknown command: ${resource} ${action}`);
  }
}

function capabilityInventory() {
  return {
    cli_version: QA_ARMY_CLI_VERSION,
    status: "AVAILABLE",
    supported: supportedCommands,
    request_capability: requestedCommands,
    api_base_url: `${QA_ARMY_API_ORIGIN}/v1`,
    openapi_url: `${QA_ARMY_API_ORIGIN}/v1/openapi.json`,
  };
}

function requestedCapability(args: readonly string[]): string | undefined {
  const [resource, action] = args;
  if (!resource) return undefined;
  if (resource === "tests" && action === "run") {
    const flag = requestedTestRunFlag(args.slice(2));
    if (flag) return `tests run ${flag}`;
  }
  if (["agent", "run", "upload-app", "ci", "pr"].includes(resource)) {
    return resource === "run" ? "run (local browser)" : [resource, action].filter(Boolean).join(" ");
  }
  const missing: Record<string, readonly string[]> = {
    projects: ["get", "update", "delete", "environments", "environments-create", "environments-delete", "credentials", "credentials-create", "files"],
    groups: ["delete"],
    tests: ["enable", "disable"],
  };
  if (action && missing[resource]?.includes(action)) return `${resource} ${action}`;
  return undefined;
}

function requestedTestRunFlag(args: readonly string[]): string | undefined {
  return args.find((value): value is typeof requestedTestRunFlags[number] => (
    requestedTestRunFlags.includes(value as typeof requestedTestRunFlags[number])
  ));
}

function emitCapabilityRequest(io: CliIo, capability: string): number {
  const normalized = capability.replace(/\s+/g, " ").trim().slice(0, 160);
  const title = `CLI capability: ${normalized}`;
  const query = new URLSearchParams({ template: "feature_request.yml", title });
  io.out(JSON.stringify({
    status: "REQUEST_CAPABILITY",
    capability: normalized,
    available: false,
    message: "This command is recognized but is not backed by a production QA.army API yet.",
    request_url: `${capabilityRequestBase}?${query.toString()}`,
    exit_code: CAPABILITY_REQUEST_EXIT_CODE,
  }, null, 2));
  return CAPABILITY_REQUEST_EXIT_CODE;
}

function rootAlias(args: readonly string[]): string[] | undefined {
  if (args[0] === "status") return ["auth", "status", ...args.slice(1)];
  if (args[0] === "logout" || args[0] === "signout") return ["auth", "logout", ...args.slice(1)];
  return undefined;
}

function helpText(subject: readonly string[]): string {
  const tokens = subject.filter((value) => !value.startsWith("-"));
  const topic = tokens.join(" ");
  if (topic && requestedCapability(tokens)) {
    return `qa-army ${topic}\n\n[request capability] Recognized for parity, but not backed by a production QA.army API.\nRun: qa-army request capability "${topic}"`;
  }
  const subKey = tokens.length >= 2 ? `${tokens[0]} ${tokens[1]}` : "";
  if (subKey && subcommandDocs[subKey]) {
    const doc = subcommandDocs[subKey]!;
    const lines = [
      `Usage: ${doc.usage}`,
      "",
      doc.summary,
      ...(doc.flags.length ? ["", "Flags:", ...doc.flags.map((f) => `  ${f}`)] : []),
      ...(doc.input_schema ? ["", `Input schema: ${JSON.stringify(doc.input_schema)}`] : []),
      ...(doc.examples.length ? ["", "Examples:", ...doc.examples.map((e) => `  ${e}`)] : []),
    ];
    return lines.join("\n");
  }
  const detail: Record<string, string> = {
    builds: "Usage: qa-army builds <list|reserve|complete|import|sources|sources-connect|sources-disconnect|releases> --project prj_... [--provider firebase_app_distribution|apple_testflight] [--secret-env ENV] [--input JSON --request-key KEY] [--build nbd_...]",
    bugs: "Usage: qa-army bugs <list|show|triage|fix|settings> --project prj_... [--bug bug_...|KEY] [--action accept|ignore|snooze|mark_duplicate|resolve|reopen] [--request-key KEY]",
    prs: "Usage: qa-army prs <approval-links|list|get|cancel|rerun|promote|amend-intent|settings|configure|usage|watch|watch-update> --project prj_... | --verification prv_... | --integration int_... | --workspace wsp_... [--input JSON] [--test tst_... --group tgr_...] [--request-key KEY]. approval-links reads QA-observed PR review links and evidence, not approval or merge readiness. The QA.army GitHub App runs dynamic and regression suites on qualifying pull requests and posts the QA.army check; configure/list/get manage dynamic verification, amend-intent signs a Workspace owner Intent Amendment for a POLICY_BLOCKED verification, and watch/watch-update manage an existing GitHub deployment watch for regression Groups. Reruns may consume up to three new Runs; planning is included.",
    memories: "Usage: qa-army memories <questions|answer|list|create|update|approve|reject|archive|clear|settings|graph|summary|refresh-summary|code-map|sla|sla-update|ingest-signal|import|history> --project prj_... [--layer business|technical] [--input JSON] [--memory mem_... --version N] [--request-key KEY]",
    auth: "Usage: qa-army auth <agent-register|agent-claim|status|logout> [options]. agent-register --email E opens the claim link here; add --print-link to print it for relay instead (remote, CI or sandboxed agents), then run agent-claim and enter the relayed code on stdin. agent-claim --new-link true issues a fresh link while the registration is still valid.",
    setup: 'Usage: qa-army setup --app-url <url> --project-name <name> --input <SaveTestRequest-JSON> [--workspace wsp_...]',
    workspaces: "Usage: qa-army workspaces <list|create|get|update|archive|unarchive|delete|star|unstar> [options]\n\nRun `qa-army workspaces <action> --help` or `qa-army docs workspaces <action>` for flags.",
    projects: "Usage: qa-army projects <list|create|archive|unarchive|star|unstar|integrations|test-accounts|agent-email|agent-email-prepare> [options]\n\nRun `qa-army projects <action> --help` or `qa-army docs projects <action>` for flags.",
    groups: "Usage: qa-army groups <list|get|create|update|run|add-test|remove-test> [options]\n\nRun `qa-army groups <action> --help` or `qa-army docs groups <action>` for flags.",
    tests: "Usage: qa-army tests <list|get|create|update|archive|delete|handoff-preview|handoff-mappings|schedules|schedule|schedule-set|schedule-clear|run> [options]\n\n--platform on tests create and tests run --test is web, ios, android, desktop, or mac. The server applies plan and runner checks. Run `qa-army tests <action> --help` for flags.",
    runs: "Usage: qa-army runs <list|create|get|start|watch|wait|cancel|evidence|share|unshare> [options]\n\nruns create accepts --platform web|ios|android|desktop|mac. The server applies plan and runner checks. Run `qa-army runs <action> --help` for flags.",
    "screen-graph": "Usage: qa-army screen-graph <crawl|get|journeys> [options]\n\nRelease validation pending. v0 crawls one public https URL for a web Project. Depth is 0-4 and the page budget is 1-12. A crawl is not a metered Test Run. Run `qa-army screen-graph <action> --help` for flags.",
    evidence: "Usage: qa-army evidence <open|download> --evidence evd_... [--output <new-file>]\n\nRun `qa-army evidence <action> --help` or `qa-army docs evidence <action>` for flags.",
    "api-keys": "Usage: qa-army api-keys <list|create|revoke> [options]",
    capabilities: "Usage: qa-army capabilities [--json]",
    request: 'Usage: qa-army request capability "command or feature"',
  };
  if (tokens[0] && detail[tokens[0]]) return detail[tokens[0]]!;
  return `QA.army CLI ${QA_ARMY_CLI_VERSION}\n\nUsage: qa-army [options] <command>\n\nCommands:\n  auth           WorkOS agent registration and native credential lifecycle\n  status         Show safe authentication metadata\n  setup          Create/reuse a Project and Test, then run it to completion\n  workspaces     Manage, archive, star, and delete sole-owner Workspaces\n  projects       List, create, archive, star, and inspect Projects, integrations & accounts\n  groups         Manage Test Groups and many-to-many Test memberships\n  tests          Manage durable Tests and run individual Tests or Groups remotely\n  runs           List, create, start, wait for, inspect evidence, and cancel Runs\n  screen-graph   Crawl and read a screen graph (release validation pending)\n  evidence       Open JSON/text Run evidence or download verified bytes\n  prs            Read PR evidence links; manage deployment watch and dynamic verification\n  api-keys       Manage profile API keys using an injected user token\n  capabilities   Print supported and request-capability commands\n  docs [topic]   Print agent-friendly CLI documentation, flags, and input schemas\n  request capability <name>\n                 Produce a stable request receipt for a missing capability\n\nOptions:\n  -V, --version  Print version\n  -h, --help     Show help (works on root, resource, and subcommands)\n  --json         Accepted on all commands; successful command output is JSON\n\nProduction API: ${QA_ARMY_API_ORIGIN}/v1\nDocumentation: https://qa.army/cli`;
}

interface SubcommandDoc {
  readonly usage: string;
  readonly summary: string;
  readonly flags: readonly string[];
  readonly input_schema?: Record<string, unknown>;
  readonly examples: readonly string[];
}

const subcommandDocs: Readonly<Record<string, SubcommandDoc>> = {
  "builds import": {
    usage: "qa-army builds import --project prj_... --request-key KEY [--source firebase_app_distribution|apple_testflight] [--app-id ID] [--platform ios|android|desktop] [--input JSON]",
    summary: "Import an immutable .apk, .ipa, .dmg, .app.zip, or .pkg build from connected Firebase App Distribution or Apple TestFlight credentials into S3 without exposing secrets or signed URLs.",
    flags: [
      "--project prj_...             Project ID (required)",
      "--request-key KEY             Idempotency key, 8-128 safe chars (required)",
      "--source PROVIDER             firebase_app_distribution or apple_testflight",
      "--app-id ID                   Firebase App ID (fadAppId) or App Store Connect app ID",
      "--project-number DIGITS       Firebase project number (4-20 digits)",
      "--build-id ID                 Exact provider release/build identifier",
      "--display-version VER         Human-readable version pin",
      "--build-version VER           Build number/version code pin",
      "--platform ios|android|desktop Optional platform override",
      "--input JSON                  Alternative ImportNativeBuildRequest object",
    ],
    examples: [
      "qa-army builds import --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --source firebase_app_distribution --app-id 1:1234567890:ios:abcdef1234 --platform ios --request-key import-fad-001",
    ],
  },
  "builds sources": {
    usage: "qa-army builds sources --project prj_...",
    summary: "List connected Firebase App Distribution and Apple TestFlight build-source bindings (redacted KMS metadata only).",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army builds sources --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "builds sources-connect": {
    usage: "qa-army builds sources-connect --project prj_... --provider firebase_app_distribution|apple_testflight [--secret-env ENV] [--label TEXT] [--key-id ID] [--issuer-id UUID] [--fad-app-id ID] [--project-number DIGITS]",
    summary: "Connect KMS-vaulted Firebase App Distribution or Apple TestFlight credentials for a Project (reads the secret from --secret-env, never CLI flags).",
    flags: [
      "--project prj_...     Project ID (required)",
      "--provider PROVIDER   firebase_app_distribution or apple_testflight (required)",
      "--secret-env ENV      Environment variable holding the secret/JSON/.p8 (default QA_ARMY_BUILD_SOURCE_SECRET)",
      "--key-id ID           App Store Connect Key ID (apple_testflight)",
      "--issuer-id UUID      App Store Connect Issuer ID (apple_testflight)",
      "--fad-app-id ID       Firebase App ID (firebase_app_distribution)",
      "--project-number N    Firebase project number (firebase_app_distribution)",
    ],
    examples: [
      "QA_ARMY_BUILD_SOURCE_SECRET=... qa-army builds sources-connect --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --provider apple_testflight --key-id KEY12345 --issuer-id 11111111-2222-3333-4444-555555555555",
    ],
  },
  "builds sources-disconnect": {
    usage: "qa-army builds sources-disconnect --project prj_... --provider firebase_app_distribution|apple_testflight",
    summary: "Disconnect and remove a KMS-vaulted Firebase App Distribution or Apple TestFlight build source.",
    flags: ["--project prj_...  Project ID (required)", "--provider PROVIDER  firebase_app_distribution or apple_testflight (required)"],
    examples: ["qa-army builds sources-disconnect --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --provider firebase_app_distribution"],
  },
  "builds releases": {
    usage: "qa-army builds releases --project prj_... --provider firebase_app_distribution|apple_testflight [--app-id ID] [--project-number DIGITS] [--version VER] [--limit N]",
    summary: "List available redacted releases/builds from a connected Firebase App Distribution or Apple TestFlight source.",
    flags: [
      "--project prj_...       Project ID (required)",
      "--provider PROVIDER     firebase_app_distribution or apple_testflight (required)",
      "--app-id ID             Filter by Firebase fadAppId or App Store Connect app ID",
      "--project-number N      Filter by Firebase project number",
      "--version VER           Filter by release/build version",
      "--limit 1..100          Maximum releases to return",
    ],
    examples: ["qa-army builds releases --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --provider apple_testflight --json"],
  },
  "prs list": {
    usage: "qa-army prs list --project prj_...",
    summary: "List PR verifications for a Project, including verification.check_run_id and verification.a2ui summary objects.",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army prs list --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "prs get": {
    usage: "qa-army prs get --verification prv_...",
    summary: "Get a PR verification receipt including verification.check_run_id and verification.a2ui (protocol, catalog_id, badge, verdict, check_url, suites, surfaces, markdown).",
    flags: ["--verification prv_...  PR Verification ID (required)"],
    examples: ["qa-army prs get --verification prv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "prs amend-intent": {
    usage: "qa-army prs amend-intent --verification prv_... --request-key KEY --input JSON",
    summary: "Sign an immutable Workspace owner Intent Amendment to unblock a POLICY_BLOCKED PR verification.",
    flags: [
      "--verification prv_...  PR Verification ID (required)",
      "--request-key KEY       Idempotency key, 8-128 safe chars (required)",
      "--input JSON            Amendment payload: {head_sha, decision, rationale, ...} (required)",
    ],
    examples: [
      'qa-army prs amend-intent --verification prv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --request-key amend-001 --input \'{"head_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","decision":"AMEND_INTENT","rationale":"Confirmed checkout flow amendment."}\'',
    ],
  },
  "workspaces list": {
    usage: "qa-army workspaces list [--include-archived true|false]",
    summary: "List accessible Workspaces.",
    flags: ["--include-archived true|false  Include archived Workspaces (default false)"],
    examples: ["qa-army workspaces list --json"],
  },
  "workspaces get": {
    usage: "qa-army workspaces get --workspace wsp_...",
    summary: "Read Workspace dashboard, plan name, and run usage counters.",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces get --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "workspaces archive": {
    usage: "qa-army workspaces archive --workspace wsp_...",
    summary: "Reversibly archive an owned Workspace.",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces archive --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "workspaces unarchive": {
    usage: "qa-army workspaces unarchive --workspace wsp_...",
    summary: "Restore an archived Workspace.",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces unarchive --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "workspaces delete": {
    usage: "qa-army workspaces delete --workspace wsp_...",
    summary: "Permanently delete a sole-owner idle Workspace (refuses 409 if multi-member or active Runs/leases remain).",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces delete --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "workspaces star": {
    usage: "qa-army workspaces star --workspace wsp_...",
    summary: "Star a Workspace for the active identity.",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces star --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  },
  "workspaces unstar": {
    usage: "qa-army workspaces unstar --workspace wsp_...",
    summary: "Unstar a Workspace for the active identity.",
    flags: ["--workspace wsp_...  Workspace ID (required)"],
    examples: ["qa-army workspaces unstar --workspace wsp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  },
  "projects archive": {
    usage: "qa-army projects archive --project prj_...",
    summary: "Reversibly archive a Project.",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army projects archive --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  },
  "projects unarchive": {
    usage: "qa-army projects unarchive --project prj_...",
    summary: "Restore an archived Project.",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army projects unarchive --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  },
  "projects integrations": {
    usage: "qa-army projects integrations --project prj_...",
    summary: "List connected integrations (GitHub/Vercel IDs and metadata, no secrets) for a Project.",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army projects integrations --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "projects test-accounts": {
    usage: "qa-army projects test-accounts --project prj_...",
    summary: "List Project Test Accounts (agent-safe metadata only; passwords and secret ARNs are never exposed).",
    flags: ["--project prj_...  Project ID (required)"],
    examples: ["qa-army projects test-accounts --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "groups add-test": {
    usage: "qa-army groups add-test --group tgr_... --test tst_...",
    summary: "Add an existing Test to an additional Test Group (many-to-many) without removing it from its current groups.",
    flags: ["--group tgr_...  Test Group ID (required)", "--test tst_...   Test ID (required)"],
    examples: ["qa-army groups add-test --group tgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --test tst_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
  },
  "groups remove-test": {
    usage: "qa-army groups remove-test --group tgr_... --test tst_...",
    summary: "Remove a Test from a Test Group.",
    flags: ["--group tgr_...  Test Group ID (required)", "--test tst_...   Test ID (required)"],
    examples: ["qa-army groups remove-test --group tgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --test tst_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
  },
  "tests list": {
    usage: "qa-army tests list --project prj_... [--include-archived true|false] [--group tgr_...] [--limit N] [--before cursor]",
    summary: "List Tests for a Project including group_ids, archived_at, last_run summary, and keyset pagination.",
    flags: [
      "--project prj_...              Project ID (required)",
      "--include-archived true|false  Include archived Tests (default false)",
      "--group tgr_...                Filter by Test Group membership",
      "--limit 1..100                 Maximum Tests per page",
      "--before <cursor>              Pagination cursor from next_before",
    ],
    examples: ["qa-army tests list --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --limit 50 --include-archived true --json"],
  },
  "tests create": {
    usage: "qa-army tests create --project prj_... --input '<SaveTestRequest JSON>' [--platform web|ios|android|desktop|mac]",
    summary: "Create a saved Test with ordered plain-language steps. --platform is sent to the API. ios, android, desktop, and mac also need native_target. The server checks the plan and whether a runner exists.",
    flags: [
      "--project prj_...  Project ID (required)",
      "--input JSON       SaveTestRequest object (required)",
      "--platform VALUE   web, ios, android, desktop, or mac",
    ],
    input_schema: {
      type: "object",
      required: ["name", "enabled", "allow_web_search", "deep_thinking", "steps"],
      properties: {
        name: "string", description: "string|null", group_id: "tgr_...|null", enabled: "boolean",
        allow_web_search: "boolean", deep_thinking: "boolean", ephemeral_created_resource_cleanup: "boolean",
        platform: "web|ios|android|desktop|mac",
        native_target: { build_id: "nbd_...", profile_id: "android-pixel9pro-15|ios-iphone16pro-18.2|desktop-linux-1440x900|desktop-macos-arm64" },
        steps: [{ type: "act|assert|login|signup|verify_otp|verify_link|screenshot", instruction: "string", enabled: "boolean", verification: { expectation: "string", timeout_ms: "number" } }],
      },
    },
    examples: ['qa-army tests create --project prj_... --platform web --input \'{"name":"Smoke","enabled":true,"allow_web_search":false,"deep_thinking":false,"steps":[{"type":"assert","instruction":"Heading visible","enabled":true}]}\''],
  },
  "tests schedule-set": {
    usage: "qa-army tests schedule-set --test tst_... --every-minutes N",
    summary: "Run a saved Test on a repeating interval, replacing any existing schedule.",
    flags: ["--test tst_...       Test to schedule", "--every-minutes N    Interval from 1 to 10080 minutes; the first Run is due one interval from now"],
    examples: ["qa-army tests schedule-set --test tst_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --every-minutes 1440 --json"],
  },
  "tests run": {
    usage: "qa-army tests run (--test tst_... [--platform web|ios|android|desktop|mac] | --group tgr_... [--project prj_...] | --project prj_... [--integration int_...]) [--parallel N] [--request-key KEY] [--wait] [--timeout MS] [--interval MS]",
    summary: "Create and start cloud Runs for one Test, every enabled Test in a Test Group, or all enabled Tests across a Project / Regression Suite. --platform is sent on a single Test Run. The server reports plan and runner availability. ios, android, desktop, and mac currently return platform runner not yet available.",
    flags: [
      "--test tst_...         Run a single Test",
      "--platform VALUE       web, ios, android, desktop, or mac. Single Test only",
      "--group tgr_...        Run all enabled Tests in a Test Group (1-20 Tests)",
      "--project prj_...      Run all enabled Tests in a Project (1-50 Tests), or scope --group",
      "--integration int_...  With --project, filter to the integration's Regression deployment-watch Test Groups",
      "--parallel N           Concurrent Run start fan-out for --group (1-20) or --project (1-50, default min(N, 25))",
      "--request-key KEY      Optional stable idempotency key (8-128 chars) for --group or --project",
      "--wait                 Poll all started Runs concurrently until terminal state and exit 0 only if all passed",
      "--timeout MS           Wait timeout in ms (1000..3600000, default 900000)",
      "--interval MS          Initial poll interval in ms (100..30000, default 1000)",
    ],
    examples: [
      "qa-army tests run --test tst_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --wait --json",
      "qa-army tests run --group tgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --parallel 5 --wait --json",
      "qa-army tests run --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --integration int_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --parallel 15 --wait --json",
    ],
  },
  "runs evidence": {
    usage: "qa-army runs evidence --run run_... [--open evd_...]",
    summary: "List finalized evidence artifacts for a Run, or open/verify a specific artifact directly with --open.",
    flags: [
      "--run run_...   Run ID (required)",
      "--open evd_...  Optional Evidence ID belonging to this Run to open and verify",
    ],
    examples: [
      "qa-army runs evidence --run run_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json",
      "qa-army runs evidence --run run_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --open evd_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --json",
    ],
  },
  "runs share": {
    usage: "qa-army runs share --run run_... [--days N]",
    summary: "Create a link that opens one Run without signing in. Anyone with the link can view the Run until it expires or is turned off.",
    flags: [
      "--run run_...  Run ID (required)",
      "--days N       Days until the link expires (1-30, default 30)",
    ],
    examples: ["qa-army runs share --run run_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --days 7 --json"],
  },
  "runs unshare": {
    usage: "qa-army runs unshare --link shl_...",
    summary: "Turn off a share link now. Use the share_link_id that runs share returned.",
    flags: ["--link shl_...  Share link ID (required)"],
    examples: ["qa-army runs unshare --link shl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "runs create": {
    usage: "qa-army runs create --test tst_... [--platform web|ios|android|desktop|mac]",
    summary: "Create a Run for one saved Test. --platform must match the Test. The server applies plan and runner checks. ios, android, desktop, and mac currently return platform runner not yet available.",
    flags: [
      "--test tst_...    Test ID (required)",
      "--platform VALUE  web, ios, android, desktop, or mac",
    ],
    examples: ["qa-army runs create --test tst_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --platform web --json"],
  },
  "screen-graph crawl": {
    usage: "qa-army screen-graph crawl <https-url> --project prj_... [--depth 0-4] [--budget 1-12] [--request-key KEY] [--wait] [--timeout MS] [--interval MS] [--json]",
    summary: "Start a screen-graph.v0 crawl of a public https URL. Release validation pending: the platform route is not merged, and it returns 503 until migration 189_screen_graphs is applied. Depth defaults to 2 (0-4). Page budget defaults to 8 (1-12). v0 crawls web only. The crawl run_id is not a metered Test Run. --wait polls until COMPLETED or FAILED.",
    flags: [
      "--project prj_...   Project id (required)",
      "--depth 0-4         Crawl depth. Default 2. Depth 0 opens only the start URL",
      "--budget 1-12       Pages opened. Default 8",
      "--request-key KEY   Idempotency-Key. A repeat returns the stored crawl with duplicate: true",
      "--wait               Poll until the graph completes or fails",
      "--timeout MS        Wait timeout in ms (1000..3600000, default 900000)",
      "--interval MS       Initial poll interval in ms (100..30000, default 1000)",
      "--json              Print the screen graph and journey steps as JSON",
    ],
    examples: ["qa-army screen-graph crawl https://www.qa.army/ --project prj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --depth 2 --budget 6 --wait"],
  },
  "screen-graph get": {
    usage: "qa-army screen-graph get <sgr_...> [--screen scr_...] [--json]",
    summary: "Read one screen graph, or one screen on that graph. Release validation pending.",
    flags: [
      "--screen scr_...  One screen id",
      "--json           Print JSON",
    ],
    examples: ["qa-army screen-graph get sgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "screen-graph journeys": {
    usage: "qa-army screen-graph journeys <sgr_...> [--json]",
    summary: "List journeys on a screen graph with each step path. A journey is an ordered list of edges. Release validation pending. This does not identify ICP or Personas.",
    flags: ["--json  Print JSON"],
    examples: ["qa-army screen-graph journeys sgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  },
  "evidence open": {
    usage: "qa-army evidence open --evidence evd_...",
    summary: "Open an evidence artifact, verify SHA-256 integrity, and return parsed text/JSON content without exposing signed URLs.",
    flags: ["--evidence evd_...  Evidence ID (required)"],
    examples: ["qa-army evidence open --evidence evd_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json"],
  },
  "evidence download": {
    usage: "qa-army evidence download --evidence evd_... --output <new-file>",
    summary: "Download and SHA-256-verify binary/text evidence bytes to a new local file.",
    flags: ["--evidence evd_...  Evidence ID (required)", "--output <path>     New output file path (required)"],
    examples: ["qa-army evidence download --evidence evd_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --output ./replay.mp4"],
  },
};

function docsPayload(topic: string, subject: readonly string[]) {
  const docKey = subject.length >= 2 ? `${subject[0]} ${subject[1]}` : "";
  const subDoc = docKey ? subcommandDocs[docKey] : undefined;
  const resource = subject[0];
  const matchingSubcommands = resource
    ? Object.entries(subcommandDocs)
        .filter(([key]) => key.startsWith(`${resource} `))
        .map(([command, entry]) => ({ command, usage: entry.usage, summary: entry.summary, flags: entry.flags, ...(entry.input_schema ? { input_schema: entry.input_schema } : {}), examples: entry.examples }))
    : [];
  const docUrl = topic === "root" ? "https://qa.army/cli" : `https://qa.army/cli#${encodeURIComponent(topic)}`;
  if (subDoc) {
    return {
      status: "AVAILABLE",
      topic,
      documentation_url: docUrl,
      summary: subDoc.summary,
      usage: subDoc.usage,
      flags: subDoc.flags,
      ...(subDoc.input_schema ? { input_schema: subDoc.input_schema } : {}),
      examples: subDoc.examples,
      help: helpText(subject),
    };
  }
  return {
    status: "AVAILABLE",
    topic,
    documentation_url: docUrl,
    ...(matchingSubcommands.length ? { subcommands: matchingSubcommands } : {}),
    help: helpText(topic === "root" ? [] : subject),
  };
}

function optionalBooleanFlag(flags: ReadonlyMap<string, string>, name: string): "true" | "false" | undefined {
  const value = flags.get(name);
  if (value === undefined) return undefined;
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value;
}

function readFlags(args: readonly string[]): ReadonlyMap<string, string> {
  if (args.length % 2 !== 0) throw new Error("Every option requires a value");
  const result = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith("--") || !value || value.startsWith("--") || result.has(name)) throw new Error("Invalid option");
    result.set(name, value);
  }
  return result;
}

function onlyFlags(flags: ReadonlyMap<string, string>, allowed: readonly string[]) {
  for (const name of flags.keys()) if (!allowed.includes(name)) throw new Error(`Unknown option: ${name}`);
}

function required(flags: ReadonlyMap<string, string>, name: string) {
  const value = flags.get(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function rawId(flags: ReadonlyMap<string, string>, name: string, prefix: "wsp" | "prj" | "tgr" | "tst" | "run" | "key" | "mem" | "nbd" | "prv" | "int" | "evd" | "per" | "bug" | "shl") {
  return validateId(required(flags, name), prefix, name);
}

function id(flags: ReadonlyMap<string, string>, name: string, prefix: "wsp" | "prj" | "tgr" | "tst" | "run" | "key" | "mem" | "nbd" | "prv" | "int" | "evd" | "per" | "bug" | "shl") {
  return encodeURIComponent(rawId(flags, name, prefix));
}

function validateId(value: string, prefix: "wsp" | "prj" | "tgr" | "tst" | "run" | "key" | "mem" | "nbd" | "prv" | "int" | "evd" | "per" | "bug" | "shl", label: string) {
  if (!new RegExp(`^${prefix}_[a-f0-9]{32}$`).test(value)) throw new Error(`${label} is invalid`);
  return value;
}

function bugRef(flags: ReadonlyMap<string, string>): string {
  const value = required(flags, "--bug");
  if (!/^(?:bug_[a-f0-9]{32}|[A-Z0-9]{2,8}-[1-9][0-9]*)$/.test(value)) {
    throw new Error("--bug must be a bug_<hex32> ID or project bug key (e.g. QAW-12)");
  }
  return value;
}

function positiveInteger(value: string, label: string, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error(`${label} is invalid`);
  return parsed;
}

function optionalDuration(
  flags: ReadonlyMap<string, string>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
) {
  const raw = flags.get(name);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) throw new Error(`${name} is invalid`);
  return parsed;
}

function optionalCursor(flags: ReadonlyMap<string, string>) {
  const raw = flags.get("--after") ?? "0";
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 1_000_000_000) throw new Error("--after is invalid");
  return parsed;
}

function jsonObject(value: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(value) as unknown; } catch { throw new Error("--input must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("--input must be a JSON object");
  return parsed as Record<string, unknown>;
}

function createdApiKey(value: unknown): { readonly apiKey: Record<string, unknown>; readonly secret: string } {
  const payload = record(value, "QA.army returned an invalid API-key response");
  const apiKey = record(payload.api_key, "QA.army returned an invalid API-key response");
  const secret = payload.secret;
  if (
    typeof apiKey.id !== "string" || !/^key_[a-f0-9]{32}$/.test(apiKey.id)
    || typeof apiKey.name !== "string" || typeof apiKey.prefix !== "string"
    || typeof secret !== "string" || !validApiKey(secret)
  ) throw new Error("QA.army returned an invalid API-key response");
  return { apiKey, secret };
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function apiUrl(environment: Readonly<Record<string, string | undefined>>): string {
  const raw = environment.QA_ARMY_API_URL ?? environment.VENKAT_API_URL ?? agentEndpoints(environment).apiOrigin;
  let parsed: URL;
  try { parsed = new URL(raw); } catch { throw new Error("QA_ARMY_API_URL must be a valid HTTPS URL"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("QA_ARMY_API_URL must be an HTTPS origin without credentials, query, or fragment");
  }
  if (parsed.pathname === "/v1" || parsed.pathname === "/v1/") parsed.pathname = "/";
  if (parsed.pathname !== "/") throw new Error("QA_ARMY_API_URL must be an origin or end in /v1");
  return parsed.origin;
}

function agentApiOrigin(baseUrl: string, environment: Readonly<Record<string, string | undefined>>): string {
  const { apiOrigin } = agentEndpoints(environment);
  if (baseUrl !== apiOrigin) throw new Error(`Claimed agent identities may only be sent to ${apiOrigin}`);
  return baseUrl;
}

function accessToken(environment: Readonly<Record<string, string | undefined>>): string | undefined {
  return environment.QA_ARMY_ACCESS_TOKEN ?? environment.VENKAT_ACCESS_TOKEN;
}

function requiredAccessToken(environment: Readonly<Record<string, string | undefined>>): string {
  const value = accessToken(environment);
  if (!value) throw new Error("QA_ARMY_ACCESS_TOKEN is required for profile API-key management");
  return value;
}

function requiredRunBinding(environment: Readonly<Record<string, string | undefined>>): string {
  const value = environment.VENKAT_RUN_BINDING;
  if (!value || !/^bnd_[a-f0-9]{32}$/.test(value)) throw new Error("Run-scoped Browser binding is unavailable");
  return value;
}

