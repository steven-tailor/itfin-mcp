import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildPackage, type BuiltPackage } from "./buildPackage.js";

// Runs the built entry file with a broken config. Never run a data command with a valid config here:
// it would reach the real keychain.

let pkg: BuiltPackage;
beforeAll(() => {
  pkg = buildPackage();
}, 60_000);
afterAll(() => pkg?.cleanup());

/** Preloaded into the CLI process: records and blocks every program it tries to start. */
const NO_PROGRAMS = `
const cp = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const block = (file) => {
  appendFileSync(process.env.SPAWN_LOG, file + "\\n");
  return new Error("Blocked in tests: " + file);
};
for (const name of ["spawn", "spawnSync", "execSync", "execFileSync", "fork"]) cp[name] = (file) => { throw block(file); };
for (const name of ["exec", "execFile"]) cp[name] = (file, ...rest) => { process.nextTick(rest.at(-1), block(file)); };
syncBuiltinESMExports();
`;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "itfin-home-"));
  if (home === userInfo().homedir || !home.startsWith(tmpdir())) throw new Error(`Unsafe test HOME: ${home}`);
  mkdirSync(join(home, "bin"));
  writeFileSync(join(home, "no-programs.cjs"), NO_PROGRAMS);
  // Second safety net: no real keychain or notification program, even without the preload.
  for (const name of ["security", "secret-tool", "osascript", "launchctl"]) {
    writeFileSync(join(home, "bin", name), "#!/bin/sh\nexit 1\n");
    chmodSync(join(home, "bin", name), 0o755);
  }
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const configFile = () => join(home, "config.json");

const BROKEN = {
  missing: { write: () => {}, cause: /No ITFin workspace/ },
  unreadable: { write: () => mkdirSync(configFile()), cause: /EISDIR|directory/i },
  "not JSON": { write: () => writeFileSync(configFile(), "{ nope"), cause: /not valid JSON/ },
  null: { write: () => writeFileSync(configFile(), "null"), cause: /config\.json/ },
  "a number as url": { write: () => writeFileSync(configFile(), '{"url":5}'), cause: /config\.json/ },
};
const CASES = Object.keys(BROKEN) as (keyof typeof BROKEN)[];

function start(...argv: string[]) {
  const spawnLog = join(home, "spawned.log");
  const res = spawnSync(process.execPath, ["--require", join(home, "no-programs.cjs"), join(pkg.dir, "dist", "index.js"), ...argv], {
    env: { HOME: home, PATH: `${join(home, "bin")}:/usr/bin:/bin`, ITFIN_CONFIG: configFile(), SPAWN_LOG: spawnLog },
    input: "",
    encoding: "utf8",
    timeout: 20_000,
  });
  return { code: res.status, out: res.stdout, err: res.stderr, spawned: existsSync(spawnLog) ? readFileSync(spawnLog, "utf8") : "" };
}

/** The CLI's promised error: one JSON object on stderr, nothing else, exit code 1. */
function expectConfigError(res: ReturnType<typeof start>, cause: RegExp) {
  expect(res.out).toBe("");
  expect(res.err).toMatch(/^\{"error":.*\}\n$/);
  expect(JSON.parse(res.err)).toEqual({ error: { code: "CONFIG", message: expect.stringMatching(cause) } });
  expect(res.code).toBe(1);
}

describe("CLI mode with a broken config", () => {
  it.each(CASES)("prints a CONFIG error when the config is %s", (name) => {
    BROKEN[name].write();
    expectConfigError(start("cli", "auth-status"), BROKEN[name].cause);
  });

  it.each([
    { command: "--help", shows: "get-entries" },
    { command: "get-entries --help", shows: "--from" },
  ])("still prints help for itfin $command", ({ command, shows }) => {
    BROKEN["not JSON"].write();
    const res = start("cli", ...command.split(" "));
    expect(res).toMatchObject({ code: 0, err: "" });
    expect(res.out).toContain(shows);
  });

  it.each(["login", "__login-wait"])("starts nothing for %s", (command) => {
    BROKEN.missing.write();
    const res = start("cli", command);
    expect(res.spawned).toBe("");
    expectConfigError(res, BROKEN.missing.cause);
    expect(existsSync(join(home, "login.pid"))).toBe(false);
  });

  it("still reports an unknown command as USAGE", () => {
    BROKEN.missing.write();
    const res = start("cli", "get-entires");
    expect(res.code).toBe(1);
    expect(JSON.parse(res.err).error.code).toBe("USAGE");
  });
});

describe("MCP server mode with a broken config", () => {
  it.each(CASES)("fails and names the cause when the config is %s", (name) => {
    BROKEN[name].write();
    const res = start();
    expect(res.code).toBeGreaterThan(0);
    expect(res.out).toBe("");
    // The message itself, not the source line Node prints above an uncaught error.
    const message = res.err.split("\n").find((line) => /^\w*Error: /.test(line));
    expect(message).toMatch(BROKEN[name].cause);
  });
});
