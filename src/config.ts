import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GoogleCredentials } from "./googleSignIn.js";

export interface Config {
  /** Workspace address, e.g. https://acme.itfin.io */
  workspaceUrl: string;
  /** Chromium-based browser used for login: chrome | edge | brave | arc | chromium, or an absolute path. */
  browser: string;
  /** Start of working time, HH:mm; relogin reminders fire at this time. */
  workStart: string;
  /** IANA timezone for working time. */
  timezone: string;
  /** Opt-in automatic Google sign-in. Only from env vars: the password is never written to the config file. */
  google?: GoogleCredentials;
  /** Opt-in automatic Microsoft sign-in with this account. */
  microsoftEmail?: string;
}

/** Where the installer keeps the settings, unless ITFIN_CONFIG points elsewhere. */
export const DEFAULT_CONFIG_FILE = join(homedir(), ".itfin-mcp", "config.json");

/** The settings part of the installer's config file. It also holds app modes, which only the installer reads. */
interface ConfigFile {
  url?: string;
  browser?: string;
  workStart?: string;
  timezone?: string;
  microsoftEmail?: string;
}

/** `problem` says why the file gave no settings. It matters only if the workspace address has to come from the file. */
function readConfigFile(file: string): { saved: ConfigFile; problem?: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    return { saved: {}, problem: code === "ENOENT" ? undefined : `Cannot read ${file}: ${message}` };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Fix or delete the file, then run npx itfin-mcp@latest install.`);
  }
  if (typeof data !== "object" || data === null) return { saved: {}, problem: `${file} holds no settings. Fix or delete the file, then run npx itfin-mcp@latest install.` };
  return { saved: data as ConfigFile };
}

/** Settings come from the config file; ITFIN_* env vars override single values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, file = env.ITFIN_CONFIG?.trim() || DEFAULT_CONFIG_FILE): Config {
  const { saved, problem } = readConfigFile(file);
  const value = (name: string, key: keyof ConfigFile) => {
    const fromEnv = env[name]?.trim();
    if (fromEnv) return fromEnv;
    const fromFile: unknown = saved[key];
    if (fromFile != null && typeof fromFile !== "string") throw new Error(`"${key}" in ${file} must be a string. Fix or delete the file, then run npx itfin-mcp@latest install.`);
    return fromFile?.trim() || undefined;
  };
  const workspaceUrl = value("ITFIN_URL", "url")?.replace(/\/+$/, "");
  if (!workspaceUrl) throw new Error(problem ?? "No ITFin workspace configured. Run npx itfin-mcp@latest install, or set ITFIN_URL, e.g. https://acme.itfin.io");
  const workStart = value("ITFIN_WORK_START", "workStart") ?? "10:00";
  if (!/^\d{1,2}:\d{2}$/.test(workStart)) throw new Error("ITFIN_WORK_START must be HH:mm, e.g. 10:00");
  const googleEmail = env.ITFIN_GOOGLE_EMAIL?.trim();
  const googlePassword = env.ITFIN_GOOGLE_PASSWORD || undefined;
  if (googlePassword && !googleEmail) throw new Error("ITFIN_GOOGLE_PASSWORD needs ITFIN_GOOGLE_EMAIL too.");
  const microsoftEmail = value("ITFIN_MICROSOFT_EMAIL", "microsoftEmail");
  if (googleEmail && microsoftEmail) throw new Error("Set up automatic sign-in for Google or Microsoft, not both.");
  return {
    workspaceUrl,
    browser: value("ITFIN_BROWSER", "browser") ?? "chrome",
    workStart,
    timezone: value("ITFIN_TIMEZONE", "timezone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    google: googleEmail ? { email: googleEmail, password: googlePassword } : undefined,
    microsoftEmail,
  };
}
