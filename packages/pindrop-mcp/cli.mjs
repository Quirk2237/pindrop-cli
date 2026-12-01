#!/usr/bin/env node
// pindrop-mcp — one-command installer for the PinDrop remote MCP server.
//
// Mirrors the manual steps documented at https://www.pindrop.page/mcp, but
// auto-detects which AI clients you have installed and registers PinDrop with
// each one. Modeled on the adapter pattern used by `@posthog/wizard mcp add`.
//
// Usage:
//   npx pindrop-mcp install                 # detect clients, register everywhere
//   npx pindrop-mcp install -c claude-code  # one client only
//   npx pindrop-mcp install -k pdp_xxx      # pass the API key non-interactively
//   npx pindrop-mcp uninstall               # remove pindrop from detected clients
//   npx pindrop-mcp print                   # print config snippets, write nothing
//
// Flags: --client/-c <id[,id]>  --api-key/-k <key>  --url <url>
//        --scope <user|project>  --yes/-y  --help/-h

import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";

const SERVER_NAME = "pindrop";
// "@latest" so users always get bug/compat fixes — same choice @posthog/wizard
// makes. Pin to a fixed version here if you want stricter supply-chain control.
const MCP_REMOTE_VERSION = "latest";
const DEFAULT_URL =
  process.env.PINDROP_MCP_URL?.trim() ||
  "https://mcp.pindrop.page/mcp";
const KEYS_PAGE = "https://www.pindrop.page/mcp";
const KEY_PREFIX = "pdp_";

// ---------------------------------------------------------------------------
// tiny ansi + logging
// ---------------------------------------------------------------------------
const tty = process.stdout.isTTY;
const c = (n) => (s) => (tty ? `[${n}m${s}[0m` : String(s));
const bold = c(1);
const dim = c(2);
const red = c(31);
const green = c(32);
const yellow = c(33);
const cyan = c(36);
const log = (...a) => console.log(...a);
const ok = (m) => log(`  ${green("✓")} ${m}`);
const warn = (m) => log(`  ${yellow("!")} ${m}`);
const fail = (m) => log(`  ${red("✗")} ${m}`);

// ---------------------------------------------------------------------------
// arg parsing
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = { _: [], scope: "user", yes: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case "-h":
      case "--help":
        out.help = true;
        break;
      case "-y":
      case "--yes":
        out.yes = true;
        break;
      case "-c":
      case "--client":
        out.client = next();
        break;
      case "-k":
      case "--api-key":
        out.apiKey = next();
        break;
      case "--url":
        out.url = next();
        break;
      case "--scope":
        out.scope = next();
        break;
      default:
        if (a.startsWith("-")) {
          fail(`Unknown option: ${a}`);
          process.exit(2);
        }
        out._.push(a);
    }
  }
  return out;
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

// ---------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------
function bearer(key) {
  return `Authorization: Bearer ${key}`;
}

function redactKey(key) {
  if (!key || key.length <= 10) return "pdp_…";
  return `${key.slice(0, 8)}…`;
}

function redactOutput(text, key) {
  if (!text || !key) return text;
  return text.split(key).join(redactKey(key));
}

