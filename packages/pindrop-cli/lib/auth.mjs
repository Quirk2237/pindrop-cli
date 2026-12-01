import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, platform } from "node:os";
import { dirname, join, resolve, basename } from "node:path";

export const DEFAULT_MCP_URL = "https://mcp.pindrop.page";
const EXPIRY_BUFFER_MS = 60_000;
const LOGIN_TIMEOUT_MS = 180_000;
const PAIR_POLL_INTERVAL_MS = 1_000;
const FETCH_RETRY_DELAY_MS = 400;

export function detectAgentName(env = process.env) {
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_CODE_SSE_PORT) {
    return "Claude Code";
  }
  if (env.CODEX_SANDBOX || env.CODEX_THREAD_ID || env.CODEX_CI || env.OPENAI_CODEX) {
    return "Codex";
  }
  if (env.CURSOR_AGENT || env.CURSOR_TRACE_ID || env.TERM_PROGRAM === "cursor") {
    return "Cursor";
  }
  if (env.ANTIGRAVITY_AGENT || env.AGY_SESSION_ID) {
    return "Antigravity";
  }
  if (env.GEMINI_CLI) {
    return "Gemini CLI";
  }
  if (env.GROK_BUILD) {
    return "Grok";
  }
  if (env.VSCODE_PID || env.TERM_PROGRAM === "vscode") {
    return "VS Code";
  }
  return "PinDrop CLI";
}

export function detectMachineLabel(cwd = process.cwd()) {
  const folder = basename(resolve(cwd));
  return folder && folder !== "/" ? folder : undefined;
}

export function pairBaseUrl(mcpUrl) {
  return resolveMcpUrl(mcpUrl).replace(/\/mcp$/, "");
}

export async function fetchWithRetry(url, init, fetchImpl = fetch) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fetchImpl(url, init);
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAY_MS));
      }
    }
  }
  const cause = lastErr?.cause?.message || lastErr?.cause?.code || "";
  const msg = lastErr?.message || "Network request failed";
  throw new Error(cause ? `${msg} (${cause})` : msg, { cause: lastErr });
}

export function resolveMcpUrl(override) {
  const raw =
    override ||
    process.env.PINDROP_MCP_URL ||
    process.env.PINDROP_API_URL ||
    DEFAULT_MCP_URL;
  return raw.trim().replace(/\/+$/, "").replace(/\/api\/v1$/, "");
}

export function authFilePath() {
  const dir = process.env.PINDROP_CONFIG_DIR || join(homedir(), ".pindrop");
  return join(dir, "auth.json");
}

function readAuthStore() {
  const file = authFilePath();
  if (!existsSync(file)) return { profiles: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.profiles && typeof parsed.profiles === "object") {
      return parsed;
    }
    return { profiles: {} };
  } catch {
    return { profiles: {} };
  }
}

function writeAuthStore(store) {
  const file = authFilePath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Ignore on filesystems without POSIX mode bits.
    }
    renameSync(tmp, file);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

export function getSavedProfile(mcpUrl) {
  const store = readAuthStore();
  return store.profiles[mcpUrl] ?? null;
}

export function saveProfile(mcpUrl, profile) {
  const store = readAuthStore();
  store.profiles[mcpUrl] = profile;
  writeAuthStore(store);
}

export function clearProfile(mcpUrl) {
  const store = readAuthStore();
  const existed = Boolean(store.profiles[mcpUrl]);
  delete store.profiles[mcpUrl];
  writeAuthStore(store);
  return existed;
}

export function getLinkedProject(mcpUrl, cwd = process.cwd()) {
  const store = readAuthStore();
  const byHost = store.projects?.[mcpUrl];
  if (!byHost || typeof byHost !== "object") return null;
  return byHost[resolve(cwd)] ?? null;
}

