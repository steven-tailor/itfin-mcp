// JSON edits for install.sh. Usage: node install-helpers.mjs <command> ...
//   read-config <config>                     prints url, browser, workStart, timezone, permissions and apps as KEY=value
//   write-config <config> <url> <browser> <workStart> <timezone> <permissions yes|no> <id=mode>...
//                                            saves settings, app modes and the permissions choice; keeps what the installer added
//   claude-registration <.claude.json>       prints whether it has a user-scope itfin server: yes, no, or bad
//                                            if the file cannot be read as expected
//   claude-permissions <settings> <config> [command...]
//                                            replaces the Bash(itfin <command>:*) allow rules this installer
//                                            added before with rules for the given commands; prints the new ones.
//                                            The settings file is not written when no rule changes
//   desktop-register <desktop config> <node> <entry> [KEY=value...]
//                                            sets mcpServers.itfin and keeps the rest of the file (old one as .bak)
//   desktop-unregister <desktop config>      removes mcpServers.itfin in the same way and prints "removed";
//                                            a file without that entry is not written
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [command, ...args] = process.argv.slice(2);

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// Says why in one line and stops: the cause can quote the file, line breaks included.
function quit(message) {
  console.error(message.replace(/\s+/g, " "));
  process.exit(1);
}

// A missing or empty file is an empty object. Anything else must hold a JSON object.
function readJson(file) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") quit(`Cannot read ${file}: ${error.message}`);
  }
  let json;
  try {
    json = text.trim() ? JSON.parse(text) : {};
  } catch (error) {
    quit(`${file} is not valid JSON: ${error.message}`);
  }
  if (!isObject(json)) quit(`${file} does not hold a JSON object.`);
  return { text, json };
}

function writeJson(file, json) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
}

switch (command) {
  case "read-config": {
    const { json } = readJson(args[0]);
    for (const key of ["url", "browser", "workStart", "timezone"]) if (json[key]) console.log(`${key}=${json[key]}`);
    if (typeof json.allowReadOnlyCommands === "boolean") console.log(`permissions=${json.allowReadOnlyCommands ? "yes" : "no"}`);
    console.log(`apps=${Object.entries(json.apps ?? {}).map(([app, mode]) => `${app}=${mode}`).join(" ")}`);
    break;
  }
  case "write-config": {
    const [file, url, browser, workStart, timezone, permissions, ...apps] = args;
    const { json } = readJson(file);
    const settings = Object.fromEntries(Object.entries({ url, browser, workStart, timezone, microsoftEmail: json.microsoftEmail }).filter(([, v]) => v));
    writeJson(file, { ...settings, apps: Object.fromEntries(apps.map((a) => a.split("="))), allowReadOnlyCommands: permissions !== "no", added: json.added ?? {} });
    break;
  }
  case "claude-registration": {
    let state = "bad";
    try {
      const json = JSON.parse(readFileSync(args[0], "utf8"));
      if (isObject(json) && (json.mcpServers === undefined || isObject(json.mcpServers))) state = json.mcpServers?.itfin === undefined ? "no" : "yes";
    } catch (error) {
      if (error.code === "ENOENT") state = "no";
    }
    console.log(state);
    break;
  }
  case "claude-permissions": {
    const [settingsFile, configFile, ...commands] = args;
    const config = readJson(configFile).json;
    const previous = new Set(config.added?.claudePermissions ?? []);
    const wanted = commands.map((c) => `Bash(itfin ${c}:*)`);
    if (previous.size || wanted.length) {
      const { text, json: settings } = readJson(settingsFile);
      const current = settings.permissions?.allow ?? [];
      const allow = current.filter((rule) => !previous.has(rule));
      const added = wanted.filter((rule) => !allow.includes(rule));
      if (allow.length !== current.length || added.length) {
        if (text) writeFileSync(settingsFile + ".bak", text);
        settings.permissions = { ...settings.permissions, allow: [...allow, ...added] };
        writeJson(settingsFile, settings);
      }
      config.added = { ...config.added, claudePermissions: added };
      writeJson(configFile, config);
      for (const rule of added) console.log(rule);
    }
    break;
  }
  case "desktop-register": {
    const [file, node, entry, ...pairs] = args;
    const { text, json } = readJson(file);
    if (text) writeFileSync(file + ".bak", text);
    const env = Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
    json.mcpServers = { ...json.mcpServers, itfin: { command: node, args: [entry], env } };
    writeJson(file, json);
    break;
  }
  case "desktop-unregister": {
    const [file] = args;
    const { text, json } = readJson(file);
    if (json.mcpServers?.itfin === undefined) break;
    writeFileSync(file + ".bak", text);
    delete json.mcpServers.itfin;
    writeJson(file, json);
    console.log("removed");
    break;
  }
  default:
    console.error(`Unknown command: ${command}`);
    process.exit(1);
}
