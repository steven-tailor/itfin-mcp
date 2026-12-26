# itfin-mcp

Report time and request leave in ITFin by chatting with Claude Code, Codex or Claude Desktop.

An unofficial tool. It is not made, endorsed or supported by ITFin.

## Install (about 2 minutes)

You need macOS or Linux, Node.js 22+ and Chrome, Edge, Brave or Chromium (Arc on macOS only).

On Linux you also need `secret-tool` (Debian/Ubuntu: `sudo apt install libsecret-tools`) with a keyring such as GNOME Keyring. Reminders use `systemd-run` and `notify-send`. Claude Desktop has no Linux build, so use Claude Code or Codex.

1. Run:
   ```bash
   npx itfin-mcp@latest install
   ```
2. Pick the apps and, for Claude Code and Codex, the [mode](#mcp-or-cli-mode). Space ticks or unticks one, Enter confirms.
3. Type your company name: `acme` for `https://acme.itfin.io`.
4. Claude Desktop only: restart it (Cmd+Q, then open it).
5. Start a new session and say **"log in to ITFin"**.

## Update

Run the same command again. It installs the latest version from npm, keeps your apps, modes and settings and asks nothing.

`--clients` is the complete list of apps, together with those named in `--mode`. Any other app loses what the installer added: the MCP registration, the skill and the permission rules. The installer prints each app it removed, and says if something is left. `--mode` without `--clients` keeps the other apps.

Installs from before the npm package (a git clone in `~/.itfin-mcp`) are replaced on the first update.

If the update changed anything, it stops the ITFin servers that are still running the old version. Then start a new session (in Claude Code, `/mcp` → reconnect itfin also works) and restart Claude Desktop (Cmd+Q, then open it).

## MCP or CLI mode

Each app uses ITFin in one of two modes:

- **MCP** (default): the app runs ITFin as an MCP server and the agent calls its tools.
- **CLI**: the agent runs the `itfin` command in its shell, guided by an `itfin` skill. It can pipe the JSON output into `jq`, loop over days or combine it with `git` in one command.

Claude Desktop has no shell, so it is always MCP. To switch an app, run the install with `--mode`, e.g. `npx itfin-mcp@latest install --mode claude=cli`. Switching removes what the old mode installed.

CLI mode installs:

- `~/.local/bin/itfin`, the command (`itfin --help` lists the commands, `itfin <command> --help` their flags);
- the `itfin` skill in `~/.claude/skills` (Claude Code) or `~/.agents/skills` (Codex);
- permission to run read-only commands without asking: allow rules in `~/.claude/settings.json`, or `~/.codex/rules/itfin.rules` for Codex, which also lets them reach ITFin from the Codex sandbox. Writes, leave and reopen requests and `itfin login` still ask. `--no-permissions` skips this, and updates remember it until you pass `--permissions`.

## Log in (once a week)

1. Say **"log in to ITFin"**.
2. Pick your Google or Microsoft account in the window that opens.

ITFin tokens last 7 days and can't be extended. A desktop notification reminds you at the start of your working day before yours expires.

## Settings

Settings live in `~/.itfin-mcp/config.json`. Add flags to the install command to change a setting:

```bash
npx itfin-mcp@latest install --browser brave --work-start 09:00
```

| Flag | Default | Sets |
|---|---|---|
| `--clients claude,codex,desktop` | asked | The complete list of apps; others are [removed](#update) |
| `--mode claude=cli,codex=mcp` | `mcp` | Mode per app: `mcp` or `cli` |
| `--no-permissions` / `--permissions` | `--permissions` | Whether CLI mode allows read-only `itfin` commands without asking |
| `--company acme` | asked | Workspace `https://acme.itfin.io` |
| `--url <address>` | | Workspace not on `itfin.io` |
| `--browser` | `chrome` | `chrome`, `edge`, `brave`, `arc`, `chromium` or a path to the browser |
| `--work-start` | `10:00` | When relogin reminders fire |
| `--timezone` | system | IANA timezone, e.g. `Europe/Kyiv` |
| `--dir` | `~/.itfin-mcp` | Install folder; a backslash in the path is refused |

## Unattended login

By default you sign in yourself in the login window.

### Google

On a container or an always-on machine, set these in the environment of the process that runs `itfin-mcp`, and the window signs in by itself:

| Variable | Does |
|---|---|
| `ITFIN_GOOGLE_EMAIL` | Turns it on. Picks this account in Google's chooser, or types it if Google asks |
| `ITFIN_GOOGLE_PASSWORD` | Typed only if Google asks for a password. Optional if the browser profile is already signed in to Google |

The password is read from the environment only and is never saved. A Google password grants more than ITFin access, so prefer a signed-in profile with only the email set. With 2-step verification, a person finishes the sign-in. See [ADR 0006](docs/adr/0006-optional-automatic-google-sign-in.md).

### Microsoft

Add your account to `~/.itfin-mcp/config.json` (updates keep it), or set `ITFIN_MICROSOFT_EMAIL`:

```json
"microsoftEmail": "me@acme.com"
```

The window then clicks "Continue with Microsoft", picks this account or types it, and answers "Yes" to "Stay signed in?". While the login window's own browser profile is still signed in to Microsoft, you do nothing. If Microsoft asks for a password, a passkey or 2-step verification, a person finishes the sign-in.

## Tools

In CLI mode each tool is a command without the `itfin_` prefix: `itfin_get_entries` is `itfin get-entries`.

| Tool | Does |
|---|---|
| `itfin_login` / `itfin_auth_status` | Log in; check when the token expires |
| `itfin_list_projects` | Projects and tasks you can report to |
| `itfin_get_entries` | Your time entries, and which days are open, closed or in the future |
| `itfin_create_entry` / `itfin_update_entry` / `itfin_delete_entry` | Change time entries |
| `itfin_get_workspace_settings` | Minimum comment length; whether reopen requests are on |
| `itfin_request_reopen` / `itfin_list_reopen_requests` / `itfin_cancel_reopen_request` | Ask a manager to reopen closed days; see or cancel your requests |
| `itfin_list_leave_types` | Leave types and reasons you can use |
| `itfin_request_leave` | Request full days, or some hours of one day |
| `itfin_list_leave_requests` / `itfin_cancel_leave_request` | See or cancel your leave requests |

Reopen and leave requests are sent as soon as you ask for them. Your manager still approves them.

## Development

```bash
npm test
npm run typecheck
```

## License

The code is [MIT](LICENSE), copyright Steven Tailor.

The license covers this project's code only. ITFin, its name, service, API and data belong to their owners and are not licensed here. The tool talks to ITFin only through the API your own account can already use, after you log in yourself. Use it within your company's ITFin terms.