export function saveLinkedProject(mcpUrl, cwd, link) {
  if (!link?.projectId) return;
  const store = readAuthStore();
  if (!store.projects || typeof store.projects !== "object") {
    store.projects = {};
  }
  if (!store.projects[mcpUrl] || typeof store.projects[mcpUrl] !== "object") {
    store.projects[mcpUrl] = {};
  }
  store.projects[mcpUrl][resolve(cwd)] = {
    projectId: link.projectId,
    shareUrl: link.shareUrl || null,
    targetUrl: link.targetUrl || null,
    updatedAt: Date.now(),
  };
  writeAuthStore(store);
}

export function openInBrowser(url) {
  const os = platform();
  let cmd;
  let args;
  if (os === "darwin") {
    cmd = "open";
    args = [url];
  } else if (os === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function discoverOAuth(mcpUrl, fetchImpl = fetch) {
  const parsed = new URL(mcpUrl);
  const resourceMetadataUrl = `${parsed.origin}/.well-known/oauth-protected-resource${
    parsed.pathname === "/mcp" ? "/mcp" : ""
  }`;
  const resMetaResp = await fetchWithRetry(
    resourceMetadataUrl,
    { headers: { Accept: "application/json" } },
    fetchImpl,
  );
  if (!resMetaResp.ok) {
    throw new Error(
      `OAuth resource discovery failed (${resMetaResp.status}) at ${resourceMetadataUrl}`,
    );
  }
  const resourceMeta = await resMetaResp.json();
  const issuerHref = resourceMeta.authorization_servers?.[0];
  if (!issuerHref) {
    throw new Error("OAuth discovery did not advertise an authorization server.");
  }
  const issuer = new URL(issuerHref);
  const issuerPath = issuer.pathname.replace(/\/+$/, "");
  const authServerUrl = `${issuer.origin}/.well-known/oauth-authorization-server${issuerPath}`;
  const authServerResp = await fetchWithRetry(
    authServerUrl,
    { headers: { Accept: "application/json" } },
    fetchImpl,
  );
  if (!authServerResp.ok) {
    throw new Error(
      `OAuth server discovery failed (${authServerResp.status}) at ${authServerUrl}`,
    );
  }
  const serverMeta = await authServerResp.json();
  if (!serverMeta.authorization_endpoint || !serverMeta.token_endpoint) {
    throw new Error("OAuth server metadata is missing authorization or token endpoints.");
  }
  return {
    resource: resourceMeta.resource || mcpUrl,
    scopes: Array.isArray(resourceMeta.scopes_supported) && resourceMeta.scopes_supported.length > 0
      ? resourceMeta.scopes_supported.join(" ")
      : "pindrop offline_access",
    authorizationEndpoint: serverMeta.authorization_endpoint,
    tokenEndpoint: serverMeta.token_endpoint,
    registrationEndpoint: serverMeta.registration_endpoint,
    revocationEndpoint: serverMeta.revocation_endpoint,
  };
}

const CALLBACK_PAGES = {
  connected: {
    ok: true,
    tab: "PinDrop CLI connected",
    headline: "Connected.",
    lead: "Head back to your terminal. The PinDrop CLI takes it from here.",
  },
  cancelled: {
    ok: false,
    tab: "PinDrop sign-in cancelled",
    headline: "Not connected.",
    lead: "Authorization was denied.",
  },
  invalid: {
    ok: false,
    tab: "PinDrop sign-in failed",
    headline: "Not connected.",
    lead: "State mismatch or missing authorization code.",
  },
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function callbackHtml(kind, { detail, port } = {}) {
  const page = CALLBACK_PAGES[kind];
  const { ok } = page;
  const lead = detail ? escapeHtml(detail) : page.lead;
  const glyph = ok
    ? `<path d="M5 12.5l4.2 4.2L19 7" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M7 7l10 10M17 7L7 17" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>`;
  const meta = ok ? `pindrop cli · 127.0.0.1:${port}` : "no token saved";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<title>${page.tab}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
<style>
  :root {
    --paper: #ffffff; --raised: #faf7f3; --bg: #f5f1eb;
    --ink: #1d1a17; --ink-2: #5b554d; --ink-3: #8b857c; --rule-2: #e2dbd1;
    --radius-pin: 50% 50% 50% 14%;
    --ease-out: cubic-bezier(.23,1,.32,1);
    --ease-land: cubic-bezier(.34,1.56,.64,1);
    --sans: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body { background: var(--raised); color: var(--ink); font: 400 13.5px/1.5 var(--sans); -webkit-font-smoothing: antialiased; }
  .kbd { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 5px; background: var(--paper); box-shadow: 0 0 0 1px var(--rule-2), 0 1px 0 var(--rule-2); font: 500 11px/1 var(--mono); color: var(--ink-2); }
  .closes { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; color: var(--ink-3); }
  .closes > span:last-child { margin-left: 4px; }
  .cmd { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 9px; background: var(--paper); box-shadow: 0 0 0 1px var(--rule-2); font: 400 12.5px/1 var(--mono); color: var(--ink); margin-top: 18px; animation: up 260ms var(--ease-out) 240ms both; }
  .cmd span { color: var(--ink-3); user-select: none; }
  .cmd code { font: inherit; user-select: all; }
  .live { width: 7px; height: 7px; border-radius: 50%; background: var(--state); box-shadow: 0 0 0 3px rgb(var(--state-rgb) / .16); }
  @keyframes fade { from { opacity: 0; } }
  @keyframes draw { to { stroke-dashoffset: 0; } }
  @keyframes up { from { opacity: 0; transform: translateY(6px); } }

  .p { min-height: 100dvh; display: grid; place-items: center; padding: 56px 16px 120px; text-align: center; overflow: hidden; --state: #1f9d55; --state-rgb: 31 157 85; --state-deep: 20 90 50; }
  .p[data-state="error"] { --state: #c8361a; --state-rgb: 200 54 26; --state-deep: 140 40 15; }
  .p-stage { position: relative; width: 152px; height: 152px; margin: 0 auto 44px; }
  .p-ground { position: absolute; left: -26px; bottom: -22px; width: 120px; height: 22px; border-radius: 50%; background: radial-gradient(closest-side, rgba(60,40,30,.22), transparent); opacity: .85; animation: p-ground 480ms var(--ease-land) both; }
  @keyframes p-ground { from { opacity: 0; transform: scale(.4); } }
  .p-ring { position: absolute; left: -2px; bottom: -14px; width: 60px; height: 14px; border-radius: 50%; box-shadow: 0 0 0 2px rgb(var(--state-rgb) / .4); opacity: 0; animation: p-ring 520ms var(--ease-out) 200ms forwards; }
  @keyframes p-ring { 0% { opacity: .9; transform: scale(.5); } 100% { opacity: 0; transform: scale(2.6); } }
  .p-pin { position: relative; width: 152px; height: 152px; border-radius: var(--radius-pin); background: var(--state); color: var(--paper); border: 6px solid var(--paper); box-shadow: 0 34px 50px -24px rgb(var(--state-deep) / .5), 0 8px 18px -8px rgb(var(--state-deep) / .3); display: grid; place-items: center; transform-origin: 22px 140px; animation: p-drop 480ms var(--ease-land) both; }
  @keyframes p-drop { from { opacity: 0; transform: translateY(-72px) scale(.94, 1.06); } }
  .p-pin svg { width: 62px; height: 62px; }
  .p-pin path { stroke-dasharray: 30; stroke-dashoffset: 30; animation: draw 240ms var(--ease-out) 300ms forwards; }
  .p-title { margin: 0; font: 600 clamp(46px, 9vw, 76px)/.98 var(--sans); letter-spacing: -.048em; text-wrap: balance; animation: up 260ms var(--ease-out) 140ms both; }
  .p-lead { margin: 16px auto 0; max-width: 360px; font-size: 16px; color: var(--ink-2); text-wrap: pretty; overflow-wrap: anywhere; animation: up 260ms var(--ease-out) 190ms both; }
  .p-meta { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 10px 18px; margin-top: 30px; animation: up 260ms var(--ease-out) 290ms both; }
  .p-meta code { display: inline-flex; align-items: center; gap: 7px; font: 400 12px/1 var(--mono); color: var(--ink-3); }

  @media (prefers-reduced-motion: reduce) {
    .p-pin, .p-ground, .p-title, .p-lead, .p-meta, .cmd { animation: fade 200ms ease-out both !important; transform: none !important; }
    .p-ring { display: none; }
    .p-pin path { animation: none; stroke-dashoffset: 0; }
  }
</style>
</head>
<body>
<main class="p" data-state="${ok ? "ok" : "error"}">
  <div>
    <div class="p-stage" aria-hidden="true">
      <span class="p-ground"></span>
      <span class="p-ring"></span>
      <div class="p-pin"><svg viewBox="0 0 24 24" fill="none">${glyph}</svg></div>
    </div>
    <h1 class="p-title">${page.headline}</h1>
    <p class="p-lead">${lead}${ok ? "" : "<br>Run this in your terminal to try again:"}</p>
    ${ok ? "" : `<div class="cmd"><span aria-hidden="true">$</span><code>pindrop login</code></div>`}
    <div class="p-meta"><code><span class="live"></span>${meta}</code><span class="closes"><span class="kbd" id="mod">⌘</span><span class="kbd">W</span><span>closes this tab</span></span></div>
  </div>
</main>
<script>
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) document.getElementById("mod").textContent = "Ctrl";
</script>
</body>
</html>`;
}

function startCallbackServer(expectedState, timeoutMs = LOGIN_TIMEOUT_MS) {
  return new Promise((resolveStart, rejectStart) => {
    let settled = false;
    let resolveCode;
    let rejectCode;
    const waitForCode = new Promise((res, rej) => {
      resolveCode = res;
      rejectCode = rej;
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }
      const error = url.searchParams.get("error");
      const errorDesc = url.searchParams.get("error_description");
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");

      if (error) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackHtml("cancelled", { detail: errorDesc || error }));
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          server.close();
          rejectCode(new Error(errorDesc || `OAuth error: ${error}`));
        }
        return;
      }

      if (!code || state !== expectedState) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(callbackHtml("invalid"));
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(callbackHtml("connected", { port: req.socket.localPort }));
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        server.close();
        resolveCode(code);
      }
    });

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        server.close();
        rejectCode(new Error("Timed out waiting for browser sign-in (3 minutes)."));
      }
    }, timeoutMs);
    timer.unref?.();

    server.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        rejectStart(err);
        rejectCode(err);
      }
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        clearTimeout(timer);
        server.close();
        rejectStart(new Error("Could not bind local OAuth callback port."));
        return;
      }
      resolveStart({
        redirectUri: `http://127.0.0.1:${addr.port}/callback`,
        waitForCode,
        close() {
          clearTimeout(timer);
          server.close();
        },
      });
    });
  });
}

