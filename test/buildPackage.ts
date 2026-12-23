import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

export interface BuiltPackage {
  /** Package folder with dist, package.json, scripts and a link to the repo's node_modules. */
  dir: string;
  cleanup(): void;
}

/** Compiles the package into a temporary folder, because CI does not build before `npm test`. */
export function buildPackage(): BuiltPackage {
  const dir = mkdtempSync(join(tmpdir(), "itfin-package-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync(process.execPath, [join(repo, "node_modules", "typescript", "bin", "tsc"), "-p", join(repo, "tsconfig.build.json"), "--outDir", join(dir, "dist")], { cwd: repo, stdio: "pipe" });
    cpSync(join(repo, "package.json"), join(dir, "package.json"));
    cpSync(join(repo, "scripts"), join(dir, "scripts"), { recursive: true });
    symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");
  } catch (err) {
    cleanup();
    throw err;
  }
  return { dir, cleanup };
}
