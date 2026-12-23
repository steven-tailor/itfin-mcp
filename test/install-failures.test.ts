import { chmodSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "./installHarness.js";

const sandboxes: Sandbox[] = [];
const locked: string[] = [];
function sandbox(): Sandbox {
  const box = createSandbox();
  sandboxes.push(box);
  return box;
}
/** A folder that cannot be changed: nothing in it can be removed. */
function lock(folder: string): void {
  chmodSync(folder, 0o555);
  locked.push(folder);
}
function unlock(folder: string): void {
  chmodSync(folder, 0o755);
}
afterAll(() => {
  locked.filter((folder) => existsSync(folder)).forEach(unlock);
  sandboxes.forEach((box) => box.cleanup());
});

const FIRST = ["--company", "acme"];
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const apps = (box: Sandbox) => JSON.parse(read(box.paths.config)).apps;
const registered = {
  claude: (box: Sandbox) => read(box.paths.claudeJson).includes('"itfin"'),
  codex: (box: Sandbox) => read(box.paths.codexConfig).includes("[mcp_servers.itfin]"),
};

async function installed(args: string[]): Promise<Sandbox> {
  const box = sandbox();
  const first = await box.install([...FIRST, ...args]);
  expect(first.code, first.output).toBe(0);
  return box;
}

describe.concurrent("a later app fails after an earlier one went to CLI mode", { timeout: 30_000 }, () => {
  async function failedSwitch() {
    const box = await installed(["--clients", "claude,codex"]);
    box.set({ codex: { remove: "fail" } });
    const result = await box.install(["--mode", "claude=cli"]);
    expect(result.code).not.toBe(0);
    return box;
  }

  it("leaves the earlier app with a working itfin command", async () => {
    const box = await failedSwitch();
    expect(existsSync(box.paths.claudeSkill)).toBe(true);
    const run = await box.itfin(["projects"]);
    expect(run.code, run.output).toBe(0);
  });

  it("ends clean when run again after Codex works", async () => {
    const box = await failedSwitch();
    box.set({ codex: { remove: "normal" } });
    const result = await box.install(["--mode", "claude=cli"]);
    expect(result.code, result.output).toBe(0);
    expect(apps(box)).toEqual({ claude: "cli", codex: "mcp" });
    expect(existsSync(box.paths.command)).toBe(true);
    expect(registered.claude(box)).toBe(false);
    expect(registered.codex(box)).toBe(true);
  });

  it("still stops before any app is changed when the itfin command is the user's own", async () => {
    const box = await installed(["--clients", "claude,codex"]);
    box.write(box.paths.command, "#!/bin/sh\necho mine\n");
    const before = box.snapshot();
    const result = await box.install(["--mode", "claude=cli"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`${box.paths.command} already exists and is not the itfin-mcp CLI.`);
    expect(box.snapshot()).toEqual(before);
  });
});

describe.concurrent("an installed package older than the installer", { timeout: 30_000 }, () => {
  it("stops before anything is removed and says why", async () => {
    const box = await installed(["--clients", "claude,codex"]);
    // As in the previous release, the helpers do not know the newer commands.
    const helpers = join(box.root, "package", "scripts", "install-helpers.mjs");
    writeFileSync(helpers, read(helpers).replace(/case "(claude-registration|desktop-unregister)"/g, 'case "not-$1"'));
    const before = box.snapshot();
    const changes = () => [...box.calls("claude"), ...box.calls("codex")].filter((call) => call.args[1] !== "get").length;
    const earlier = changes();
    const result = await box.install(["--mode", "claude=cli"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("is older than this installer");
    expect(result.stderr).toContain("ITFIN_MCP_PACKAGE");
    expect(result.stderr).toContain("run the same command again");
    expect(box.snapshot()).toEqual(before);
    expect(changes()).toBe(earlier);
  });
});

// Root can remove files from any folder.
describe.skipIf(process.getuid?.() === 0)("a skill or rules file that cannot be removed", { concurrent: true, timeout: 30_000 }, () => {
  const CASES = [
    { name: "Claude Code skill", app: "claude", other: "codex", file: (box: Sandbox) => box.paths.claudeSkill },
    { name: "Codex skill", app: "codex", other: "claude", file: (box: Sandbox) => box.paths.codexSkill },
    { name: "Codex rules file", app: "codex", other: "claude", file: (box: Sandbox) => box.paths.codexRules },
  ] as const;

  it.each(CASES)("keeps a dropped app listed: $name", async ({ app, other, file }) => {
    const box = await installed(["--clients", "claude,codex", "--mode", `${app}=cli`]);
    const path = file(box);
    lock(dirname(path));
    const result = await box.install(["--clients", other]);
    expect(result.code).not.toBe(0);
    expect(result.output).not.toContain("Removed ITFin from");
    expect(result.stderr).toContain(`Could not remove ${path}`);
    expect(apps(box)[app]).toBe("cli");

    unlock(dirname(path));
    const again = await box.install(["--clients", other]);
    expect(again.code, again.output).toBe(0);
    expect(existsSync(path)).toBe(false);
    expect(apps(box)).toEqual({ [other]: "mcp" });
  });

  it.each(CASES)("does not register the server beside it: $name", async ({ app, file }) => {
    const box = await installed(["--clients", app, "--mode", `${app}=cli`]);
    const path = file(box);
    lock(dirname(path));
    const result = await box.install(["--mode", `${app}=mcp`]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`Could not remove ${path}`);
    expect(registered[app](box)).toBe(false);
    expect(apps(box)[app]).toBe("cli");

    unlock(dirname(path));
    const again = await box.install(["--mode", `${app}=mcp`]);
    expect(again.code, again.output).toBe(0);
    expect(existsSync(path)).toBe(false);
    expect(registered[app](box)).toBe(true);
  });

  it("does not stop the install when the dropped app's program is gone", async () => {
    const box = await installed(["--clients", "claude,codex", "--mode", "claude=cli"]);
    box.gone("claude");
    lock(dirname(box.paths.claudeSkill));
    const result = await box.install(["--clients", "codex"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toContain("Removed ITFin from");
    expect(result.output).toContain(`! Could not remove ${box.paths.claudeSkill}`);
    expect(apps(box).claude).toBe("cli");
  });

  it("stops when Codex's permissions are switched off and its rules file stays", async () => {
    const box = await installed(["--clients", "codex", "--mode", "codex=cli"]);
    lock(dirname(box.paths.codexRules));
    const result = await box.install(["--no-permissions"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`Could not remove ${box.paths.codexRules}`);
  });
});

// Root can write any file.
describe.skipIf(process.getuid?.() === 0)("a file that cannot be written", { concurrent: true, timeout: 30_000 }, () => {
  it("does not report success when the itfin command stays as it was", async () => {
    const box = await installed(["--clients", "claude", "--mode", "claude=cli"]);
    chmodSync(box.paths.command, 0o555);
    const result = await box.install([]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).not.toContain("is installed in");
    expect(result.stderr).toContain(box.paths.command);
  });

  it("says so when writing the itfin command fails", async () => {
    const box = await installed(["--clients", "claude"]);
    // A link into a missing folder passes the checks, so only the write itself can fail.
    box.write(box.paths.command, "");
    rmSync(box.paths.command);
    symlinkSync(join(box.home, "missing", "itfin"), box.paths.command);
    const result = await box.install(["--mode", "claude=cli"]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toContain(`Could not write ${box.paths.command}`);
  });

  it("does not report success when the Codex rules file stays as it was", async () => {
    const box = await installed(["--clients", "codex", "--mode", "codex=cli"]);
    chmodSync(box.paths.codexRules, 0o444);
    lock(dirname(box.paths.codexRules));
    const result = await box.install([]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).not.toContain("Allowed read-only itfin commands");
    expect(result.output).not.toContain("is installed in");
    expect(result.stderr).toContain(`Could not write ${box.paths.codexRules}`);
  });

  it.each(["claude", "codex"] as const)("changes no app when the itfin command cannot be created: %s", async (app) => {
    const box = await installed(["--clients", app]);
    const folder = dirname(box.paths.command);
    // The nearest folder that exists decides, here two levels above the command.
    box.write(join(box.home, ".local", "keep"), "");
    lock(join(box.home, ".local"));
    const before = box.snapshot();
    const result = await box.install(["--mode", `${app}=cli`]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toContain(`Cannot write ${box.paths.command}`);
    expect(registered[app](box)).toBe(true);
    expect(apps(box)[app]).toBe("mcp");
    expect(box.snapshot()).toEqual(before);
    expect(existsSync(folder)).toBe(false);
  });
});