export async function loginWithBrowser({
  mcpUrl,
  openBrowser = true,
  timeoutMs = LOGIN_TIMEOUT_MS,
  onAuthorizeUrl,
  fetchImpl = fetch,
}) {
  const meta = await discoverOAuth(mcpUrl, fetchImpl);
  if (!meta.registrationEndpoint) {
    throw new Error("OAuth server does not support dynamic client registration.");
  }

  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  const callback = await startCallbackServer(state, timeoutMs);
  try {
    const regResp = await fetchWithRetry(
      meta.registrationEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "PinDrop CLI",
          redirect_uris: [callback.redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      },
      fetchImpl,
    );
    const regData = await regResp.json().catch(() => ({}));
    if (!regResp.ok || !regData.client_id) {
      throw new Error(
        regData.error_description ||
          regData.error ||
          `OAuth client registration failed (${regResp.status}).`,
      );
    }

    const params = new URLSearchParams({
      client_id: regData.client_id,
      redirect_uri: callback.redirectUri,
      response_type: "code",
      scope: meta.scopes,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: meta.resource,
    });
    const authUrl = `${meta.authorizationEndpoint}?${params.toString()}`;
    onAuthorizeUrl?.(authUrl);
    if (openBrowser) {
      openInBrowser(authUrl);
    }

    const code = await callback.waitForCode;
    const tokenResp = await fetchWithRetry(
      meta.tokenEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: regData.client_id,
          code,
          code_verifier: verifier,
          redirect_uri: callback.redirectUri,
          resource: meta.resource,
        }),
      },
      fetchImpl,
    );
    const tokenData = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description ||
          tokenData.error ||
          `OAuth token exchange failed (${tokenResp.status}).`,
      );
    }

    const expiresIn = Number(tokenData.expires_in) || 3600;
    const profile = {
      type: "oauth",
      mcpUrl,
      resource: meta.resource,
      tokenEndpoint: meta.tokenEndpoint,
      revocationEndpoint: meta.revocationEndpoint || null,
      clientId: regData.client_id,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || null,
      expiresAt: Date.now() + expiresIn * 1000,
      updatedAt: Date.now(),
    };
    saveProfile(mcpUrl, profile);
    return profile;
  } finally {
    callback.close();
  }
}

