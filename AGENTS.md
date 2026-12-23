## Installer

- Test `scripts/install.sh` only through `test/installHarness.ts` (fake programs, temporary `HOME`). A run by hand against a real `HOME` changes that user's apps.
- MCP registrations in `~/.claude.json` and Codex's `config.toml` are added and removed by `claude mcp` and `codex mcp`. The only direct edit is the extra keys under `[mcp_servers.itfin]` in `config.toml`.

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues for steven-tailor/itfin-mcp (via `gh`). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
