# pindrop-mcp

One-command installer for the [PinDrop](https://www.pindrop.page) remote MCP
server. Detects which AI client you have installed and registers PinDrop with
each — no hand-editing JSON, no copy-pasting bearer tokens into config files.

```bash
npx pindrop-mcp            # detect clients, register PinDrop everywhere
```

## What it does

PinDrop's MCP is a hosted HTTP server (`https://mcp.pindrop.page`) authenticated
with a `pdp_…` API key. This CLI automates the manual steps shown at
[pindrop.page/mcp](https://www.pindrop.page/mcp):

1. **Detects clients** — probes for Claude Code, Codex, Cursor, and Claude
   Desktop the same way `@posthog/wizard mcp add` does.
2. **Collects a key** — from `--api-key`, `$PINDROP_API_KEY`, or an interactive
   prompt.
3. **Registers the server** — shells out to `claude mcp add` / `codex mcp add`
   for the CLIs, and merges an `mcpServers` entry into Cursor / Claude Desktop
   config (backing up the existing file to `.bak` first).

## Usage

```bash
npx pindrop-mcp install                  # all detected clients
npx pindrop-mcp install -c claude-code   # one client
npx pindrop-mcp install -k pdp_xxx -y    # non-interactive (CI / scripts)
npx pindrop-mcp install --scope project  # Claude Code project scope
npx pindrop-mcp uninstall                # remove from detected clients
npx pindrop-mcp print                    # print snippets, write nothing
```

| Option | Description |
| --- | --- |
| `-c, --client <id[,id]>` | Target specific clients: `claude-code`, `codex`, `cursor`, `claude-desktop` |
| `-k, --api-key <pdp_…>` | API key (or set `PINDROP_API_KEY`) |
| `--url <url>` | Override the MCP URL (or set `PINDROP_MCP_URL`) |
| `--scope <user\|project>` | Claude Code scope (default `user`) |
| `-y, --yes` | Skip the confirmation prompt |

Get an API key at **[pindrop.page/mcp](https://www.pindrop.page/mcp)** (shown
once on creation).

## Clients & config shapes

| Client | How it's registered | Transport |
| --- | --- | --- |
| Claude Code | `claude mcp add --transport http …` | native HTTP |
| Codex CLI | `codex mcp add … --bearer-token-env-var PINDROP_API_KEY` | native HTTP |
| Cursor | `~/.cursor/mcp.json` → `mcpServers.pindrop` | native HTTP |
| Claude Desktop | `claude_desktop_config.json` → `mcp-remote` bridge | stdio → HTTP |

> Codex reads the token from `$PINDROP_API_KEY` at runtime — add
> `export PINDROP_API_KEY=pdp_…` to your shell profile so it persists.

## Browser login

The primary customer installation uses the hosted MCP endpoint:

```sh
npx add-mcp https://mcp.pindrop.page -g
```

Open your agent, connect PinDrop, then sign in and approve access in your browser.
No API key or separate plugin repository is required. This npm package remains
available for older clients that need manual API-key configuration.