export async function refreshSavedToken(mcpUrl, profile, fetchImpl = fetch) {
  if (!profile || profile.type !== "oauth" || !profile.refreshToken || !profile.tokenEndpoint) {
    return null;
  }
  const resp = await fetchImpl(profile.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: profile.clientId,
      refresh_token: profile.refreshToken,
      resource: profile.resource || mcpUrl,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    return null;
  }
  const expiresIn = Number(data.expires_in) || 3600;
  const updated = {
    ...profile,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || profile.refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
    updatedAt: Date.now(),
  };
  saveProfile(mcpUrl, updated);
  return updated;
}

export function saveApiKeyProfile(mcpUrl, apiKey) {
  const profile = {
    type: "api_key",
    mcpUrl,
    apiKey: apiKey.trim(),
    updatedAt: Date.now(),
  };
  saveProfile(mcpUrl, profile);
  return profile;
}

export async function revokeAndLogout(mcpUrl, fetchImpl = fetch) {
  const profile = getSavedProfile(mcpUrl);
  if (
    profile?.type === "oauth" &&
    profile.revocationEndpoint &&
    profile.clientId &&
    (profile.refreshToken || profile.accessToken)
  ) {
    try {
      await fetchImpl(profile.revocationEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: profile.clientId,
          token: profile.refreshToken || profile.accessToken,
        }),
      });
    } catch {
      // Best-effort server revocation; always clear local credentials.
    }
  }
  return clearProfile(mcpUrl);
}

