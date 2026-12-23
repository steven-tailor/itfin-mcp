import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "./installHarness.js";

const sandboxes: Sandbox[] = [];
function sandbox(): Sandbox {
  const box = createSandbox({ registered: { claude: true } });
  sandboxes.push(box);
  return box;
}
afterAll(() => sandboxes.forEach((box) => box.cleanup()));

const ENTRY = "// the server of the git clone\n";

/** An install from before the npm package: a clean git clone in the install folder. */
function cloneInstall(box: Sandbox): void {
  const { dir } = box.paths;
  box.write(join(dir, "dist", "index.js"), ENTRY);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
      env: { HOME: box.home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: "pipe",
    });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/steven-tailor/itfin-mcp.git");
  git("add", ".");
  git("commit", "-q", "-m", "clone");
}

describe.concurrent("an older package than the installer, over a git-clone install", { timeout: 30_000 }, () => {
  it.each([
    ["does not know the newer commands", "process.exit(1);\n"],
    ["has no installer helpers", null],
  ])("stops before the clone is replaced when the package %s", async (_, helpers) => {
    const box = sandbox();
    cloneInstall(box);
    const file = join(box.root, "package", "scripts", "install-helpers.mjs");
    if (helpers === null) execFileSync("/bin/rm", [file]);
    else box.write(file, helpers);
    const registration = readFileSync(box.paths.claudeJson, "utf8");

    const result = await box.install(["--company", "acme", "--clients", "claude"]);

    expect(result.code, result.output).not.toBe(0);
    expect(result.stderr).toMatch(/older than this installer/);
    expect(readFileSync(join(box.paths.dir, "dist", "index.js"), "utf8")).toBe(ENTRY);
    expect(existsSync(join(box.paths.dir, ".git"))).toBe(true);
    expect(readFileSync(box.paths.claudeJson, "utf8")).toBe(registration);
    // Neither the new copy nor a config stays.
    expect(readdirSync(box.home).filter((name) => name.startsWith(".itfin-mcp"))).toEqual([".itfin-mcp"]);
    expect(readdirSync(box.paths.dir).sort()).toEqual([".git", "dist"]);
  });

  it("replaces the clone when the package is new enough", async () => {
    const box = sandbox();
    cloneInstall(box);
    const result = await box.install(["--company", "acme", "--clients", "claude"]);
    expect(result.code, result.output).toBe(0);
    expect(existsSync(join(box.paths.dir, ".git"))).toBe(false);
    expect(existsSync(join(box.paths.dir, "node_modules", "itfin-mcp", "package.json"))).toBe(true);
    expect(readdirSync(box.home).filter((name) => name.startsWith(".itfin-mcp"))).toEqual([".itfin-mcp"]);
  });
});
