// Runs scripts/install.sh against a throwaway HOME and fake programs.
//
// Nothing of the real user may be reached: the environment is built from nothing, and every process
// goes through assertSandboxed, which throws before the process starts.
import { spawn as nodeSpawn } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLER = join(REPO, "scripts", "install.sh");
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export type App = "claude" | "codex" | "desktop";
/** What `mcp remove` does: "fail" exits 1 and keeps the entry, "keep" exits 0 and keeps it. */
export type Removal = "normal" | "fail" | "keep";
export interface Behaviour {
  claude?: { remove?: Removal; add?: "normal" | "fail" };
  codex?: { remove?: Removal; add?: "normal" | "fail" };
  /** How many of the next `npm` runs fail. */
  npmFailures?: number;
  /** How many of the next `cli __skill` runs of the installed package fail. */
  skillFailures?: number;
}
export interface Call {
  program: string;
  args: string[];
}
export interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
  /** stdout and stderr together. */
  output: string;
}
export interface RunOptions {
  env?: Record<string, string>;
  /** Defaults to HOME. */
  cwd?: string;
}
export interface SandboxOptions {
  /** Apps that start with an `itfin` MCP registration, as an install from before config.json left it. */
  registered?: Partial<Record<App, boolean>>;
  /** Name of the HOME folder, to put special characters in it. */
  homeName?: string;
  /** Name of the folder of the fake programs, which `node` is run from. */
  binName?: string;
  /** Replaces child_process.spawn, so the guard can be tested without any risk. */
  spawn?: typeof nodeSpawn;
}

const inside = (path: string, parent: string) => {
  const rel = relative(parent, path);
  return rel !== "" && rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};
const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));

/** Throws unless a process with this environment can only touch the temporary folders. */
export function assertSandboxed(env: Record<string, string>, bin: string, cwd: string, args: string[] = []): void {
  const home = env.HOME;
  if (!home || !isAbsolute(home)) throw new Error("Unsafe test run: HOME is not set to an absolute path.");
  if (real(home) === real(userInfo().homedir)) throw new Error("Unsafe test run: HOME is the real home folder.");
  if (!inside(real(home), real(tmpdir()))) throw new Error(`Unsafe test run: HOME is not inside the temporary folder: ${home}`);
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "ITFIN_MCP_DIR", "ITFIN_CONFIG"]) {
    const value = env[key];
    if (value !== undefined && !inside(resolve(cwd, value), home)) throw new Error(`Unsafe test run: ${key} is outside HOME.`);
  }
  if (env.PATH !== [bin, ...SYSTEM_PATH].join(":") || !inside(real(bin), real(tmpdir()))) {
    throw new Error("Unsafe test run: PATH does not start with the fake programs.");
  }
  if (!inside(real(cwd), real(tmpdir()))) throw new Error("Unsafe test run: the working folder is not temporary.");
  args.forEach((arg, i) => {
    if (arg === "--dir" && !inside(resolve(cwd, args[i + 1] ?? ""), real(tmpdir()))) {
      throw new Error("Unsafe test run: --dir is outside the temporary folder.");
    }
  });
}