export async function loginWithPairing({
  mcpUrl,
  pairId,
  agentName = detectAgentName(),
  machineLabel = detectMachineLabel(),
  targetUrl,
  timeoutMs = LOGIN_TIMEOUT_MS,
  pollIntervalMs = PAIR_POLL_INTERVAL_MS,
  onWaiting,
  fetchImpl = fetch,
}) {
  if (!pairId || typeof pairId !== "string") return null;
  const cleanedPairId = pairId.trim();
  if (!/^pair_[a-f0-9]{16}$/.test(cleanedPairId)) return null;

  const base = pairBaseUrl(mcpUrl);
  const cliSecret = randomBytes(16).toString("hex");

  let connectResp;
  try {
    connectResp = await fetchWithRetry(
      `${base}/api/v1/pair/connect`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          pairId: cleanedPairId,
          cliSecret,
          agentName,
          ...(machineLabel ? { machineLabel } : {}),
          ...(targetUrl ? { targetUrl } : {}),
        }),
      },
      fetchImpl,
    );
  } catch {
    return null;
  }

  const connectData = await connectResp.json().catch(() => ({}));
  if (!connectResp.ok || !connectData.ok) {
    return null;
  }

  onWaiting?.({ pairId: cleanedPairId, agentName, machineLabel });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollIntervalMs));
    let pollResp;
    try {
      pollResp = await fetchImpl(`${base}/api/v1/pair/poll`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          pairId: cleanedPairId,
          cliSecret,
        }),
      });
    } catch {
      continue;
    }

    const pollData = await pollResp.json().catch(() => ({}));
    if (pollData.status === "approved" && typeof pollData.token === "string") {
      const profile = saveApiKeyProfile(mcpUrl, pollData.token);
      return {
        profile,
        token: pollData.token,
        cliSecret,
        ownerEmail: pollData.ownerEmail ?? null,
      };
    }
    if (pollData.status === "denied") {
      throw new Error("Connection was canceled in your browser tab.");
    }
    if (
      pollData.status === "expired" ||
      pollData.status === "not_found" ||
      pollData.status === "unauthorized" ||
      pollData.status === "already_claimed"
    ) {
      return null;
    }
  }

  return null;
}

