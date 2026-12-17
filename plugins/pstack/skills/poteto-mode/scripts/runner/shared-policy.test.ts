import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assignments, policy } from "./shared-policy.ts";
import { REGISTRY } from "./registry/index.ts";

const sheet = REGISTRY.roleDefaults.map(({ role, lanes }) => role + ": " + (
  role === "judgment and prose" ? "orchestrator-inline"
  : role === "swarm workers" ? "codex:gpt-5.6-sol@low"
  : lanes.length > 1 ? "claude:opus@medium, codex:gpt-5.6-sol@high" : "codex:gpt-5.6-sol@high"
)).join("\n");

test("keeps older exact pins, panel order, inline work and per-role effort", () => {
  const roles = assignments("# defaults: 3\n" + sheet);
  expect(roles["feature, refactoring"]).toEqual(["codex:gpt-5.6-sol@high"]);
  expect(roles["swarm workers"]).toEqual(["codex:gpt-5.6-sol@low"]);
  expect(roles["arena runners"]).toEqual(["claude:opus@medium", "codex:gpt-5.6-sol@high"]);
  expect(roles["judgment and prose"]).toEqual(["orchestrator-inline"]);
  expect(assignments(sheet.replace("orchestrator-inline", "orchestrator-inline (no spawn, stay in-session)"))).toEqual(roles);
});

test("never completes a partial sheet from defaults or imports permissions", () => {
  for (const invalid of [sheet.slice(sheet.indexOf("\n")), sheet + "\n" + sheet,
    sheet + "\ncodex writer sandbox: full-access", sheet.replace("@high", "@bogus"),
    sheet.replace("gpt-5.6-sol", "unknown"), sheet.replace("@low", "@low, claude:opus@medium")]) {
    expect(() => assignments(invalid)).toThrow();
  }
});

test("fixture isolates both parents, writer rights stay local, missing policy stops after opt-in", () => {
  const root = mkdtempSync(join(tmpdir(), "policy space "));
  try {
    const env = { PSTACK_FIXTURE_HOME: root };
    const resolve = (parent: string) => policy(parent, env, "/unused");
    expect(resolve("codex").mode).toBe("legacy");
    for (const dir of [".agents", ".claude", ".codex"]) mkdirSync(join(root, dir));
    writeFileSync(join(root, ".claude/pstack-writers.md"), "codex writer sandbox: full-access");
    expect(() => resolve("claude")).toThrow("Missing shared policy");
    writeFileSync(join(root, ".agents/pstack-models.md"), sheet);
    expect(resolve("claude").writers).toEqual({ codex: "full-access" });
    expect(resolve("codex").writers).toEqual({});
    expect(resolve("codex").roles).toEqual(resolve("claude").roles);
    expect(policy("codex", { CODEX_HOME: join(root, ".claude") }, root).writers).toEqual({ codex: "full-access" });
    writeFileSync(join(root, ".claude/pstack-writers.md"), "codex writer sandbox: enabled");
    expect(() => resolve("claude")).toThrow("Invalid or duplicate");
  } finally {
    rmSync(root, { recursive: true });
  }
});
