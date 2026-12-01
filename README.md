# pindrop-cli

Zero-dependency CLI, agent skill (`SKILL.md`), and MCP installer for [PinDrop](https://www.pindrop.page) — close live-site client and beta feedback loops directly from Claude Code, Cursor, Codex, or any terminal agent.

- **In-half (reviewers):** Paste a deployed URL (or drop one script tag for logged-in apps), share a link, and let testers drop numbered pins on the live page — no account, no browser extension.
- **Out-half (your editor):** Each pin captures the route, viewport, pixel anchor, DOM selector, and cropped screenshot. Run `pindrop pins` or tell your agent `fix pin 4`, verify the fix, and resolve the pin with a plain-English reply.

Try the full loop in a throwaway sandbox (no signup required): **[pindrop.page/try](https://www.pindrop.page/try)**

## Quick start

```sh
npx -y pindrop@latest init
```

On first run, `pindrop` signs in via browser OAuth (PKCE), saves credentials to `~/.pindrop/auth.json` (`0600`), installs `SKILL.md` for detected agents (Claude Code, Codex, Cursor, Gemini CLI, shared `~/.agents/skills`), and creates a shareable review link.

Prefer hosted MCP instead of the CLI?

```sh
npx add-mcp https://mcp.pindrop.page -g
```

Or install API-key MCP config for older clients:

```sh
npx pindrop-mcp install
```

## Why a CLI alongside MCP

MCP tool schemas cost hundreds of context tokens on every turn. A compact, line-oriented CLI costs a handful of tokens, works without restarting an agent session, runs in CI or sandboxes without MCP support, and pairs cleanly with a single [`SKILL.md`](./packages/pindrop-cli/skill/SKILL.md) file.

## Packages in this repo

| Package | npm | Description |
|---|---|---|
| [`packages/pindrop-cli`](./packages/pindrop-cli) | [`pindrop`](https://www.npmjs.com/package/pindrop) | Zero-dependency Node ≥ 18 CLI + agent `SKILL.md` (`pindrop init`, `pins`, `pin <n> --screenshot`, `mark`, `resolve`, `sandbox claim`) |
| [`packages/pindrop-mcp`](./packages/pindrop-mcp) | [`pindrop-mcp`](https://www.npmjs.com/package/pindrop-mcp) | One-command MCP server config installer for Claude Code, Codex, Cursor, and Claude Desktop |

## Common commands

```sh
pindrop create [url]                        # create (or reuse) a project review link
pindrop link [projectId]                    # save .pindrop.json (no secrets) for your repo
pindrop pins                                # list open pins for this repo
pindrop pin 4 --screenshot                  # full context + save cropped screenshot locally
pindrop mark 4 in_progress                  # mark fixed locally, awaiting prod deploy
pindrop resolve 4 --comment "Fixed CTA."    # close pin after production deploy
pindrop comment 4 --body "On it."           # reply in the pin thread
pindrop sandbox claim <id> <code>           # claim a pindrop.page/try demo sandbox
pindrop skill install                       # install/update SKILL.md for your agents
```

## What this repo is (and isn't)

- **MIT open source:** the CLI (`pindrop`), the agent skill (`SKILL.md`), and the MCP installer (`pindrop-mcp`).
- **Hosted service:** the review proxy, pin storage, and live review canvas run at [pindrop.page](https://www.pindrop.page) (free tier includes 5 projects, never-expiring sessions, and full CLI/MCP access). There is no self-hosted server today.

## Feature requests & contributing

Have a workflow idea, agent harness request, or bug report? Drop it in **[GitHub Discussions](https://github.com/Quirk2237/pindrop-cli/discussions)** or open an issue/PR. Every release ships in small, focused versions based on what people ask for most.

See [CONTRIBUTING.md](./.github/CONTRIBUTING.md) for local setup.

## License

MIT