export async function completePairing({
  mcpUrl,
  pairId,
  cliSecret,
  token,
  agentName = detectAgentName(),
  projectId,
  shareUrl,
  targetUrl,
  projectTitle,
  fetchImpl = fetch,
}) {
  if (!pairId || !projectId || !shareUrl) return false;
  const cleanedPairId = String(pairId).trim();
  if (!/^pair_[a-f0-9]{16}$/.test(cleanedPairId)) return false;

  const base = pairBaseUrl(mcpUrl);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    const resp = await fetchImpl(`${base}/api/v1/pair/complete`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        pairId: cleanedPairId,
        ...(cliSecret ? { cliSecret } : {}),
        agentName,
        projectId,
        shareUrl,
        ...(targetUrl ? { targetUrl } : {}),
        ...(projectTitle ? { projectTitle } : {}),
      }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function resolveBearerToken({
  mcpUrl,
  autoLogin = false,
  openBrowser = true,
  pairId,
  targetUrl,
  onPairingWaiting,
  onAuthorizeUrl,
  fetchImpl = fetch,
}) {
  const envKey = process.env.PINDROP_API_KEY?.trim();
  if (envKey) {
    return { token: envKey, source: "env", profile: null, cliSecret: null };
  }

  const saved = getSavedProfile(mcpUrl);
  if (saved?.type === "api_key" && saved.apiKey) {
    return { token: saved.apiKey, source: "api_key", profile: saved, cliSecret: null };
  }

  if (saved?.type === "oauth" && saved.accessToken) {
    const expired =
      typeof saved.expiresAt === "number" && Date.now() + EXPIRY_BUFFER_MS >= saved.expiresAt;
    if (!expired) {
      return { token: saved.accessToken, source: "oauth", profile: saved, cliSecret: null };
    }
    const refreshed = await refreshSavedToken(mcpUrl, saved, fetchImpl);
    if (refreshed?.accessToken) {
      return { token: refreshed.accessToken, source: "oauth", profile: refreshed, cliSecret: null };
    }
  }

  if (autoLogin) {
    if (pairId) {
      const paired = await loginWithPairing({
        mcpUrl,
        pairId,
        targetUrl,
        onWaiting: onPairingWaiting,
        fetchImpl,
      });
      if (paired?.token) {
        return {
          token: paired.token,
          source: "paired",
          profile: paired.profile,
          cliSecret: paired.cliSecret,
        };
      }
    }
    const loggedIn = await loginWithBrowser({
      mcpUrl,
      openBrowser,
      onAuthorizeUrl,
      fetchImpl,
    });
    return { token: loggedIn.accessToken, source: "oauth", profile: loggedIn, cliSecret: null };
  }

  return null;
}
