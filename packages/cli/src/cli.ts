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
import { NativeAgentCredentialStore, type AgentCredentialStore } from "./agent-auth-store.js";
import { NativePendingAgentClaimStore } from "./agent-pending-claim.js";
import { TEST_ENV_API_KEY_ACCOUNT, TEST_ENV_IDENTITY_ACCOUNT, agentEndpoints } from "./agent-endpoints.js";
import { WorkosAgentAccessTokenProvider } from "./agent-access-token.js";
import { WorkosAgentRegistrationClient, type AgentRegistrationProtocol } from "./workos-agent-registration.js";
import { downloadEvidence, openEvidence } from "./evidence-download.js";
import { runGroup, type GroupRunInput } from "./group-run.js";
import { setupProject } from "./setup.js";

export const QA_ARMY_CLI_VERSION = "0.2.12";
export const QA_ARMY_API_ORIGIN = "https://api.qa.army";
export const CAPABILITY_REQUEST_EXIT_CODE = 2;

const runWorkspace = "/workspace";
const capabilityRequestBase = "https://github.com/QA-army/cli/issues/new";

const supportedCommands = [
  "prs approval-links", "prs list", "prs get", "prs cancel", "prs rerun", "prs promote", "prs settings", "prs configure", "prs usage", "prs watch", "prs watch-update",
  "auth agent-register", "auth agent-claim", "auth status", "auth logout", "status", "logout", "signout",
  "setup", "create test",
  "workspaces list", "workspaces create", "workspaces get", "workspaces update", "workspaces archive", "workspaces unarchive", "workspaces delete", "workspaces star", "workspaces unstar",
  "builds list", "builds reserve", "builds complete",
  "projects list", "projects create", "projects archive", "projects unarchive", "projects star", "projects unstar", "projects integrations", "projects test-accounts", "projects agent-email", "projects agent-email-prepare",
  "members list", "invitations create",
  "groups list", "groups get", "groups create", "groups update", "groups run", "groups add-test", "groups remove-test",
  "tests list", "tests get", "tests create", "tests update", "tests archive", "tests delete", "tests run", "tests run --group",
  "runs list", "runs create", "runs get", "runs start", "runs watch", "runs wait", "runs cancel", "runs evidence",
  "evidence open", "evidence download",
  "api-keys list", "api-keys create", "api-keys revoke",
  "memories questions", "memories answer", "memories list", "memories create", "memories update", "memories approve", "memories reject", "memories archive", "memories delete", "memories clear", "memories settings", "memories graph", "memories summary", "memories import", "memories history",
  "explore create", "explore get", "explore cancel",
  "app-map coverage", "app-map frontier", "app-map diff", "app-map path",
  "personas list", "personas create", "personas update",
  "hunt start", "hunt get",
  "signals send",
  "capabilities", "docs", "request capability",
] as const;