// One script plays every fake program. It reads its behaviour from state.json and logs each call.
const FAKES = String.raw`
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const [program, ...args] = process.argv.slice(2);
const root = dirname(process.argv[1]);
appendFileSync(join(root, "calls.log"), JSON.stringify({ program, args }) + "\n");
const stateFile = join(root, "state.json");
const state = JSON.parse(readFileSync(stateFile, "utf8"));
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const save = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const die = (message, code = 1) => { process.stderr.write(message + "\n"); process.exit(code); };
const home = process.env.HOME;
// The command line of the server comes after "--", its variables after -e or --env.
const server = () => {
  const dash = args.indexOf("--");
  const env = {};
  args.slice(0, dash).forEach((a, i) => {
    if (a === "-e" || a === "--env") env[args[i + 1].split("=")[0]] = args[i + 1].slice(args[i + 1].indexOf("=") + 1);
  });
  return { command: args[dash + 1], args: args.slice(dash + 2), env };
};

if (program === "npm") {
  if (state.npmFailures > 0) {
    state.npmFailures--;
    writeFileSync(stateFile, JSON.stringify(state));
    die("fake npm: the registry is not reachable");
  }
  const prefix = resolve(args[args.indexOf("--prefix") + 1]);
  cpSync(join(root, "package"), join(prefix, "node_modules", "itfin-mcp"), { recursive: true });
} else if (program === "claude" && args[0] === "mcp") {
  const file = join(process.env.CLAUDE_CONFIG_DIR || home, ".claude.json");
  let json;
  try { json = JSON.parse(read(file) || "{}"); } catch { die("fake claude: cannot read " + file); }
  const entry = json.mcpServers?.itfin;
  const write = () => save(file, JSON.stringify(json, null, 2) + "\n");
  if (args[1] === "get") {
    if (!entry) die("No MCP server found with name: itfin");
    console.log("itfin:\n  Environment:");
    for (const [k, v] of Object.entries(entry.env ?? {})) console.log("    " + k + "=" + v);
  } else if (args[1] === "remove") {
    if (state.claude.remove === "fail") die("fake claude: could not remove the server");
    if (state.claude.remove === "keep") process.exit(0);
    if (!entry) die("No user-scoped MCP server found with name: itfin");
    delete json.mcpServers.itfin;
    write();
  } else if (args[1] === "add") {
    if (state.claude.add === "fail") die("fake claude: could not add the server");
    if (entry) die("MCP server itfin already exists in user config");
    json.mcpServers = { ...json.mcpServers, itfin: { type: "stdio", ...server() } };
    write();
  }
} else if (program === "codex" && args[0] === "mcp") {
  const file = join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml");
  const text = read(file);
  const ours = /^\[mcp_servers\.itfin(\.[^\]]*)?\]$/;
  if (args[1] === "get") {
    if (!text.split("\n").includes("[mcp_servers.itfin]")) die("Error: No MCP server named 'itfin' found.");
  } else if (args[1] === "remove") {
    if (state.codex.remove === "fail") die("fake codex: could not remove the server");
    if (state.codex.remove === "keep") process.exit(0);
    let skip = false;
    const kept = text.split("\n").filter((line) => {
      if (line.startsWith("[")) skip = ours.test(line);
      return !skip;
    });
    // Nothing to remove is a success, as with the real codex.
    if (kept.join("\n") !== text) save(file, kept.join("\n"));
  } else if (args[1] === "add") {
    if (state.codex.add === "fail") die("fake codex: could not add the server");
    const { command, args: rest, env } = server();
    const lines = ["[mcp_servers.itfin]", "command = " + JSON.stringify(command), "args = " + JSON.stringify(rest), "", "[mcp_servers.itfin.env]"];
    for (const [k, v] of Object.entries(env)) lines.push(k + " = " + JSON.stringify(v));
    save(file, (text && !text.endsWith("\n") ? text + "\n" : text) + lines.join("\n") + "\n");
  }
}
`;

/** What the stub package prints for a normal command, such as one run through `itfin`. */
export interface EntryReport {
  entry: string;
  args: string[];
  config: string | null;
}

const STUB_ENTRY = String.raw`
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "cli" && args[1] === "__skill") {
  const stateFile = join(process.env.FAKE_STATE, "state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  if (state.skillFailures > 0) {
    state.skillFailures--;
    writeFileSync(stateFile, JSON.stringify(state));
    process.stderr.write("stub: could not generate the skill\n");
    process.exit(1);
  }
  process.stdout.write("---\nname: itfin\n---\n<!-- Generated by itfin-mcp install -->\nStub skill.\n");
} else if (args[0] === "cli" && args[1] === "__read-only") {
  process.stdout.write("projects\nentries\nauth-status\n");
} else {
  console.log(JSON.stringify({ entry: process.argv[1], args, config: process.env.ITFIN_CONFIG ?? null }));
}
`;

const shQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

