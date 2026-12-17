import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { effortsOf, REGISTRY, resolveModel } from "./registry/index.ts";

function optional(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  return readFileSync(path, "utf8");
}

function lines(text: string) {
  return text.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
}

export function assignments(text: string) {
  const roles = new Map<string, string[]>();
  for (const line of lines(text)) {
    const role = REGISTRY.roleDefaults.find(entry => line.startsWith(entry.role + ":"));
    if (!role) throw new Error("Unknown shared role or setting: " + line.split(":")[0]);
    if (roles.has(role.role)) throw new Error("Duplicate role: " + role.role);
    const value = line.slice(role.role.length + 1).trim();
    const lanes = /^orchestrator-inline(?: +\([^()]*\))?$/.test(value)
      ? ["orchestrator-inline"] : value.split(",").map(lane => lane.trim());
    if (role.lanes.length === 1 && lanes.length !== 1) throw new Error("Expected one assignment for " + role.role);
    for (const lane of lanes) {
      if (lane === "orchestrator-inline" && lanes.length === 1) continue;
      const parts = /^([a-z][a-z0-9-]*):([A-Za-z0-9._/-]+)@([a-z]+)$/.exec(lane);
      if (!parts) throw new Error("Invalid assignment for " + role.role + ": " + lane);
      const [, provider, model, effort] = parts;
      const match = resolveModel(provider, model);
      if (match.kind === "unregistered" || match.kind === "stale-revision")
        throw new Error("Unsupported model for " + role.role + ": " + lane);
      const allowed = match.kind === "kept" ? match.predecessor.efforts : effortsOf(match.family);
      if (!allowed.some(value => value === effort)) throw new Error("Invalid effort for " + role.role + ": " + lane);
    }
    roles.set(role.role, lanes);
  }
  for (const { role } of REGISTRY.roleDefaults) {
    if (!roles.has(role)) throw new Error("Missing shared role: " + role);
  }
  return Object.fromEntries(roles);
}

function writerSettings(text: string) {
  const writers = new Map<string, string>();
  for (const line of lines(text)) {
    const match = /^([a-z][a-z0-9-]*) writer sandbox: (bounded|full-access)$/.exec(line);
    if (!match || !REGISTRY.adapters.some(adapter => adapter.id === match[1]) || writers.has(match[1]))
      throw new Error("Invalid or duplicate local writer setting: " + line);
    writers.set(match[1], match[2]);
  }
  return Object.fromEntries(writers);
}

export function policy(parent: string, env: NodeJS.ProcessEnv, home: string) {
  if (parent !== "claude" && parent !== "codex") throw new Error("Expected claude or codex");
  const fixture = env.PSTACK_FIXTURE_HOME;
  if (fixture !== undefined && !isAbsolute(fixture)) throw new Error("Expected absolute PSTACK_FIXTURE_HOME");
  const config = fixture ? join(fixture, "." + parent)
    : (parent === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME) || join(home, "." + parent);
  const path = join(fixture ?? home, ".agents", "pstack-models.md");
  const local = join(config, "pstack-writers.md");
  const sheet = optional(path);
  const settings = optional(local);
  if (sheet === undefined) {
    if (settings !== undefined) throw new Error("Missing shared policy: " + path);
    return { mode: "legacy", config, path } as const;
  }
  return { mode: "shared", path, local, roles: assignments(sheet), writers: writerSettings(settings ?? "") } as const;
}

if (import.meta.main) {
  try {
    const [parent, ...extra] = Bun.argv.slice(2);
    if (extra.length) throw new Error("Unexpected arguments");
    const result = parent === "check" ? assignments(await Bun.stdin.text()) : policy(parent, process.env, homedir());
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
