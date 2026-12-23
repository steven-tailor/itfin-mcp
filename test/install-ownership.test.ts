import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createSandbox, type EntryReport, type Result, type Sandbox, type SandboxOptions } from "./installHarness.js";

const sandboxes: Sandbox[] = [];
function sandbox(options?: SandboxOptions): Sandbox {
  const box = createSandbox(options);
  sandboxes.push(box);
  return box;
}
afterAll(() => sandboxes.forEach((box) => box.cleanup()));

// Only macOS has Claude Desktop.
const MAC = process.platform === "darwin";
const FIRST = ["--company", "acme"];
const CLAUDE_CLI = [...FIRST, "--clients", "claude", "--mode", "claude=cli"];
const CODEX_CLI = [...FIRST, "--clients", "codex", "--mode", "codex=cli"];
// No final newline, so any rewrite of these files shows.
const USER_COMMAND = "#!/bin/sh\necho my own itfin";
const USER_SKILL = "---\nname: itfin\n---\nMy own skill.";

const read = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file));
const entryFile = (box: Sandbox) => join(box.paths.dir, "node_modules", "itfin-mcp", "dist", "index.js");

async function ok(box: Sandbox, args: string[], env?: Record<string, string>): Promise<Result> {
  const result = await box.install(args, { env });
  expect(result.code, result.output).toBe(0);
  return result;
}

describe.concurrent("files the installer did not write", { timeout: 30_000 }, () => {
  it("keeps the user's own itfin command when no app is in CLI mode", async () => {
    const box = sandbox();
    box.write(box.paths.command, USER_COMMAND);
    await ok(box, [...FIRST, "--clients", "claude"]);
    expect(read(box.paths.command)).toBe(USER_COMMAND);
  });

  it("stops a CLI mode install rather than overwrite the user's own itfin command", async () => {
    const box = sandbox();
    box.write(box.paths.command, USER_COMMAND);
    const result = await box.install(CLAUDE_CLI);
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toContain(box.paths.command);
    expect(read(box.paths.command)).toBe(USER_COMMAND);
  });

  it.each(["claude", "codex"] as const)("stops a CLI mode install rather than overwrite the user's own %s skill", async (app) => {
    const box = sandbox();
    const skill = app === "claude" ? box.paths.claudeSkill : box.paths.codexSkill;
    box.write(skill, USER_SKILL);
    const result = await box.install(app === "claude" ? CLAUDE_CLI : CODEX_CLI);
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toContain(dirname(skill));
    expect(read(skill)).toBe(USER_SKILL);
  });
});