const requestedTestRunFlags = [
  "--local", "--env", "--environment", "--project-environment-id",
  "--url", "--mode", "--platform", "--device-model", "--app-id", "--headed",
  "--browser", "--output", "--parallel", "--debug", "--system-prompt-file",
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
  prs: ["approval-links", "list", "get", "cancel", "rerun", "promote", "settings", "configure", "usage", "watch", "watch-update"],
  builds: ["list", "reserve", "complete"],
  memories: ["questions", "answer", "list", "create", "update", "approve", "reject", "archive", "delete", "clear", "settings", "graph", "summary", "import", "history"],
  workspaces: ["list", "create", "get", "update", "archive", "unarchive", "delete", "star", "unstar"],
  projects: ["list", "create", "archive", "unarchive", "star", "unstar", "integrations", "test-accounts", "agent-email", "agent-email-prepare"],
  members: ["list"],
  invitations: ["create"],
  groups: ["list", "get", "create", "update", "run", "add-test", "remove-test"],
  tests: ["list", "get", "create", "update", "archive", "delete", "run"],
  evidence: ["open", "download"],
  runs: ["list", "create", "get", "start", "watch", "wait", "cancel", "evidence"],
  explore: ["create", "get", "cancel"],
  "app-map": ["coverage", "frontier", "diff", "path"],
  personas: ["list", "create", "update"],
  hunt: ["start", "get"],
  signals: ["send"],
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
    if (args.length === 1 && ["-V", "--version"].includes(args[0]!)) {
      io.out(QA_ARMY_CLI_VERSION);
      return 0;
    }
    if (args[0] === "help" || args.includes("-h") || args.includes("--help")) {
      const subject = args[0] === "help" ? args.slice(1) : args.filter((value) => value !== "-h" && value !== "--help");
      io.out(helpText(subject));
      return 0;
    }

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
    const agentCredentialStore = agentCredentialStoreOverride
      ?? new NativeAgentCredentialStore(undefined, endpoints.test ? TEST_ENV_IDENTITY_ACCOUNT : undefined);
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
      onlyFlags(options, ["--project", "--input"]);
      const result = await execute(api, "tests", "create", options);
      io.out(JSON.stringify(result, null, 2));
      return 0;
    }
    if (command[0] === "tests" && command[1] === "run") {
      return executeTestRun(api, command.slice(2), io);
    }

    const [resource, action, ...flags] = command;
    if (!resource || !action) {
      io.out(helpText(resource ? [resource] : []));
      return 0;
    }
    const options = readFlags(flags);
    const result = await execute(api, resource, action, options);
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
  if (options.has("--group")) {
    if (positional || options.has("--test")) {
      throw new Error("Pass either --test or --group, not both");
    }
    onlyFlags(options, ["--group", "--project", "--request-key", "--timeout", "--interval"]);
    const groupId = rawId(options, "--group", "tgr");
    let projectId = options.has("--project") ? rawId(options, "--project", "prj") : undefined;
    if (!projectId) {
      const groupReceipt = record(await api.operation(`/v1/test-groups/${encodeURIComponent(groupId)}`), "QA.army returned an invalid Test Group");
      const group = record(groupReceipt.test_group, "QA.army returned an invalid Test Group");
      projectId = validateId(String(group.project_id ?? ""), "prj", "project ID");
    }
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
        const testId = validateId(String(entry.id ?? ""), "tst", "test ID");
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
    const requestKey = options.get("--request-key") ?? randomUUID();
    if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(requestKey)) throw new Error("--request-key must be 8-128 safe characters");
    const receipt = await runGroup(api, { project_id: projectId, group_id: groupId, request_key: requestKey, selection });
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
  onlyFlags(options, ["--test", "--timeout", "--interval"]);
  const testId = validateId(positional ?? required(options, "--test"), "tst", "test ID");
  const created = await api.create(testId);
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

