# Contributing to pindrop-cli

Both packages are plain Node.js ESM (`>= 18`) with **zero runtime dependencies**.

## Local testing

```sh
node packages/pindrop-cli/cli.mjs --help
node packages/pindrop-mcp/cli.mjs --help
```

## Guidelines

- Keep runtime dependencies at zero (use Node built-ins and native `fetch`).
- Keep default CLI output compact and line-oriented for coding agents; emit raw payloads only under `--json`.
- For new features or agent-harness integrations, start a quick thread in [Discussions](https://github.com/Quirk2237/pindrop-cli/discussions) or open an issue so we can coordinate before you spend time coding.