describe.concurrent("MCP registrations", { timeout: 30_000 }, () => {
  it("points every app at the installed server and its config.json", async () => {
    const box = sandbox();
    await ok(box, [...FIRST, "--clients", MAC ? "claude,codex,desktop" : "claude,codex"]);
    const server = { command: join(box.root, "bin", "node"), args: [entryFile(box)], env: { ITFIN_CONFIG: box.paths.config } };
    expect(json(box.paths.claudeJson).mcpServers.itfin).toMatchObject(server);
    expect(read(box.paths.codexConfig)).toContain(`[mcp_servers.itfin.env]\nITFIN_CONFIG = ${JSON.stringify(box.paths.config)}\n`);
    if (MAC) expect(json(box.paths.desktopConfig).mcpServers.itfin).toMatchObject(server);
  });

  it("gives Codex's itfin tools 240 seconds, enough for the login", async () => {
    const box = sandbox();
    await ok(box, [...FIRST, "--clients", "codex"]);
    // Inside the itfin section: no other section header in between.
    expect(read(box.paths.codexConfig)).toMatch(/^\[mcp_servers\.itfin\]\n(?:(?!\[).*\n)*?tool_timeout_sec = 240\n/m);
  });
});

describe.concurrent("old servers after an update", { timeout: 30_000 }, () => {
  // No process has this id, so even the real kill could not stop anything.
  const PID = "999999999";
  // Characters that mean something in a regular expression.
  const FOLDER = "v1.2 (a+b) [x] {2} ^$ ?*|";

  /** Updates an older package, with a fake pgrep that finds one server and a fake kill. */
  async function update() {
    const box = sandbox();
    const dir = join(box.home, FOLDER);
    box.write(join(dir, "node_modules", "itfin-mcp", "package.json"), JSON.stringify({ version: "0.0.1" }));
    const pattern = join(box.root, "pattern.txt");
    const killed = join(box.root, "killed.txt");
    const pgrep = join(box.root, "bin", "pgrep");
    box.write(pgrep, `#!/bin/sh\nprintf '%s' "$2" >'${pattern}'\necho ${PID}\n`);
    chmodSync(pgrep, 0o755);
    // kill is built into bash, so a function that bash reads at startup takes its place.
    const functions = join(box.root, "functions.sh");
    box.write(functions, `kill() { echo "$@" >>'${killed}'; }\n`);
    const result = await ok(box, [...FIRST, "--clients", "claude", "--dir", dir], { BASH_ENV: functions });
    return { box, dir, result, pattern: read(pattern), killed: existsSync(killed) ? read(killed) : "" };
  }

  it("stops the servers that are found", async () => {
    const { result, killed } = await update();
    expect(killed).toBe(`${PID}\n`);
    expect(result.output).toContain("Stopping 1 running itfin-mcp server(s)");
  });

  it("looks only for servers of the install folder, whatever characters it has", async () => {
    const { box, dir, pattern } = await update();
    // grep -E reads the same regular expressions as pgrep.
    const matches = (line: string) => {
      try {
        execFileSync("/usr/bin/grep", ["-qE", "--", pattern], { input: `${line}\n`, stdio: ["pipe", "ignore", "pipe"] });
        return true;
      } catch (err) {
        if ((err as { status?: number }).status === 1) return false;
        throw err;
      }
    };
    const entry = "node_modules/itfin-mcp/dist/index.js";
    expect(matches(`/usr/local/bin/node ${dir}/${entry}`), pattern).toBe(true);
    // A git clone from before the npm package.
    expect(matches(`node ${dir}/dist/index.js`), pattern).toBe(true);
    for (const other of [
      `node ${join(box.home, ".itfin-mcp")}/${entry}`,
      `node ${join(box.home, FOLDER.replace(".", "x"))}/${entry}`,
      `node ${dir}/${entry} cli projects`,
      `wrapper node ${dir}/${entry}`,
    ]) {
      expect(matches(other), other).toBe(false);
    }
  });
});

describe.concurrent("the itfin command file", { timeout: 30_000 }, () => {
  it("is executable", async () => {
    const box = sandbox();
    await ok(box, CLAUDE_CLI);
    expect(statSync(box.paths.command).mode & 0o111).toBe(0o111);
  });

  it("starts Node from a path with special characters", async () => {
    const box = sandbox({ binName: "bin $(touch marker) 'a' \"b\"" });
    await ok(box, CLAUDE_CLI);
    const result = await box.itfin(["projects"]);
    expect(result.code, result.output).toBe(0);
    expect((JSON.parse(result.stdout) as EntryReport).args).toEqual(["cli", "projects"]);
    expect(existsSync(join(box.home, "marker"))).toBe(false);
  });
});

describe.concurrent("moved and unusual app settings", { timeout: 30_000 }, () => {
  it("looks for the Claude Code registration in CLAUDE_CONFIG_DIR", async () => {
    const box = sandbox();
    const folder = join(box.home, "claude-elsewhere");
    box.write(join(folder, ".claude.json"), JSON.stringify({ mcpServers: { itfin: { command: "node" } } }));
    box.set({ claude: { remove: "keep" } });
    const result = await box.install(CLAUDE_CLI, { env: { CLAUDE_CONFIG_DIR: folder } });
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toContain(join(folder, ".claude.json"));
    expect(existsSync(box.paths.claudeSkill)).toBe(false);
  });

  it("checks the registration and writes the rules in CODEX_HOME", async () => {
    const box = sandbox();
    const env = { CODEX_HOME: join(box.home, "codex-elsewhere") };
    const config = join(env.CODEX_HOME, "config.toml");
    box.write(config, '[mcp_servers.itfin]\ncommand = "node"\n');
    box.set({ codex: { remove: "keep" } });
    const stopped = await box.install(CODEX_CLI, { env });
    expect(stopped.code, stopped.output).not.toBe(0);
    expect(stopped.stderr).toContain(config);

    box.set({ codex: { remove: "normal" } });
    await ok(box, CODEX_CLI, env);
    expect(read(join(env.CODEX_HOME, "rules", "itfin.rules"))).toContain('["itfin", "entries"]');
    expect(existsSync(join(box.home, ".codex"))).toBe(false);
  });

  it("stops after a failed Codex removal when config.toml mentions itfin in any form", async () => {
    const box = sandbox();
    box.write(box.paths.codexConfig, '[mcp_servers."itfin"]\ncommand = "node"\n');
    box.set({ codex: { remove: "fail" } });
    const result = await box.install(CODEX_CLI);
    expect(result.code, result.output).not.toBe(0);
    expect(existsSync(box.paths.codexSkill)).toBe(false);
  });

  it("goes on after a successful Codex removal when config.toml mentions itfin elsewhere", async () => {
    const box = sandbox();
    box.write(box.paths.codexConfig, '[projects."/work/itfin"]\ntrust_level = "trusted"\n');
    await ok(box, CODEX_CLI);
    expect(existsSync(box.paths.codexSkill)).toBe(true);
  });

  it("drops a Claude Code with an invalid settings.json and keeps the list of added rules", async () => {
    const box = sandbox();
    await ok(box, [...FIRST, "--clients", "claude,codex", "--mode", "claude=cli"]);
    const added = json(box.paths.config).added.claudePermissions;
    box.write(box.paths.claudeSettings, "{not json");
    // In CLI mode there is no registration, so one is put back to see that it is removed.
    box.write(box.paths.claudeJson, JSON.stringify({ mcpServers: { itfin: { command: "node" } } }));

    const result = await ok(box, ["--clients", "codex"]);

    expect(result.output).toMatch(/^!.*settings\.json/m);
    expect(read(box.paths.claudeSettings)).toBe("{not json");
    expect(json(box.paths.claudeJson).mcpServers.itfin).toBeUndefined();
    expect(existsSync(box.paths.claudeSkill)).toBe(false);
    expect(json(box.paths.config).apps).toEqual({ codex: "mcp" });
    expect(json(box.paths.config).added.claudePermissions).toEqual(added);
  });

  it.skipIf(!MAC)("asks to restart Claude Desktop after removing it", async () => {
    const box = sandbox();
    await ok(box, [...FIRST, "--clients", "claude,desktop"]);
    const result = await ok(box, ["--clients", "claude"]);
    expect(result.output).toMatch(/Restart Claude Desktop.*unload the server/);
  });
});