async function execute(api: VenkatApi, resource: string, action: string, flags: ReadonlyMap<string, string>) {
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
    onlyFlags(flags,action==='configure'?['--integration','--input','--request-key']:action==='promote'?['--verification','--test','--group','--request-key']:['--verification','--request-key']);
    const key=required(flags,'--request-key');if(!/^[A-Za-z0-9_.:-]{8,128}$/.test(key))throw new Error('--request-key must be 8-128 safe characters');
    if(action==='configure')return api.operation(`/v1/integrations/${id(flags,'--integration','int')}/dynamic-tests`,'PUT',input(),undefined,key);
    return api.operation(`/v1/pr-verifications/${id(flags,'--verification','prv')}/${action}`,'POST',action==='promote'?{test_id:id(flags,'--test','tst'),group_id:id(flags,'--group','tgr')}:{},undefined,key);
  }
  if(resource==='memories'){
    const path=`/v1/projects/${id(flags,'--project','prj')}/memory`;
    if(action==='questions'){onlyFlags(flags,['--project','--day']);const day=flags.get('--day');if(day&&!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new Error('--day must use YYYY-MM-DD');return api.operation(path+'/clarifications'+(day?'/'+day:''));}
    if(action==='answer'){onlyFlags(flags,['--project','--input']);return api.operation(path+'/clarifications','POST',input());}
    if(['list','graph','summary'].includes(action)){onlyFlags(flags,['--project']);return api.operation(path+(action==='list'?'':`/${action}`));}
    if(action==='clear'){onlyFlags(flags,['--project']);return api.operation(path,'DELETE');}
    if(action==='history'){onlyFlags(flags,['--project']);return api.operation(path+'/history','POST',{});}
    if(['create','import','settings'].includes(action)){onlyFlags(flags,['--project','--input']);return api.operation(path+(action==='create'?'':action==='import'?'/imports':'/settings'),action==='settings'?'PATCH':'POST',input());}
    onlyFlags(flags,['--project','--memory','--version',...(action==='update'?['--input']:[])]);
    const recordPath=path+`/${id(flags,'--memory','mem')}`;
    return api.operation(recordPath,action==='update'?'PATCH':'POST',action==='update'?{...input(),revision:version()}:{revision:version(),decision:action==='approve'?'APPROVED':action==='reject'?'REJECTED':'ARCHIVED'});
  }
  switch (`${resource}.${action}`) {
    case "explore.create": {
      onlyFlags(flags, ["--project", "--goal", "--mode", "--max-steps", "--start-route", "--persona", "--openapi-url", "--request-key"]);
      const key = flags.get("--request-key");
      if (key !== undefined && !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      const mode = flags.get("--mode") ?? "read-only";
      if (!["read-only", "guarded"].includes(mode)) throw new Error("--mode must be read-only or guarded");
      const maxSteps = flags.has("--max-steps") ? positiveInteger(required(flags, "--max-steps"), "--max-steps", 12) : 6;
      const body: Record<string, unknown> = {
        goal: flags.get("--goal") ?? "Explore the app and find bugs",
        mode,
        max_steps: maxSteps,
        ...(flags.has("--start-route") ? { start_route: required(flags, "--start-route") } : {}),
        ...(flags.has("--persona") ? { persona_id: rawId(flags, "--persona", "per") } : {}),
        ...(flags.has("--openapi-url") ? { openapi_spec_url: required(flags, "--openapi-url") } : {}),
      };
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/explore-runs`, "POST", body, undefined, key);
    }
    case "explore.get": onlyFlags(flags, ["--explore-run"]); return api.operation(`/v1/explore-runs/${id(flags, "--explore-run", "exp")}`);
    case "explore.cancel": {
      onlyFlags(flags, ["--explore-run", "--request-key"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return api.operation(`/v1/explore-runs/${id(flags, "--explore-run", "exp")}/cancel`, "POST", {}, undefined, key);
    }
    case "app-map.coverage": {
      onlyFlags(flags, ["--project", "--build-version"]);
      const ver = required(flags, "--build-version");
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/coverage?version=${encodeURIComponent(ver)}`);
    }
    case "app-map.frontier": {
      onlyFlags(flags, ["--project", "--min-runs"]);
      const minRuns = flags.has("--min-runs") ? positiveInteger(required(flags, "--min-runs"), "--min-runs", 100) : 1;
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/frontier?min_runs=${minRuns}`);
    }
    case "app-map.diff": {
      onlyFlags(flags, ["--project", "--base", "--head"]);
      const q = new URLSearchParams({ base: required(flags, "--base"), head: required(flags, "--head") });
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/diff?${q.toString()}`);
    }
    case "app-map.path": {
      onlyFlags(flags, ["--project", "--to", "--from"]);
      const q = new URLSearchParams({ to: required(flags, "--to") });
      if (flags.has("--from")) q.set("from", required(flags, "--from"));
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/path?${q.toString()}`);
    }
    case "personas.list": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/personas`);
    case "personas.create": onlyFlags(flags, ["--project", "--input"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/personas`, "POST", input());
    case "personas.update": onlyFlags(flags, ["--project", "--persona", "--input"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/personas/${id(flags, "--persona", "per")}`, "PATCH", input());
    case "hunt.start": {
      onlyFlags(flags, ["--project", "--count", "--personas", "--scope", "--verify-repros", "--openapi-url", "--request-key"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      const count = flags.has("--count") ? positiveInteger(required(flags, "--count"), "--count", 50) : 10;
      const personaIds = flags.has("--personas")
        ? required(flags, "--personas").split(",").map((p) => validateId(p.trim(), "per", "--personas"))
        : [];
      const verifyRepros = optionalBooleanFlag(flags, "--verify-repros");
      const body: Record<string, unknown> = {
        count,
        persona_ids: personaIds,
        verify_repros: verifyRepros === undefined ? true : verifyRepros === "true",
        ...(flags.has("--scope") ? { scope_goal: required(flags, "--scope") } : {}),
        ...(flags.has("--openapi-url") ? { openapi_spec_url: required(flags, "--openapi-url") } : {}),
      };
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/hunts`, "POST", body, undefined, key);
    }
    case "hunt.get": onlyFlags(flags, ["--hunt"]); return api.operation(`/v1/hunts/${id(flags, "--hunt", "hnt")}`);
    case "signals.send": {
      onlyFlags(flags, ["--project", "--message", "--persona", "--request-key"]);
      const key = flags.get("--request-key");
      if (key !== undefined && !/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return api.operation(
        `/v1/projects/${id(flags, "--project", "prj")}/signals`,
        "POST",
        {
          message: required(flags, "--message"),
          ...(flags.has("--persona") ? { persona_id: rawId(flags, "--persona", "per") } : {}),
        },
        undefined,
        key,
      );
    }
    case "builds.list": onlyFlags(flags, ["--project"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds`);
    case "builds.reserve": {
      onlyFlags(flags, ["--project", "--input", "--request-key"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/builds`, "POST", input(), undefined, key);
    }
    case "builds.complete": onlyFlags(flags, ["--build"]); return api.operation(`/v1/builds/${id(flags, "--build", "nbd")}/complete`, "POST", {});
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
      if (flags.has("--group")) query.set("group_id", rawId(flags, "--group", "tgr"));
      if (flags.has("--limit")) query.set("limit", String(positiveInteger(required(flags, "--limit"), "--limit", 100)));
      if (flags.has("--before")) query.set("before", required(flags, "--before"));
      const qs = query.toString();
      return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/tests${qs ? `?${qs}` : ""}`);
    }
    case "tests.create": onlyFlags(flags, ["--project", "--input"]); return api.operation(`/v1/projects/${id(flags, "--project", "prj")}/tests`, "POST", input());
    case "tests.get": onlyFlags(flags, ["--test"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}`);
    case "tests.update": onlyFlags(flags, ["--test", "--version", "--input"]); return api.operation(`/v1/tests/${id(flags, "--test", "tst")}`, "PUT", input(), version());
    case "tests.archive": onlyFlags(flags, ["--test", "--version"]); await api.operation(`/v1/tests/${id(flags, "--test", "tst")}`, "DELETE", undefined, version()); return { archived: true };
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
    case "runs.create": onlyFlags(flags, ["--test"]); return api.create(rawId(flags, "--test", "tst"));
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
    builds: "Usage: qa-army builds <list|reserve|complete> [--project prj_...] [--input JSON --request-key KEY] [--build nbd_...]",
    prs: "Usage: qa-army prs <approval-links|list|get|cancel|rerun|promote|settings|configure|usage|watch|watch-update> --project prj_... | --verification prv_... | --integration int_... | --workspace wsp_... [--input JSON] [--test tst_... --group tgr_...] [--request-key KEY]. approval-links reads QA-observed PR review links and evidence, not approval or merge readiness. The QA.army GitHub App runs dynamic and regression suites on qualifying pull requests and posts the QA.army check; configure/list/get manage dynamic verification, and watch/watch-update manage an existing GitHub deployment watch for regression Groups. Reruns may consume up to three new Runs; planning is included.",
    memories: "Usage: qa-army memories <questions|answer|list|create|update|approve|reject|archive|clear|settings|graph|summary|import|history> --project prj_... [--input JSON] [--memory mem_... --version N]",
    auth: "Usage: qa-army auth <agent-register|agent-claim|status|logout> [options]. agent-register --email E opens the claim link here; add --print-link to print it for relay instead (remote, CI or sandboxed agents), then run agent-claim and enter the relayed code on stdin. agent-claim --new-link true issues a fresh link while the registration is still valid.",
    setup: 'Usage: qa-army setup --app-url <url> --project-name <name> --input <SaveTestRequest-JSON> [--workspace wsp_...]',
    workspaces: "Usage: qa-army workspaces <list|create|get|update|archive|unarchive|delete|star|unstar> [options]\n\nRun `qa-army workspaces <action> --help` or `qa-army docs workspaces <action>` for flags.",
    projects: "Usage: qa-army projects <list|create|archive|unarchive|star|unstar|integrations|test-accounts|agent-email|agent-email-prepare> [options]\n\nRun `qa-army projects <action> --help` or `qa-army docs projects <action>` for flags.",
    groups: "Usage: qa-army groups <list|get|create|update|run|add-test|remove-test> [options]\n\nRun `qa-army groups <action> --help` or `qa-army docs groups <action>` for flags.",
    tests: "Usage: qa-army tests <list|get|create|update|archive|delete|run> [options]\n\nRun `qa-army tests <action> --help` or `qa-army docs tests <action>` for flags.",
    runs: "Usage: qa-army runs <list|create|get|start|watch|wait|cancel|evidence> [options]\n\nRun `qa-army runs <action> --help` or `qa-army docs runs <action>` for flags.",
    evidence: "Usage: qa-army evidence <open|download> --evidence evd_... [--output <new-file>]\n\nRun `qa-army evidence <action> --help` or `qa-army docs evidence <action>` for flags.",
    "api-keys": "Usage: qa-army api-keys <list|create|revoke> [options]",
    capabilities: "Usage: qa-army capabilities [--json]",
    request: 'Usage: qa-army request capability "command or feature"',
  };
  if (tokens[0] && detail[tokens[0]]) return detail[tokens[0]]!;
  return `QA.army CLI ${QA_ARMY_CLI_VERSION}\n\nUsage: qa-army [options] <command>\n\nCommands:\n  auth           WorkOS agent registration and native credential lifecycle\n  status         Show safe authentication metadata\n  setup          Create/reuse a Project and Test, then run it to completion\n  workspaces     Manage, archive, star, and delete sole-owner Workspaces\n  projects       List, create, archive, star, and inspect Projects, integrations & accounts\n  groups         Manage Test Groups and many-to-many Test memberships\n  tests          Manage durable Tests and run individual Tests or Groups remotely\n  runs           List, create, start, wait for, inspect evidence, and cancel Runs\n  evidence       Open JSON/text Run evidence or download verified bytes\n  prs            Read PR evidence links; manage deployment watch and dynamic verification\n  api-keys       Manage profile API keys using an injected user token\n  capabilities   Print supported and request-capability commands\n  docs [topic]   Print agent-friendly CLI documentation, flags, and input schemas\n  request capability <name>\n                 Produce a stable request receipt for a missing capability\n\nOptions:\n  -V, --version  Print version\n  -h, --help     Show help (works on root, resource, and subcommands)\n  --json         Accepted on all commands; successful command output is JSON\n\nProduction API: ${QA_ARMY_API_ORIGIN}/v1\nDocumentation: https://qa.army/cli`;
}

interface SubcommandDoc {
  readonly usage: string;
  readonly summary: string;
  readonly flags: readonly string[];
  readonly input_schema?: Record<string, unknown>;
  readonly examples: readonly string[];
}

const subcommandDocs: Readonly<Record<string, SubcommandDoc>> = {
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
    usage: "qa-army tests create --project prj_... --input '<SaveTestRequest JSON>'",
    summary: "Create a saved Test with ordered plain-language steps.",
    flags: ["--project prj_...  Project ID (required)", "--input JSON       SaveTestRequest object (required)"],
    input_schema: {
      type: "object",
      required: ["name", "enabled", "allow_web_search", "deep_thinking", "steps"],
      properties: {
        name: "string", description: "string|null", group_id: "tgr_...|null", enabled: "boolean",
        allow_web_search: "boolean", deep_thinking: "boolean", ephemeral_created_resource_cleanup: "boolean",
        steps: [{ type: "act|assert|login|signup|verify_otp|verify_link|screenshot", instruction: "string", enabled: "boolean", verification: { expectation: "string", timeout_ms: "number" } }],
      },
    },
    examples: ['qa-army tests create --project prj_... --input \'{"name":"Smoke","enabled":true,"allow_web_search":false,"deep_thinking":false,"steps":[{"type":"assert","instruction":"Heading visible","enabled":true}]}\''],
  },
  "tests run": {
    usage: "qa-army tests run (--test tst_... | --group tgr_... [--project prj_...] [--request-key KEY]) [--wait] [--timeout MS] [--interval MS]",
    summary: "Create and start a cloud Run for one Test or every enabled Test in a Test Group.",
    flags: [
      "--test tst_...         Run a single Test",
      "--group tgr_...        Run all enabled Tests in a Test Group (1-20 Tests)",
      "--project prj_...      Optional Project ID when using --group (inferred from group if omitted)",
      "--request-key KEY      Optional stable idempotency key (8-128 chars) for --group",
      "--wait                 Poll until terminal state and exit 0 only if all passed",
      "--timeout MS           Wait timeout in ms (1000..3600000, default 900000)",
      "--interval MS          Initial poll interval in ms (100..30000, default 1000)",
    ],
    examples: [
      "qa-army tests run --test tst_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --wait --json",
      "qa-army tests run --group tgr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --wait --json",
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

type ResourcePrefix = "wsp" | "prj" | "tgr" | "tst" | "run" | "key" | "mem" | "nbd" | "prv" | "int" | "evd" | "exp" | "hnt" | "per" | "sig";

function rawId(flags: ReadonlyMap<string, string>, name: string, prefix: ResourcePrefix) {
  return validateId(required(flags, name), prefix, name);
}

function id(flags: ReadonlyMap<string, string>, name: string, prefix: ResourcePrefix) {
  return encodeURIComponent(rawId(flags, name, prefix));
}

function validateId(value: string, prefix: ResourcePrefix, label: string) {
  if (!new RegExp(`^${prefix}_[a-f0-9]{32}$`).test(value)) throw new Error(`${label} is invalid`);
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
