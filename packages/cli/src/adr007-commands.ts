// SPDX-License-Identifier: MIT
import type { VenkatApi } from "./api.js";

export const ADR007_SUPPORTED_COMMANDS = [
  "explore create", "explore get", "explore cancel",
  "app-map coverage", "app-map frontier", "app-map diff", "app-map path",
  "personas list", "personas create", "personas update",
  "hunt start", "hunt get",
] as const;

export const ADR007_API_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  explore: ["create", "get", "cancel"],
  "app-map": ["coverage", "frontier", "diff", "path"],
  personas: ["list", "create", "update"],
  hunt: ["start", "get"],
};

type Adr007Prefix = "prj" | "exp" | "hnt" | "per";

function required(flags: ReadonlyMap<string, string>, name: string): string {
  const value = flags.get(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function onlyFlags(flags: ReadonlyMap<string, string>, allowed: readonly string[]) {
  for (const name of flags.keys()) if (!allowed.includes(name)) throw new Error(`Unknown option: ${name}`);
}

function validateId(value: string, prefix: Adr007Prefix, label: string): string {
  if (!new RegExp(`^${prefix}_[a-f0-9]{32}$`).test(value)) throw new Error(`${label} is invalid`);
  return value;
}

function rawId(flags: ReadonlyMap<string, string>, name: string, prefix: Adr007Prefix): string {
  return validateId(required(flags, name), prefix, name);
}

function id(flags: ReadonlyMap<string, string>, name: string, prefix: Adr007Prefix): string {
  return encodeURIComponent(rawId(flags, name, prefix));
}

function positiveInteger(value: string, label: string, maximum = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error(`${label} is invalid`);
  return parsed;
}

function optionalBooleanFlag(flags: ReadonlyMap<string, string>, name: string): "true" | "false" | undefined {
  const value = flags.get(name);
  if (value === undefined) return undefined;
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value;
}

function jsonObject(value: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(value) as unknown; } catch { throw new Error("--input must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("--input must be a JSON object");
  return parsed as Record<string, unknown>;
}

export async function executeAdr007Command(
  api: VenkatApi,
  resource: string,
  action: string,
  flags: ReadonlyMap<string, string>,
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  const input = () => jsonObject(required(flags, "--input"));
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
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/explore-runs`, "POST", body, undefined, key) };
    }
    case "explore.get":
      onlyFlags(flags, ["--explore-run"]);
      return { handled: true, result: await api.operation(`/v1/explore-runs/${id(flags, "--explore-run", "exp")}`) };
    case "explore.cancel": {
      onlyFlags(flags, ["--explore-run", "--request-key"]);
      const key = required(flags, "--request-key");
      if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(key)) throw new Error("--request-key must be 8-128 safe characters");
      return { handled: true, result: await api.operation(`/v1/explore-runs/${id(flags, "--explore-run", "exp")}/cancel`, "POST", {}, undefined, key) };
    }
    case "app-map.coverage": {
      onlyFlags(flags, ["--project", "--build-version"]);
      const ver = required(flags, "--build-version");
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/coverage?version=${encodeURIComponent(ver)}`) };
    }
    case "app-map.frontier": {
      onlyFlags(flags, ["--project", "--min-runs"]);
      const minRuns = flags.has("--min-runs") ? positiveInteger(required(flags, "--min-runs"), "--min-runs", 100) : 1;
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/frontier?min_runs=${minRuns}`) };
    }
    case "app-map.diff": {
      onlyFlags(flags, ["--project", "--base", "--head"]);
      const q = new URLSearchParams({ base: required(flags, "--base"), head: required(flags, "--head") });
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/diff?${q.toString()}`) };
    }
    case "app-map.path": {
      onlyFlags(flags, ["--project", "--to", "--from"]);
      const q = new URLSearchParams({ to: required(flags, "--to") });
      if (flags.has("--from")) q.set("from", required(flags, "--from"));
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/app-map/path?${q.toString()}`) };
    }
    case "personas.list":
      onlyFlags(flags, ["--project"]);
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/personas`) };
    case "personas.create":
      onlyFlags(flags, ["--project", "--input"]);
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/personas`, "POST", input()) };
    case "personas.update":
      onlyFlags(flags, ["--project", "--persona", "--input"]);
      if (flags.has("--project")) rawId(flags, "--project", "prj");
      return { handled: true, result: await api.operation(`/v1/personas/${id(flags, "--persona", "per")}`, "PATCH", input()) };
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
      return { handled: true, result: await api.operation(`/v1/projects/${id(flags, "--project", "prj")}/bug-hunts`, "POST", body, undefined, key) };
    }
    case "hunt.get":
      onlyFlags(flags, ["--hunt"]);
      return { handled: true, result: await api.operation(`/v1/hunts/${id(flags, "--hunt", "hnt")}`) };
    default:
      return { handled: false };
  }
}
