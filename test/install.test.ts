import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createSandbox, type EntryReport, type Sandbox, type SandboxOptions } from "./installHarness.js";

const sandboxes: Sandbox[] = [];
function sandbox(options?: SandboxOptions): Sandbox {
  const box = createSandbox(options);
  sandboxes.push(box);
  return box;
}
afterAll(() => sandboxes.forEach((box) => box.cleanup()));

const FIRST = ["--company", "acme"];
const CODEX_CLI = [...FIRST, "--clients", "codex", "--mode", "codex=cli"];
const CLAUDE_CLI = [...FIRST, "--clients", "claude", "--mode", "claude=cli"];
// CRLF and no final newline, so any rewrite of the file shows.
const USER_RULES = '# my own rules\r\nprefix_rule(pattern=["itfin", "log"], decision="allow")';

describe("install harness", () => {
  it.each([
    ["the real home folder", userInfo().homedir],
    ["a folder outside the temporary folder", "/nonexistent-itfin-home"],
  ])("starts no process when HOME is %s", (_, home) => {
    // A fake spawn: even a broken guard cannot run the installer here.
    const spawn = vi.fn();
    const box = sandbox({ spawn: spawn as never });
    expect(() => box.install(CODEX_CLI, { env: { HOME: home } })).toThrow(/Unsafe test run/);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe.concurrent("AC1: a Codex rules file the installer did not write", { timeout: 30_000 }, () => {
  function withUserRules() {
    const box = sandbox();
    box.write(box.paths.codexRules, USER_RULES);
    return box;
  }

  function expectInstalledBesideUserRules(box: Sandbox) {
    expect(readFileSync(box.paths.codexRules)).toEqual(Buffer.from(USER_RULES));
    expect(existsSync(box.paths.codexSkill)).toBe(true);
    expect(existsSync(box.paths.command)).toBe(true);
  }

  it("does not stop the install with --no-permissions", async () => {
    const box = withUserRules();
    const result = await box.install([...CODEX_CLI, "--no-permissions"]);
    expect(result.code, result.output).toBe(0);
    expectInstalledBesideUserRules(box);
  });

  it("does not stop an update when the saved choice is no permissions", async () => {
    const box = sandbox();
    const first = await box.install([...CODEX_CLI, "--no-permissions"]);
    expect(first.code, first.output).toBe(0);
    box.write(box.paths.codexRules, USER_RULES);
    const update = await box.install([]);
    expect(update.code, update.output).toBe(0);
    expectInstalledBesideUserRules(box);
  });

  it("stops the install before any app is changed when permissions are on", async () => {
    const box = sandbox({ registered: { claude: true, codex: true } });
    box.write(box.paths.codexRules, USER_RULES);
    const before = box.snapshot();
    const result = await box.install([...FIRST, "--clients", "claude,codex", "--mode", "claude=cli,codex=cli"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`${box.paths.codexRules} already exists and was not written by itfin-mcp. Remove or rename it.`);
    // Only the installed package is new, and the snapshot leaves it out.
    expect(box.snapshot()).toEqual(before);
    const changes = [...box.calls("claude"), ...box.calls("codex")].filter((call) => call.args[1] !== "get");
    expect(changes).toEqual([]);
  });

  it("can be repaired after that stop by running again with --no-permissions", async () => {
    const box = withUserRules();
    const stopped = await box.install(CODEX_CLI);
    expect(stopped.code).not.toBe(0);
    const result = await box.install([...CODEX_CLI, "--no-permissions"]);
    expect(result.code, result.output).toBe(0);
    expectInstalledBesideUserRules(box);
  });
});

describe.concurrent("AC3: install folders with special characters", { timeout: 30_000 }, () => {
  const shells = ["/bin/sh", "/bin/dash"].filter((shell) => existsSync(shell));

  /** Runs the installed command and checks which entry file and config.json it uses. */
  async function expectWorkingCommand(box: Sandbox, dir: string) {
    const elsewhere = join(box.home, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    for (const shell of shells) {
      const result = await box.itfin(["projects", "--note", "two words"], { shell, cwd: elsewhere });
      expect(result.code, `${shell}: ${result.output}`).toBe(0);
      const report = JSON.parse(result.stdout) as EntryReport;
      expect(report.args).toEqual(["cli", "projects", "--note", "two words"]);
      expect(isAbsolute(report.entry) && isAbsolute(report.config!), result.stdout).toBe(true);
      expect(realpathSync(report.entry)).toBe(join(dir, "node_modules", "itfin-mcp", "dist", "index.js"));
      expect(realpathSync(report.config!)).toBe(join(dir, "config.json"));
      expect(JSON.parse(readFileSync(report.config!, "utf8")).url).toBe("https://acme.itfin.io");

      const override = join(box.home, "other $HOME config.json");
      const overridden = await box.itfin(["projects"], { shell, cwd: elsewhere, env: { ITFIN_CONFIG: override } });
      expect(overridden.code, `${shell}: ${overridden.output}`).toBe(0);
      expect((JSON.parse(overridden.stdout) as EntryReport).config).toBe(override);
    }
    // No part of a path ran as a command, neither during the install nor in the command.
    const ran = [box.home, elsewhere, dir].filter((folder) => existsSync(join(folder, "marker")));
    expect(ran).toEqual([]);
  }

  it.each([
    ["a space", "with space"],
    ["a dollar sign", "a$HOME-b"],
    ["a command substitution", "a$(touch marker)b"],
    ["a backtick", "a`touch marker`b"],
    ["a double quote", 'a"; touch marker; "b'],
    ["a single quote", "a'; touch marker; 'b"],
  ])("gives a working itfin command for a folder with %s", async (_, name) => {
    const box = sandbox();
    const dir = join(box.home, name);
    const result = await box.install([...CLAUDE_CLI, "--dir", dir]);
    expect(result.code, result.output).toBe(0);
    await expectWorkingCommand(box, dir);
  });

  it("gives a working itfin command for a relative --dir", async () => {
    const box = sandbox();
    const result = await box.install([...CLAUDE_CLI, "--dir", "relative dir"]);
    expect(result.code, result.output).toBe(0);
    await expectWorkingCommand(box, join(box.home, "relative dir"));
  });

  it("gives a working command when the run after a failed npm succeeds", async () => {
    const box = sandbox();
    const dir = join(box.home, "a$HOME `b`");
    box.set({ npmFailures: 1 });
    const failed = await box.install([...CLAUDE_CLI, "--dir", dir]);
    expect(failed.code).not.toBe(0);
    expect(existsSync(box.paths.command)).toBe(false);
    const result = await box.install([...CLAUDE_CLI, "--dir", dir]);
    expect(result.code, result.output).toBe(0);
    await expectWorkingCommand(box, dir);
  });

  // Node cannot load modules from a folder with a backslash, so such a folder is refused.
  it.each([
    ["--dir", undefined, "a\\b"],
    ["the home folder", "ho\\me", undefined],
  ])("refuses a backslash in %s before anything is changed", async (_, homeName, dirName) => {
    const box = sandbox({ homeName, registered: { claude: true } });
    const before = box.snapshot();
    const dir = dirName ? ["--dir", join(box.home, dirName)] : [];
    const result = await box.install([...CLAUDE_CLI, ...dir]);
    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toMatch(/backslash|\\/i);
    expect(box.calls()).toEqual([]);
    expect(box.snapshot()).toEqual(before);
    if (dirName) expect(existsSync(join(box.home, dirName))).toBe(false);
  });
});

describe.concurrent("automatic Microsoft sign-in", { timeout: 30_000 }, () => {
  it("keeps the account on an update", async () => {
    const box = sandbox();
    const first = await box.install(CODEX_CLI);
    expect(first.code, first.output).toBe(0);
    const config = JSON.parse(readFileSync(box.paths.config, "utf8"));
    box.write(box.paths.config, JSON.stringify({ ...config, microsoftEmail: "me@acme.com" }));
    const update = await box.install([]);
    expect(update.code, update.output).toBe(0);
    expect(JSON.parse(readFileSync(box.paths.config, "utf8"))).toEqual({ ...config, microsoftEmail: "me@acme.com" });
  });
});