function isExecutableFile(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform !== "win32") {
      accessSync(candidate, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findBinary(names, extraPaths = []) {
  for (const p of extraPaths) {
    if (isExecutableFile(p)) return p;
  }
  const pathDirs = (process.env.PATH || "")
    .split(delimiter)
    .map((dir) => dir.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .filter(Boolean)
      : [""];

  for (const name of names) {
    for (const dir of pathDirs) {
      for (const ext of extensions) {
        const hasExt =
          ext !== "" && name.toLowerCase().endsWith(ext.toLowerCase());
        const candidate = join(dir, hasExt ? name : `${name}${ext}`);
        if (isExecutableFile(candidate)) return candidate;
      }
    }
  }
  return null;
}

function run(bin, args, env) {
  const r = spawnSync(bin, args, {
    stdio: "pipe",
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  });
  return {
    code: r.status ?? 1,
    out: (r.stdout || "") + (r.stderr || "") + (r.error ? String(r.error.message || r.error) : ""),
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Read a JSON config without throwing; returns {} for a missing/empty file.
// Returns null when the file exists but is not a JSON object (we refuse to
// clobber a config we cannot understand).
function readJsonConfig(file) {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, "utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonConfig(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    const backup = `${file}.bak`;
    copyFileSync(file, backup);
    try {
      chmodSync(backup, 0o600);
    } catch {
      // Windows does not enforce POSIX mode bits.
    }
  }
  const tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpFile, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    });
    try {
      chmodSync(tmpFile, 0o600);
    } catch {
      // Ignore on filesystems that don't support chmod.
    }
    renameSync(tmpFile, file);
  } catch (err) {
    try {
      if (existsSync(tmpFile)) unlinkSync(tmpFile);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// client adapters
// ---------------------------------------------------------------------------
function httpEntry(url, key) {
  // Native HTTP MCP shape (Cursor, VS Code, Claude Code's own store).
  return { url, headers: { Authorization: `Bearer ${key}` } };
}

function remoteProxyEntry(url, key) {
  // stdio bridge for clients that can't speak HTTP natively (Claude Desktop).
  // The token goes in `env`, not the args list, so it stays out of process
  // listings (`ps aux`) and logs — mcp-remote expands ${PINDROP_AUTH_HEADER}
  // in the header at runtime. (Mirrors @posthog/wizard's config shape.)
  return {
    command: platform() === "win32" ? "npx.cmd" : "npx",
    args: [
      "-y",
      `mcp-remote@${MCP_REMOTE_VERSION}`,
      url,
      "--header",
      "Authorization:${PINDROP_AUTH_HEADER}",
    ],
    env: { PINDROP_AUTH_HEADER: `Bearer ${key}` },
  };
}

const claudeDesktopConfigPath = () => {
  const home = homedir();
  if (platform() === "darwin")
    return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (platform() === "win32")
    return join(process.env.APPDATA || join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return join(home, ".config", "Claude", "claude_desktop_config.json");
};

const adapters = [
  {
    id: "claude-code",
    label: "Claude Code",
    detect() {
      return findBinary(
        ["claude"],
        [
          join(homedir(), ".claude", "local", "claude"),
          "/usr/local/bin/claude",
          "/opt/homebrew/bin/claude",
        ],
      );
    },
    install({ url, key, scope }, bin) {
      if (!bin) {
        return {
          status: "error",
          detail: "claude CLI not found in PATH — install Claude Code first",
        };
      }
      if (scope && !["user", "project", "local"].includes(scope)) {
        return {
          status: "error",
          detail: `invalid --scope "${scope}" (use user, project, or local)`,
        };
      }
      const args = [
        "mcp",
        "add",
        "--transport",
        "http",
        ...(scope ? ["--scope", scope] : []),
        SERVER_NAME,
        url,
        "--header",
        bearer(key),
      ];
      const r = run(bin, args);
      if (r.code === 0) return { status: "installed", detail: `--scope ${scope}` };
      if (/already exists/i.test(r.out)) {
        // Verify the installed claude CLI supports `--transport` and `--header`
        // before removing the existing server entry, so an incompatible CLI
        // never leaves the user without their working configuration.
        const help = run(bin, ["mcp", "add", "--help"]);
        if (
          help.code !== 0 ||
          !/--transport/.test(help.out) ||
          !/--header/.test(help.out)
        ) {
          return {
            status: "error",
            detail:
              "existing pindrop entry kept; update Claude Code to replace it",
          };
        }
        const rm = run(bin, [
          "mcp",
          "remove",
          ...(scope ? ["--scope", scope] : []),
          SERVER_NAME,
        ]);
        if (rm.code !== 0) {
          return {
            status: "error",
            detail: redactOutput(rm.out, key).trim().split("\n").pop(),
          };
        }
        const retry = run(bin, args);
        if (retry.code === 0) return { status: "updated", detail: `--scope ${scope}` };
        return {
          status: "error",
          detail: redactOutput(retry.out, key).trim().split("\n").pop(),
        };
      }
      return {
        status: "error",
        detail: redactOutput(r.out, key).trim().split("\n").pop(),
      };
    },
    uninstall({ scope }, bin) {
      if (!bin) {
        return {
          status: "error",
          detail: "claude CLI not found in PATH",
        };
      }
      const r = run(bin, ["mcp", "remove", ...(scope ? ["--scope", scope] : []), SERVER_NAME]);
      return { status: r.code === 0 ? "removed" : "skipped", detail: r.out.trim().split("\n").pop() };
    },
    snippet({ url, key }) {
      return `claude mcp add --transport http ${SERVER_NAME} ${url} --header "${bearer(key)}"`;
    },
  },

  {
    id: "codex",
    label: "Codex CLI",
    detect() {
      return findBinary(["codex"]);
    },
    install({ url, key }, bin) {
      if (!bin) {
        return {
          status: "error",
          detail: "codex CLI not found in PATH — install Codex CLI first",
        };
      }
      // Codex reads the token from an env var at runtime; register it that way
      // and surface the export line the user must persist (matches pindrop.page).
      const r = run(
        bin,
        ["mcp", "add", SERVER_NAME, "--url", url, "--bearer-token-env-var", "PINDROP_API_KEY"],
        { PINDROP_API_KEY: key },
      );
      if (r.code === 0)
        return {
          status: "installed",
          detail: 'add export PINDROP_API_KEY=… to your shell profile',
        };
      if (/already/i.test(r.out)) return { status: "skipped", detail: "already registered" };
      return {
        status: "error",
        detail: redactOutput(r.out, key).trim().split("\n").pop(),
      };
    },
    uninstall(_ctx, bin) {
      if (!bin) {
        return { status: "error", detail: "codex CLI not found in PATH" };
      }
      const r = run(bin, ["mcp", "remove", SERVER_NAME]);
      return { status: r.code === 0 ? "removed" : "skipped" };
    },
    snippet({ url }) {
      return [
        'export PINDROP_API_KEY="pdp_…"',
        `codex mcp add ${SERVER_NAME} --url "${url}" --bearer-token-env-var PINDROP_API_KEY`,
      ].join("\n");
    },
  },

  {
    id: "cursor",
    label: "Cursor",
    file: () => join(homedir(), ".cursor", "mcp.json"),
    detect() {
      return existsSync(join(homedir(), ".cursor")) ? this.file() : null;
    },
    install({ url, key }) {
      return writeMerged(this.file(), "mcpServers", httpEntry(url, key));
    },
    uninstall() {
      return removeMerged(this.file(), "mcpServers");
    },
    snippet({ url, key }) {
      return JSON.stringify(
        { mcpServers: { [SERVER_NAME]: httpEntry(url, key) } },
        null,
        2,
      );
    },
  },

  {
    id: "claude-desktop",
    label: "Claude Desktop",
    file: claudeDesktopConfigPath,
    detect() {
      // The app dir exists once Claude Desktop has run at least once.
      return existsSync(dirname(this.file())) ? this.file() : null;
    },
    install({ url, key }) {
      return writeMerged(this.file(), "mcpServers", remoteProxyEntry(url, key));
    },
    uninstall() {
      return removeMerged(this.file(), "mcpServers");
    },
    snippet({ url, key }) {
      return JSON.stringify(
        { mcpServers: { [SERVER_NAME]: remoteProxyEntry(url, key) } },
        null,
        2,
      );
    },
  },
];

// Shared JSON-file install/uninstall used by the Cursor / Claude Desktop adapters.
function writeMerged(file, key, entry) {
  const cfg = readJsonConfig(file);
  if (cfg === null)
    return { status: "error", detail: `couldn't parse ${file} as a JSON object — left it untouched` };
  if (cfg[key] !== undefined && !isPlainObject(cfg[key])) {
    return { status: "error", detail: `"${key}" in ${file} is not an object — left it untouched` };
  }
  cfg[key] = cfg[key] || {};
  const existed = Boolean(cfg[key][SERVER_NAME]);
  cfg[key][SERVER_NAME] = entry;
  writeJsonConfig(file, cfg);
  return { status: existed ? "updated" : "installed", detail: file };
}

function removeMerged(file, key) {
  const cfg = readJsonConfig(file);
  if (!cfg || !isPlainObject(cfg[key]) || !cfg[key][SERVER_NAME])
    return { status: "skipped", detail: "not present" };
  delete cfg[key][SERVER_NAME];
  writeJsonConfig(file, cfg);
  return { status: "removed", detail: file };
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------
async function resolveKey(args, command) {
  if (command === "print") return args.apiKey || "pdp_YOUR_KEY";
  let key = args.apiKey || process.env.PINDROP_API_KEY;
  if (!key) {
    if (!process.stdin.isTTY) {
      fail("No API key. Pass --api-key pdp_… or set PINDROP_API_KEY.");
      log(dim(`  Create one at ${KEYS_PAGE}`));
      process.exit(1);
    }
    log(`\n  Create an API key at ${cyan(KEYS_PAGE)} (shown only once).`);
    key = await ask(`  Paste your PinDrop API key: `);
  }
  if (!key) {
    fail("No API key provided.");
    process.exit(1);
  }
  if (!key.startsWith(KEY_PREFIX))
    warn(`Key doesn't start with "${KEY_PREFIX}" — continuing anyway.`);
  return key;
}

function selectAdapters(args) {
  if (args.client) {
    const ids = args.client.split(",").map((s) => s.trim());
    const picked = adapters.filter((a) => ids.includes(a.id));
    const unknown = ids.filter((id) => !adapters.some((a) => a.id === id));
    for (const u of unknown) warn(`Unknown client "${u}" (skipped).`);
    return picked.map((a) => ({ adapter: a, target: a.detect() }));
  }
  return adapters
    .map((a) => ({ adapter: a, target: a.detect() }))
    .filter((x) => x.target);
}

async function cmdInstall(args) {
  const url = args.url || DEFAULT_URL;
  const key = await resolveKey(args, "install");
  const found = selectAdapters(args);

  if (found.length === 0) {
    fail("No supported MCP clients detected.");
    log(dim("  Supported: " + adapters.map((a) => a.id).join(", ")));
    log(dim(`  Run "npx pindrop-mcp print" to see manual snippets.`));
    process.exit(1);
  }

  log(`\n${bold("Installing PinDrop MCP")}  ${dim(url)}`);
  log(dim(`  Detected: ${found.map((f) => f.adapter.label).join(", ")}\n`));

  if (!args.yes && process.stdin.isTTY) {
    const a = await ask(`  Register PinDrop with these clients? ${dim("[Y/n]")} `);
    if (a && !/^y(es)?$/i.test(a)) {
      log(dim("  Aborted."));
      return;
    }
  }

  let hadError = false;
  for (const { adapter, target } of found) {
    if (!target) {
      hadError = true;
      fail(`${adapter.label} — ${red("not detected on this machine")}`);
      continue;
    }
    const r = await adapter.install({ url, key, scope: args.scope, cwd: process.cwd() }, target);
    const line = `${adapter.label}${r.detail ? dim("  " + r.detail) : ""}`;
    if (r.status === "error") {
      hadError = true;
      fail(`${adapter.label} — ${red(r.detail || "failed")}`);
    } else if (r.status === "skipped") {
      warn(line);
    } else {
      ok(`${line} ${dim("(" + r.status + ")")}`);
    }
  }

  if (hadError) {
    log(dim(`\n  Run "npx pindrop-mcp print" to see manual setup snippets.`));
    process.exit(1);
  }

  log(`\n  ${green("Done.")} Restart your client (or run ${cyan("claude mcp list")}) to load the ${bold("pindrop")} tools.`);
  if (found.some((f) => f.adapter.id === "codex" && f.target))
    log(dim(`  Codex: add ${bold('export PINDROP_API_KEY="' + redactKey(key) + '"')} (using your full API key) to your shell profile so it persists.`));
}

async function cmdUninstall(args) {
  const found = selectAdapters(args);
  if (found.length === 0) {
    warn("No supported clients detected.");
    return;
  }
  log(`\n${bold("Removing PinDrop MCP")}\n`);
  let hadError = false;
  for (const { adapter, target } of found) {
    if (!target) {
      hadError = true;
      fail(`${adapter.label} — ${red("not detected on this machine")}`);
      continue;
    }
    const r = await adapter.uninstall({ scope: args.scope }, target);
    if (r.status === "removed") ok(`${adapter.label} ${dim("(removed)")}`);
    else if (r.status === "error") {
      hadError = true;
      fail(`${adapter.label} — ${red(r.detail || "failed")}`);
    } else warn(`${adapter.label} ${dim("(" + (r.detail || r.status) + ")")}`);
  }
  if (hadError) process.exit(1);
}

async function cmdPrint(args) {
  const url = args.url || DEFAULT_URL;
  const key = await resolveKey(args, "print");
  log(`\n${bold("PinDrop MCP — manual setup")}  ${dim(url)}\n`);
  for (const a of adapters) {
    log(`${cyan(a.label)} ${dim("(" + a.id + ")")}`);
    log(
      a
        .snippet({ url, key })
        .split("\n")
        .map((l) => "  " + l)
        .join("\n"),
    );
    log("");
  }
  log(dim(`  Get an API key at ${KEYS_PAGE}`));
}

function printHelp() {
  log(`
${bold("pindrop-mcp")} — install the PinDrop remote MCP server

${bold("Usage")}
  npx pindrop-mcp [install]      detect clients and register PinDrop
  npx pindrop-mcp uninstall      remove PinDrop from detected clients
  npx pindrop-mcp print          print config snippets (writes nothing)

${bold("Options")}
  -c, --client <id[,id]>   target specific clients (${adapters.map((a) => a.id).join(", ")})
  -k, --api-key <pdp_…>    PinDrop API key (or set PINDROP_API_KEY)
      --url <url>          override the MCP URL (or set PINDROP_MCP_URL)
      --scope <user|project>  Claude Code scope (default: user)
  -y, --yes                skip the confirmation prompt
  -h, --help               show this help

Get an API key at ${KEYS_PAGE}
`);
}

// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || "install";
  if (args.help) return printHelp();
  switch (command) {
    case "install":
      return cmdInstall(args);
    case "uninstall":
    case "remove":
      return cmdUninstall(args);
    case "print":
      return cmdPrint(args);
    default:
      fail(`Unknown command: ${command}`);
      printHelp();
      process.exit(2);
  }
}

main().catch((e) => {
  fail(e?.message || String(e));
  process.exit(1);
});
