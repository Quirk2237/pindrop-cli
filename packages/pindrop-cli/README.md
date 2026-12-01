# pindrop

Zero-dependency CLI for [PinDrop](https://www.pindrop.page) visual client feedback pins.

Works in any coding agent (Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, OpenCode, CI) **without restarting your session** and without modifying your agent's MCP config.

## Quick start

```sh
npx -y pindrop@latest init
```

Or install globally:

```sh
npm install -g pindrop
pindrop init https://your-site.com
```

On first run, `pindrop` opens PinDrop in your browser (PKCE OAuth), saves credentials to `~/.pindrop/auth.json` (`0600`), installs the PinDrop agent skill, and hands back a live client review link.

## Common commands

```sh
pindrop create [url]                        # create (or reuse) a project review link
pindrop link [projectId]                    # save .pindrop.json in this repo for your team
pindrop projects                            # list active projects
pindrop pins                                # list open pins for this repo
pindrop pin 4 --screenshot                  # full context + save screenshot locally
pindrop mark 4 in_progress                  # mark fixed locally, awaiting prod deploy
pindrop resolve 4 --comment "Fixed CTA."    # close pin after production deploy
pindrop comment 4 --body "On it."           # reply in the pin thread
pindrop sandbox claim <id> <code>           # claim a pindrop.page/try demo sandbox
pindrop skill install                       # install SKILL.md for Claude Code / Codex / agents
```

Add `--json` to any command for raw structured JSON output.

## Authentication

1. **Browser OAuth (default)**: `pindrop login` uses OAuth 2.1 with PKCE and refreshes tokens automatically.
2. **API key (CI / scripts)**: set `PINDROP_API_KEY=pdp_...` or run `pindrop login --api-key pdp_...`. Keys are minted at [pindrop.page/mcp](https://www.pindrop.page/mcp).

## Exit codes

- `0` — ok
- `1` — API, validation, or network error
- `2` — authentication required or expired
- `3` — pin or project not found / ambiguous project hint