function write(file: string, content: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function program(file: string, body: string): void {
  write(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

export type Sandbox = ReturnType<typeof createSandbox>;

export function createSandbox(options: SandboxOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "itfin-install-")));
  const home = join(root, options.homeName ?? "home");
  const bin = join(root, options.binName ?? "bin");
  const tmp = join(root, "tmp");
  for (const dir of [home, bin, tmp]) mkdirSync(dir, { recursive: true });

  // The package that the fake npm installs: a stub entry file and the real installer helpers.
  const stub = join(root, "package");
  write(join(stub, "package.json"), JSON.stringify({ name: "itfin-mcp", version: "9.9.9", type: "module" }));
  write(join(stub, "dist", "index.js"), STUB_ENTRY);
  cpSync(join(REPO, "scripts"), join(stub, "scripts"), { recursive: true });

  write(join(root, "fakes.mjs"), FAKES);
  symlinkSync(process.execPath, join(bin, "node"));
  // All but npm, claude and codex only log the call. pgrep prints nothing, so no server is ever stopped.
  for (const name of ["npm", "claude", "codex", "pgrep", "security", "launchctl", "osascript", "secret-tool", "systemd-run"]) {
    program(join(bin, name), `exec ${shQuote(process.execPath)} ${shQuote(join(root, "fakes.mjs"))} ${name} "$@"`);
  }

  let state = { claude: { remove: "normal", add: "normal" }, codex: { remove: "normal", add: "normal" }, npmFailures: 0, skillFailures: 0 };
  const saveState = () => writeFileSync(join(root, "state.json"), JSON.stringify(state));
  saveState();

  const dir = join(home, ".itfin-mcp");
  const paths = {
    dir,
    config: join(dir, "config.json"),
    command: join(home, ".local", "bin", "itfin"),
    claudeJson: join(home, ".claude.json"),
    claudeSettings: join(home, ".claude", "settings.json"),
    claudeSkill: join(home, ".claude", "skills", "itfin", "SKILL.md"),
    codexConfig: join(home, ".codex", "config.toml"),
    codexRules: join(home, ".codex", "rules", "itfin.rules"),
    codexSkill: join(home, ".agents", "skills", "itfin", "SKILL.md"),
    // Only macOS has Claude Desktop.
    desktopConfig: join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"),
  };

  const old = { command: "node", args: ["/old/itfin-mcp/dist/index.js"] };
  if (options.registered?.claude) {
    write(paths.claudeJson, JSON.stringify({ numStartups: 3, mcpServers: { other: { command: "other" }, itfin: old } }, null, 2) + "\n");
  }
  if (options.registered?.codex) {
    write(paths.codexConfig, `model = "test"\n\n[mcp_servers.itfin]\ncommand = "node"\nargs = ["${old.args[0]}"]\n`);
  }
  if (options.registered?.desktop) {
    write(paths.desktopConfig, JSON.stringify({ mcpServers: { other: { command: "other" }, itfin: old } }, null, 2) + "\n");
  }

  function environment(extra: Record<string, string> = {}): Record<string, string> {
    return { HOME: home, PATH: [bin, ...SYSTEM_PATH].join(":"), TMPDIR: tmp, FAKE_STATE: root, ...extra };
  }

  function run(file: string, args: string[], { env: extra, cwd = home }: RunOptions): Promise<Result> {
    const env = environment(extra);
    assertSandboxed(env, bin, cwd, args);
    // detached: a new session has no controlling terminal, so /dev/tty cannot be opened.
    const child = (options.spawn ?? nodeSpawn)(file, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let output = "";
    child.stdout!.on("data", (chunk) => ((stdout += chunk), (output += chunk)));
    child.stderr!.on("data", (chunk) => ((stderr += chunk), (output += chunk)));
    const timer = setTimeout(() => process.kill(-child.pid!, "SIGKILL"), 30_000);
    return new Promise((done, failed) => {
      child.on("error", failed);
      child.on("close", (code) => {
        clearTimeout(timer);
        done({ code, stdout, stderr, output });
      });
    });
  }

  return {
    root,
    home,
    paths,
    /** Runs scripts/install.sh with these flags. A first install needs --company and --clients. */
    install: (args: string[], opts: RunOptions = {}) => run("/bin/bash", [INSTALLER, ...args], opts),
    /** Runs the installed `itfin` command with a POSIX shell. */
    itfin: (args: string[], { shell = "/bin/sh", ...opts }: RunOptions & { shell?: string } = {}) =>
      run(shell, [paths.command, ...args], opts),
    /** Changes how the fakes behave from the next run on. */
    set(behaviour: Behaviour): void {
      state = {
        ...state,
        ...behaviour,
        claude: { ...state.claude, ...behaviour.claude },
        codex: { ...state.codex, ...behaviour.codex },
      };
      saveState();
    },
    /** Uninstalls an app's program: `command -v` finds nothing afterwards. */
    gone(name: "claude" | "codex"): void {
      const other = SYSTEM_PATH.find((folder) => existsSync(join(folder, name)));
      if (other) throw new Error(`Cannot test a missing ${name}: ${other} has one.`);
      rmSync(join(bin, name), { force: true });
    },
    /** Calls of the fake programs, oldest first. */
    calls(name?: string): Call[] {
      const log = join(root, "calls.log");
      if (!existsSync(log)) return [];
      const all = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call);
      return name ? all.filter((call) => call.program === name) : all;
    },
    /** Content of every file under HOME, except the installed package. Keys are relative to HOME. */
    snapshot(): Record<string, string> {
      const files: Record<string, string> = {};
      const walk = (folder: string) => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          const path = join(folder, entry.name);
          if (entry.name === "node_modules") continue;
          if (entry.isDirectory()) walk(path);
          else files[relative(home, path)] = readFileSync(path, "utf8");
        }
      };
      walk(home);
      return files;
    },
    write,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
