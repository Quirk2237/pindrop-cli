#!/usr/bin/env node
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  completePairing,
  getLinkedProject,
  getSavedProfile,
  loginWithBrowser,
  loginWithPairing,
  openInBrowser,
  resolveMcpUrl,
  revokeAndLogout,
  saveApiKeyProfile,
  saveLinkedProject,
} from "./lib/auth.mjs";
import { CliError, callPinDropTool, callSandboxApi } from "./lib/client.mjs";
import {
  inferProjectHint,
  inferSiteUrl,
  readRepoProjectConfig,
  writeRepoProjectConfig,
} from "./lib/project.mjs";
import { installSkillFiles } from "./lib/skill.mjs";

const VERSION = "0.1.6";

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  const booleanFlags = new Set([
    "help",
    "h",
    "version",
    "v",
    "json",
    "full",
    "resolved",
    "open",
    "watch",
    "w",
    "once",
    "no-browser",
    "no-login",
    "force",
    "global",
    "g",
    "local",
    "reopen",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      if (booleanFlags.has(key)) {
        flags[key] = true;
      } else if (key === "screenshot") {
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new CliError(`Missing value for --${key}`, 1);
        }
        flags[key] = next;
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length === 2) {
      const key = arg.slice(1);
      if (booleanFlags.has(key)) {
        flags[key] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new CliError(`Missing value for -${key}`, 1);
        }
        flags[key] = next;
        i += 1;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

function flagStr(flags, ...names) {
  for (const name of names) {
    const v = flags[name];
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function flagInt(flags, ...names) {
  const raw = flagStr(flags, ...names);
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    throw new CliError(`Expected an integer for --${names[0]}, got "${raw}".`, 1);
  }
  return num;
}

function flagNum(flags, ...names) {
  const raw = flagStr(flags, ...names);
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new CliError(`Expected a number for --${names[0]}, got "${raw}".`, 1);
  }
  return num;
}

function printJson(data) {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

function announceBrowserAuth(url) {
  process.stderr.write(`Opening PinDrop in your browser to connect…\n`);
  process.stderr.write(`If it didn't open, visit:\n${url}\n`);
}

function announcePairingWait() {
  process.stderr.write(`Approve PinDrop in your open browser tab…\n`);
}

function parsePinNumber(raw) {
  const cleaned = String(raw || "").replace(/^#/, "");
  const n = Number(cleaned);
  if (!Number.isInteger(n) || n < 1) {
    throw new CliError(`Pin number must be a positive integer, got "${raw}".`, 1);
  }
  return n;
}

function resolveSavedProjectLink(mcpUrl) {
  return readRepoProjectConfig() ?? getLinkedProject(mcpUrl);
}

async function resolveProjectIdForPin({ mcpUrl, flags, autoLogin }) {
  const explicit = flagStr(flags, "project", "p", "project-id");
  if (explicit) return explicit;
  const linked = resolveSavedProjectLink(mcpUrl);
  if (linked?.projectId && !flagStr(flags, "hint")) {
    return linked.projectId;
  }
  const hint = flagStr(flags, "hint") || inferProjectHint();
  const res = await callPinDropTool({
    mcpUrl,
    toolName: "pindrop_list_open_pins",
    args: { projectHint: hint, limit: 1 },
    autoLogin,
    openBrowser: !flags["no-browser"],
    onAuthorizeUrl: announceBrowserAuth,
  });
  const s = res.structured;
  if (s?.project?.id) return s.project.id;
  if (Array.isArray(s?.candidates) && s.candidates.length === 1 && s.candidates[0]?.id) {
    return s.candidates[0].id;
  }
  if (Array.isArray(s?.candidates) && s.candidates.length > 0) {
    const list = s.candidates.map((c) => `  ${c.id}  ${c.title || c.targetUrl}`).join("\n");
    throw new CliError(
      `Could not match this repo uniquely. Pass --project <id>:\n${list}`,
      3,
    );
  }
  throw new CliError(
    "Could not match this directory to a PinDrop project. Pass --project <shareId> or run `pindrop projects`.",
    3,
  );
}

function formatPinCompact(pin) {
  const num = pin.pinNumber ?? pin.number ?? "?";
  const path = pin.page?.path || pin.path || "/";
  const comment = (pin.comment || "").replace(/\s+/g, " ").trim();
  const vp = pin.placement?.viewportWidth
    ? `${pin.placement.viewportWidth}x${pin.placement.viewportHeight || "?"}`
    : null;
  const status = pin.status || "open";
  const parts = [`#${num}`, path, JSON.stringify(comment)];
  if (vp) parts.push(vp);
  parts.push(status);
  if (pin.pinShareUrl) parts.push(pin.pinShareUrl);
  return parts.join(" · ");
}

function writeProjectNextSteps(projectId) {
  const flag = projectId ? ` --project ${projectId}` : "";
  process.stdout.write(
    `Next: send the review link (no client account or script tag needed).\n`,
  );
  process.stdout.write(
    `Commands: npx -y pindrop@latest pins${flag} · npx -y pindrop@latest pin <n> --screenshot${flag} · npx -y pindrop@latest resolve <n>${flag} --comment "<what changed>"\n`,
  );
}

function printHelp() {
  process.stdout.write(`pindrop v${VERSION} — visual client feedback pins for your coding agent

Usage:
  pindrop init [url]                     Sign in, install skill, and create project
  pindrop login [--api-key pdp_...]      Connect via browser OAuth (or save API key)
  pindrop logout                         Disconnect saved PinDrop credentials
  pindrop status                         Show connected account, plan, and limits

  pindrop projects                       List active PinDrop projects
  pindrop create [url] [--open]          Create (or reuse) a review link for a live URL
  pindrop link [projectId]               Save .pindrop.json in this repo for your team
  pindrop open [n] [--project <id>]      Open the review link (or pin #n) in your browser
  pindrop pins [--watch] [--once] [--project <id>] [--resolved] [--full] [--json]
                                         List (or live-watch) pins for this repo
  pindrop pin <n> [--screenshot [path]] [--project <id>] [--json]
                                         Read full context (and optionally save screenshot)
  pindrop comment <n> --body <text>      Reply on a pin
  pindrop edit <n> --body <text>         Edit a pin's original text
  pindrop mark <n> <open|in_progress|resolved> [--comment <text>]
                                         Update a pin's status
  pindrop resolve <n> [--comment <text>] [--new-text <text>]
                                         Close a pin (use --new-text on /try sandboxes)
  pindrop delete <n>                     Soft-delete a pin
  pindrop drop --path <p> --x <n> --y <n> --vw <n> --comment <text>
                                         Drop a new pin from measured coordinates
  pindrop sandbox pins <id> <code>       List open pins on a /try sandbox (no signup)
  pindrop sandbox resolve <id> <code> <n> --new-text <text>
                                         Resolve a /try sandbox pin live (no signup)
  pindrop sandbox claim <id> <code>      Claim a /try sandbox into your PinDrop account
  pindrop billing [--action trial|upgrade|manage] [--plan pro|studio]
                                         Get a secure browser checkout/billing link
  pindrop skill install [--global|--local] [--agent <id>] [--force]
                                         Install the PinDrop agent SKILL.md

Global flags:
  --url <mcpUrl>     Override PinDrop MCP endpoint (default: https://mcp.pindrop.page)
  --json             Emit raw structured JSON
  --no-browser       Print the sign-in URL without opening a browser
  --no-login         Fail with exit code 2 instead of launching browser login
  -h, --help         Show this help
`);
}

export async function runCli(argv = process.argv.slice(2)) {
  const { positionals, flags } = parseArgv(argv);
  if (flags.version || flags.v) {
    process.stdout.write(`pindrop ${VERSION}\n`);
    return 0;
  }
  const cmd = positionals[0];
  if (!cmd || flags.help || flags.h || cmd === "help") {
    printHelp();
    return 0;
  }

  const mcpUrl = resolveMcpUrl(flagStr(flags, "url"));
  const autoLogin = !flags["no-login"];
  const openBrowser = !flags["no-browser"];
  const asJson = Boolean(flags.json);
  const pairId = flagStr(flags, "pair");

  switch (cmd) {
    case "login": {
      const apiKey = flagStr(flags, "api-key", "k");
      if (apiKey) {
        saveApiKeyProfile(mcpUrl, apiKey);
        if (asJson) printJson({ ok: true, mode: "api_key", mcpUrl });
        else process.stdout.write(`Saved API key for ${mcpUrl}\n`);
        return 0;
      }
      if (pairId) {
        const paired = await loginWithPairing({
          mcpUrl,
          pairId,
          onWaiting: announcePairingWait,
        });
        if (paired?.token) {
          if (asJson) printJson({ ok: true, mode: "paired", mcpUrl });
          else process.stdout.write(`Connected to PinDrop (${mcpUrl})\n`);
          return 0;
        }
      }
      await loginWithBrowser({
        mcpUrl,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson({ ok: true, mode: "oauth", mcpUrl });
      else process.stdout.write(`Connected to PinDrop (${mcpUrl})\n`);
      return 0;
    }

    case "logout": {
      const removed = await revokeAndLogout(mcpUrl);
      if (asJson) printJson({ ok: true, removed, mcpUrl });
      else process.stdout.write(removed ? `Disconnected from ${mcpUrl}\n` : `Not signed in to ${mcpUrl}\n`);
      return 0;
    }

    case "whoami":
    case "status": {
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_account_status",
        args: {},
        autoLogin: false,
      });
      const saved = getSavedProfile(mcpUrl);
      const authMode = process.env.PINDROP_API_KEY
        ? "env"
        : saved?.type || "oauth";
      if (asJson) {
        printJson({ authMode, mcpUrl, ...(res.structured || {}) });
      } else {
        process.stdout.write((res.text || JSON.stringify(res.structured)) + "\n");
      }
      return 0;
    }

    case "init": {
      let targetUrl = positionals[1] || flagStr(flags, "site");
      let inferredFrom = null;
      if (!targetUrl) {
        const inferred = inferSiteUrl();
        if (inferred) {
          targetUrl = inferred.url;
          inferredFrom = inferred.source;
        }
      }
      const skillResults = installSkillFiles({
        scope: flags.local ? "local" : "global",
        agent: flagStr(flags, "agent", "a"),
        force: Boolean(flags.force),
      });

      if (!targetUrl) {
        let paired = null;
        if (pairId) {
          paired = await loginWithPairing({
            mcpUrl,
            pairId,
            onWaiting: announcePairingWait,
          });
        }
        if (!paired?.token) {
          await loginWithBrowser({
            mcpUrl,
            openBrowser,
            onAuthorizeUrl: announceBrowserAuth,
          });
        }
        if (asJson) {
          printJson({ ok: true, connected: true, skills: skillResults, project: null });
        } else {
          process.stdout.write("Connected to PinDrop.\n");
          for (const r of skillResults) {
            process.stdout.write(`Skill (${r.label}): ${r.status} -> ${r.path}\n`);
          }
          process.stdout.write(
            "No live site URL detected in this folder. Run `pindrop create https://your-site.com` to get your client review link.\n",
          );
        }
        return 0;
      }

      const title = flagStr(flags, "title", "name");
      const mode = flagStr(flags, "mode", "review-mode");
      if (mode && mode !== "proxy" && mode !== "script") {
        throw new CliError("--mode must be 'proxy' or 'script'.", 1);
      }
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_create_project",
        args: {
          targetUrl,
          ...(title ? { title } : {}),
          ...(mode ? { reviewMode: mode } : {}),
        },
        autoLogin,
        openBrowser,
        pairId,
        targetUrl,
        onPairingWaiting: announcePairingWait,
        onAuthorizeUrl: announceBrowserAuth,
      });
      const p = res.structured || {};
      if (p.projectId) {
        saveLinkedProject(mcpUrl, process.cwd(), {
          projectId: p.projectId,
          shareUrl: p.shareUrl,
          targetUrl: p.targetUrl || targetUrl,
        });
        if (pairId && p.shareUrl) {
          await completePairing({
            mcpUrl,
            pairId,
            cliSecret: res.cliSecret,
            token: res.authToken,
            projectId: p.projectId,
            shareUrl: p.shareUrl,
            targetUrl: p.targetUrl || targetUrl,
            projectTitle: p.title || title,
          });
        }
      }
      const shouldOpen = Boolean((flags.open || p.isFirstProject) && openBrowser && p.shareUrl);
      if (shouldOpen) openInBrowser(p.shareUrl);
      if (asJson) {
        printJson({
          ok: true,
          inferredFrom,
          opened: shouldOpen,
          skills: skillResults,
          project: res.structured,
        });
      } else {
        if (inferredFrom) {
          process.stderr.write(`Detected site URL ${targetUrl} from ${inferredFrom}\n`);
        }
        process.stdout.write(`Review link: ${p.shareUrl || res.text}\n`);
        if (p.projectId) process.stdout.write(`Project ID: ${p.projectId}\n`);
        if (shouldOpen) process.stderr.write(`Opened review link in your browser.\n`);
        for (const r of skillResults) {
          if (r.status === "installed" || r.status === "updated") {
            process.stdout.write(
              `${r.status === "updated" ? "Updated" : "Installed"} skill: ${r.path}\n`,
            );
          }
        }
        writeProjectNextSteps(p.projectId);
      }
      return 0;
    }

    case "projects": {
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_list_projects",
        args: {},
        autoLogin,
        openBrowser,
        pairId,
        onPairingWaiting: announcePairingWait,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) {
        printJson(res.structured ?? { text: res.text });
        return 0;
      }
      const projects = res.structured?.projects || [];
      if (projects.length === 0) {
        process.stdout.write("No active PinDrop projects yet. Run `pindrop create <url>`.\n");
        return 0;
      }
      for (const p of projects) {
        const open = typeof p.openPinCount === "number" ? `${p.openPinCount} open` : "";
        process.stdout.write(
          `${p.id} · ${p.title || p.targetUrl} · ${p.targetUrl}${open ? ` · ${open}` : ""}\n`,
        );
      }
      return 0;
    }

    case "create": {
      let targetUrl = positionals[1] || flagStr(flags, "site");
      let inferredFrom = null;
      if (!targetUrl) {
        const inferred = inferSiteUrl();
        if (inferred) {
          targetUrl = inferred.url;
          inferredFrom = inferred.source;
        }
      }
      if (!targetUrl) {
        throw new CliError(
          "No live URL detected in this folder. Pass one explicitly: `pindrop create https://your-site.com`",
          1,
        );
      }
      const title = flagStr(flags, "title", "name");
      const mode = flagStr(flags, "mode", "review-mode");
      if (mode && mode !== "proxy" && mode !== "script") {
        throw new CliError("--mode must be 'proxy' or 'script'.", 1);
      }
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_create_project",
        args: {
          targetUrl,
          ...(title ? { title } : {}),
          ...(mode ? { reviewMode: mode } : {}),
        },
        autoLogin,
        openBrowser,
        pairId,
        targetUrl,
        onPairingWaiting: announcePairingWait,
        onAuthorizeUrl: announceBrowserAuth,
      });
      const p = res.structured || {};
      if (p.projectId) {
        saveLinkedProject(mcpUrl, process.cwd(), {
          projectId: p.projectId,
          shareUrl: p.shareUrl,
          targetUrl: p.targetUrl || targetUrl,
        });
        if (pairId && p.shareUrl) {
          await completePairing({
            mcpUrl,
            pairId,
            cliSecret: res.cliSecret,
            token: res.authToken,
            projectId: p.projectId,
            shareUrl: p.shareUrl,
            targetUrl: p.targetUrl || targetUrl,
            projectTitle: p.title || title,
          });
        }
      }
      const shouldOpen = Boolean((flags.open || p.isFirstProject) && openBrowser && p.shareUrl);
      if (shouldOpen) openInBrowser(p.shareUrl);
      if (asJson) {
        printJson({
          ...(res.structured || {}),
          ...(inferredFrom ? { inferredFrom } : {}),
          ...(shouldOpen ? { opened: true } : {}),
        });
      } else {
        if (inferredFrom) {
          process.stderr.write(`Detected site URL ${targetUrl} from ${inferredFrom}\n`);
        }
        process.stdout.write(`Review link: ${p.shareUrl || res.text}\n`);
        if (p.projectId) process.stdout.write(`Project ID: ${p.projectId}\n`);
        if (shouldOpen) process.stderr.write(`Opened review link in your browser.\n`);
        if (p.wasReused) process.stdout.write(`Reused existing project for ${p.targetUrl || targetUrl}\n`);
        writeProjectNextSteps(p.projectId);
      }
      return 0;
    }

    case "link": {
      const explicitProject = positionals[1] || flagStr(flags, "project", "p", "project-id");
      const existingLink = resolveSavedProjectLink(mcpUrl);
      let projectId = explicitProject || existingLink?.projectId || null;
      let shareUrl = explicitProject ? null : existingLink?.shareUrl || null;
      let targetUrl = explicitProject ? null : existingLink?.targetUrl || null;

      if (!projectId) {
        projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      }
      if (!shareUrl) {
        shareUrl = `https://www.pindrop.page/s/${encodeURIComponent(projectId)}`;
      }
      const written = writeRepoProjectConfig(process.cwd(), {
        projectId,
        shareUrl,
        targetUrl,
      });
      saveLinkedProject(mcpUrl, process.cwd(), {
        projectId,
        shareUrl,
        targetUrl,
      });
      if (asJson) {
        printJson({ ok: true, ...written });
      } else {
        process.stdout.write(`Linked repo to project ${projectId} -> ${written.path}\n`);
        process.stdout.write(
          `Commit .pindrop.json (no secrets) so teammates automatically target this project.\n`,
        );
      }
      return 0;
    }

    case "open": {
      if (positionals[1]) {
        const pinNumber = parsePinNumber(positionals[1]);
        const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
        const res = await callPinDropTool({
          mcpUrl,
          toolName: "pindrop_get_pin_context",
          args: { projectId, pinNumber },
          autoLogin,
          openBrowser,
          onAuthorizeUrl: announceBrowserAuth,
        });
        const url = res.structured?.pinShareUrl;
        if (!url) throw new CliError(`Could not find share URL for pin #${pinNumber}.`, 3);
        if (openBrowser) openInBrowser(url);
        if (asJson) printJson({ url, projectId, pinNumber });
        else process.stdout.write(`${url}\n`);
        return 0;
      }
      const explicitProject = flagStr(flags, "project", "p", "project-id");
      const linked = !explicitProject ? resolveSavedProjectLink(mcpUrl) : null;
      let url = linked?.shareUrl || null;
      let projectId = explicitProject || linked?.projectId || null;
      if (!url) {
        const resolvedId = projectId || (await resolveProjectIdForPin({ mcpUrl, flags, autoLogin }));
        projectId = resolvedId;
        url = `https://www.pindrop.page/s/${encodeURIComponent(resolvedId)}`;
      }
      if (openBrowser) openInBrowser(url);
      if (asJson) printJson({ url, projectId });
      else process.stdout.write(`${url}\n`);
      return 0;
    }

    case "pins": {
      const explicitProject = flagStr(flags, "project", "p", "project-id");
      const linkedProject =
        !explicitProject && !flagStr(flags, "hint")
          ? resolveSavedProjectLink(mcpUrl)?.projectId
          : undefined;
      const projectId = explicitProject || linkedProject;
      const hint = projectId ? undefined : flagStr(flags, "hint") || inferProjectHint();
      const limit = flagInt(flags, "limit", "n");
      const toolName = flags.resolved ? "pindrop_list_resolved_pins" : "pindrop_list_open_pins";
      const args = {
        ...(projectId ? { projectId } : {}),
        ...(hint ? { projectHint: hint } : {}),
        ...(limit ? { limit } : {}),
        ...(flagStr(flags, "status") ? { status: flagStr(flags, "status") } : {}),
        ...(flagStr(flags, "path") ? { path: flagStr(flags, "path") } : {}),
        ...(flagStr(flags, "priority") ? { priority: flagStr(flags, "priority") } : {}),
      };
      if (flags.watch || flags.w) {
        const intervalSec = Math.max(1, flagNum(flags, "interval") ?? 3);
        const once = Boolean(flags.once);
        const seen = new Map();
        let stopped = false;
        const stop = () => {
          stopped = true;
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
        process.stderr.write(
          `Watching ${projectId || hint || "PinDrop"} for pins (every ${intervalSec}s; Ctrl+C to stop)…\n`,
        );
        try {
          while (!stopped) {
            const res = await callPinDropTool({
              mcpUrl,
              toolName,
              args,
              autoLogin,
              openBrowser,
              onAuthorizeUrl: announceBrowserAuth,
            });
            const s = res.structured || {};
            if (s.scope === "unmatched" && Array.isArray(s.candidates) && s.candidates.length > 0) {
              process.stderr.write("No project matched this folder. Pass --project <id>:\n");
              for (const c of s.candidates) {
                process.stderr.write(`  ${c.id} · ${c.title || c.targetUrl} (${c.targetUrl})\n`);
              }
              return 3;
            }
            const pins = Array.isArray(s.pins) ? s.pins : [];
            const changed = [];
            for (const pin of pins) {
              const key = String(pin.pinNumber ?? pin.number ?? pin.id ?? "");
              const fp = JSON.stringify([
                pin.status,
                pin.comment,
                Array.isArray(pin.thread) ? pin.thread.length : 0,
              ]);
              if (seen.get(key) !== fp) {
                seen.set(key, fp);
                changed.push(pin);
              }
            }
            if (changed.length > 0) {
              if (asJson) {
                for (const pin of changed) {
                  process.stdout.write(JSON.stringify(pin) + "\n");
                }
              } else {
                for (const pin of changed) {
                  process.stdout.write(formatPinCompact(pin) + "\n");
                }
              }
              if (once) return 0;
            }
            if (stopped) break;
            await new Promise((r) => setTimeout(r, intervalSec * 1000));
          }
        } finally {
          process.off("SIGINT", stop);
          process.off("SIGTERM", stop);
        }
        return 0;
      }

      const res = await callPinDropTool({
        mcpUrl,
        toolName,
        args,
        autoLogin,
        openBrowser,
        pairId,
        onPairingWaiting: announcePairingWait,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) {
        printJson(res.structured ?? { text: res.text });
        return 0;
      }
      if (flags.full) {
        process.stdout.write((res.text || JSON.stringify(res.structured, null, 2)) + "\n");
        return 0;
      }
      const s = res.structured || {};
      const pins = Array.isArray(s.pins) ? s.pins : [];
      if (s.scope === "unmatched" && Array.isArray(s.candidates) && s.candidates.length > 0) {
        process.stdout.write("No project matched this folder. Pass --project <id>:\n");
        for (const c of s.candidates) {
          process.stdout.write(`  ${c.id} · ${c.title || c.targetUrl} (${c.targetUrl})\n`);
        }
        return 3;
      }
      if (pins.length === 0) {
        process.stdout.write(flags.resolved ? "No resolved pins.\n" : "No open pins.\n");
        return 0;
      }
      for (const pin of pins) {
        process.stdout.write(formatPinCompact(pin) + "\n");
      }
      return 0;
    }

    case "pin": {
      const pinId = flagStr(flags, "id", "pin-id");
      const wantScreenshot = Boolean(flags.screenshot);
      let args;
      if (pinId) {
        args = { pinId, ...(wantScreenshot ? { inlineBase64: true } : {}) };
      } else {
        if (!positionals[1]) {
          throw new CliError("Usage: pindrop pin <number> [--project <id>] [--screenshot [path]]", 1);
        }
        const pinNumber = parsePinNumber(positionals[1]);
        const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
        args = { projectId, pinNumber, ...(wantScreenshot ? { inlineBase64: true } : {}) };
      }
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_get_pin_context",
        args,
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });

      let savedScreenshotPath = null;
      if (wantScreenshot) {
        const inlineBase64 = res.structured?.assets?.screenshotInlineBase64;
        const suggested = res.structured?.assets?.screenshotSuggestedFilename || "pin-screenshot.png";
        const imageBlock = res.content.find((c) => c && c.type === "image" && c.data);
        const b64 = inlineBase64 || imageBlock?.data;
        if (b64) {
          const outPath =
            typeof flags.screenshot === "string"
              ? resolve(flags.screenshot)
              : resolve(join(".pindrop-screenshots", suggested));
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from(b64, "base64"));
          savedScreenshotPath = outPath;
        }
      }

      if (asJson) {
        const out = { ...(res.structured || {}) };
        if (savedScreenshotPath) out.savedScreenshotPath = savedScreenshotPath;
        if (out.assets?.screenshotInlineBase64) {
          out.assets = { ...out.assets, screenshotInlineBase64: "[saved]" };
        }
        printJson(out);
      } else {
        process.stdout.write((res.text || JSON.stringify(res.structured, null, 2)) + "\n");
        if (savedScreenshotPath) {
          process.stdout.write(`Screenshot saved: ${savedScreenshotPath}\n`);
        }
      }
      return 0;
    }

    case "comment": {
      const pinNumber = parsePinNumber(positionals[1]);
      const body = flagStr(flags, "body", "b", "comment", "m") || positionals.slice(2).join(" ").trim();
      if (!body) throw new CliError("Usage: pindrop comment <number> --body <text>", 1);
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const authorName = flagStr(flags, "author") || process.env.PINDROP_AGENT_NAME;
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_add_pin_comment",
        args: { projectId, pinNumber, body, ...(authorName ? { authorName } : {}) },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.structured?.pinShareUrl || res.text || "Comment added.") + "\n");
      return 0;
    }

    case "edit": {
      const pinNumber = parsePinNumber(positionals[1]);
      const body = flagStr(flags, "body", "b", "comment", "m") || positionals.slice(2).join(" ").trim();
      if (!body) throw new CliError("Usage: pindrop edit <number> --body <text>", 1);
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_edit_pin",
        args: { projectId, pinNumber, body },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.text || `Updated pin #${pinNumber}.`) + "\n");
      return 0;
    }

    case "mark": {
      const pinNumber = parsePinNumber(positionals[1]);
      const status = positionals[2] || flagStr(flags, "status");
      if (!status || !["open", "in_progress", "resolved"].includes(status)) {
        throw new CliError("Usage: pindrop mark <number> <open|in_progress|resolved> [--comment <text>]", 1);
      }
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const comment = flagStr(flags, "comment", "c", "m");
      const authorName = flagStr(flags, "author") || process.env.PINDROP_AGENT_NAME;
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_set_pin_status",
        args: {
          projectId,
          pinNumber,
          status,
          ...(comment ? { comment } : {}),
          ...(authorName ? { authorName } : {}),
        },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.structured?.pinShareUrl || res.text || `Pin #${pinNumber} -> ${status}`) + "\n");
      return 0;
    }

    case "resolve": {
      const pinNumber = parsePinNumber(positionals[1]);
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const comment = flagStr(flags, "comment", "c", "m") || positionals.slice(2).join(" ").trim() || undefined;
      const newText = flagStr(flags, "new-text", "newText");
      const authorName = flagStr(flags, "author") || process.env.PINDROP_AGENT_NAME;
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_resolve_pin",
        args: {
          projectId,
          pinNumber,
          resolved: !flags.reopen,
          ...(comment ? { comment } : {}),
          ...(newText ? { newText } : {}),
          ...(authorName ? { authorName } : {}),
        },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.structured?.pinShareUrl || res.text || `Resolved pin #${pinNumber}.`) + "\n");
      return 0;
    }

    case "delete": {
      const pinNumber = parsePinNumber(positionals[1]);
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_delete_pin",
        args: { projectId, pinNumber },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.text || `Deleted pin #${pinNumber}.`) + "\n");
      return 0;
    }

    case "drop": {
      const projectId = await resolveProjectIdForPin({ mcpUrl, flags, autoLogin });
      const path = flagStr(flags, "path") || "/";
      const x = flagNum(flags, "x");
      const y = flagNum(flags, "y");
      const viewportWidth = flagNum(flags, "vw", "viewport-width");
      const viewportHeight = flagNum(flags, "vh", "viewport-height");
      const comment = flagStr(flags, "comment", "c", "m", "body");
      if (x === undefined || y === undefined || viewportWidth === undefined || !comment) {
        throw new CliError(
          "Usage: pindrop drop --path <path> --x <n> --y <n> --vw <n> --comment <text> [--vh <n>] [--project <id>]",
          1,
        );
      }
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_create_pin",
        args: {
          projectId,
          path,
          x,
          y,
          viewportWidth,
          ...(viewportHeight !== undefined ? { viewportHeight } : {}),
          comment,
        },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.structured?.pinShareUrl || res.text) + "\n");
      return 0;
    }

    case "sandbox": {
      const sub = positionals[1];
      if (sub === "pins") {
        const projectId = positionals[2] || flagStr(flags, "project", "p");
        const claimCode = positionals[3] || flagStr(flags, "claim-code", "code");
        if (!projectId || !claimCode) {
          throw new CliError("Usage: pindrop sandbox pins <projectId> <claimCode> [--json]", 1);
        }
        const data = await callSandboxApi({
          mcpUrl,
          method: "GET",
          path: `/api/v1/sandbox/pins?project=${encodeURIComponent(projectId)}`,
          claimCode,
        });
        if (asJson) {
          printJson(data);
        } else {
          const pins = Array.isArray(data?.pins) ? data.pins : [];
          if (pins.length === 0) process.stdout.write("No open pins.\n");
          else for (const pin of pins) process.stdout.write(formatPinCompact(pin) + "\n");
        }
        return 0;
      }
      if (sub === "resolve") {
        const projectId = positionals[2] || flagStr(flags, "project", "p");
        const claimCode = positionals[3] || flagStr(flags, "claim-code", "code");
        const pinNumber = parsePinNumber(positionals[4]);
        const newText = flagStr(flags, "new-text", "newText");
        const comment = flagStr(flags, "comment", "c", "m");
        const authorName = flagStr(flags, "author") || process.env.PINDROP_AGENT_NAME;
        if (!projectId || !claimCode) {
          throw new CliError(
            'Usage: pindrop sandbox resolve <projectId> <claimCode> <pinNumber> --new-text "<text>"',
            1,
          );
        }
        const data = await callSandboxApi({
          mcpUrl,
          method: "POST",
          path: "/api/v1/sandbox/resolve",
          claimCode,
          body: {
            projectId,
            pinNumber,
            ...(newText ? { newText } : {}),
            ...(comment ? { comment } : {}),
            ...(authorName ? { authorName } : {}),
          },
        });
        if (asJson) printJson(data);
        else process.stdout.write(`${data?.pinShareUrl || `Resolved sandbox pin #${pinNumber}.`}\n`);
        return 0;
      }
      if (sub === "claim" && positionals[2] && positionals[3]) {
        const res = await callPinDropTool({
          mcpUrl,
          toolName: "pindrop_claim_sandbox",
          args: { projectId: positionals[2], claimCode: positionals[3] },
          autoLogin,
          openBrowser,
          onAuthorizeUrl: announceBrowserAuth,
        });
        if (asJson) printJson(res.structured ?? { text: res.text });
        else process.stdout.write((res.text || `Claimed sandbox ${positionals[2]}`) + "\n");
        return 0;
      }
      throw new CliError(
        "Usage: pindrop sandbox <pins|resolve|claim> <projectId> <claimCode> [pinNumber]",
        1,
      );
    }

    case "billing": {
      const action = flagStr(flags, "action") || "upgrade";
      const plan = flagStr(flags, "plan");
      const interval = flagStr(flags, "interval");
      const res = await callPinDropTool({
        mcpUrl,
        toolName: "pindrop_get_billing_link",
        args: {
          action,
          ...(plan ? { plan } : {}),
          ...(interval ? { interval } : {}),
        },
        autoLogin,
        openBrowser,
        onAuthorizeUrl: announceBrowserAuth,
      });
      if (asJson) printJson(res.structured ?? { text: res.text });
      else process.stdout.write((res.structured?.url || res.text) + "\n");
      return 0;
    }

    case "skill": {
      const sub = positionals[1] || "install";
      if (sub !== "install") {
        throw new CliError("Usage: pindrop skill install [--global|--local] [--agent <id>] [--force]", 1);
      }
      const results = installSkillFiles({
        scope: flags.local ? "local" : "global",
        agent: flagStr(flags, "agent", "a"),
        force: Boolean(flags.force),
      });
      if (asJson) {
        printJson({ ok: true, results });
      } else {
        for (const r of results) {
          process.stdout.write(`${r.label}: ${r.status} -> ${r.path}\n`);
        }
      }
      return 0;
    }

    default:
      throw new CliError(`Unknown command: ${cmd}. Run \`pindrop --help\` for usage.`, 1);
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isDirectExecution()) {
  runCli()
    .then((code) => {
      process.exitCode = code ?? 0;
    })
    .catch((err) => {
      if (err instanceof CliError) {
        process.stderr.write(`${err.message}\n`);
        process.exitCode = err.exitCode;
      } else {
        const cause = err?.cause?.message || err?.cause?.code;
        const msg = err?.message || String(err);
        process.stderr.write(`${cause && !msg.includes(cause) ? `${msg} (${cause})` : msg}\n`);
        process.exitCode = 1;
      }
    });
}
