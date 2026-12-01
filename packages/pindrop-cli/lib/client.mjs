import {
  detectAgentName,
  fetchWithRetry,
  refreshSavedToken,
  resolveBearerToken,
} from "./auth.mjs";

export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

async function postMcp(mcpUrl, token, toolName, args, fetchImpl = fetch) {
  const agentName = detectAgentName();
  const response = await fetchWithRetry(
    mcpUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "User-Agent": "pindrop-cli/0.1.6",
        "X-PinDrop-Agent": agentName,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: toolName,
          arguments: args ?? {},
        },
      }),
    },
    fetchImpl,
  );
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { status: response.status, payload, rawText: text };
}

function classifyToolFailure(message) {
  if (/not found|unknown pin|no project|does not exist/i.test(message)) return 3;
  if (/unauthorized|expired|disconnected|connect your pindrop account/i.test(message)) return 2;
  return 1;
}

export async function callPinDropTool({
  mcpUrl,
  toolName,
  args = {},
  autoLogin = false,
  openBrowser = true,
  pairId,
  targetUrl,
  onPairingWaiting,
  onAuthorizeUrl,
  fetchImpl = fetch,
}) {
  let auth = await resolveBearerToken({
    mcpUrl,
    autoLogin,
    openBrowser,
    pairId,
    targetUrl,
    onPairingWaiting,
    onAuthorizeUrl,
    fetchImpl,
  });
  if (!auth) {
    throw new CliError(
      "Not signed in to PinDrop. Run `pindrop login` (or set PINDROP_API_KEY).",
      2,
    );
  }

  let activeToken = auth.token;
  let res = await postMcp(mcpUrl, activeToken, toolName, args, fetchImpl);

  if (res.status === 401 && auth.source === "oauth" && auth.profile) {
    const refreshed = await refreshSavedToken(mcpUrl, auth.profile, fetchImpl);
    if (refreshed?.accessToken) {
      activeToken = refreshed.accessToken;
      res = await postMcp(mcpUrl, activeToken, toolName, args, fetchImpl);
    }
  }

  if (res.status === 401) {
    if (autoLogin && auth.source !== "env") {
      const fresh = await resolveBearerToken({
        mcpUrl,
        autoLogin: true,
        openBrowser,
        pairId,
        targetUrl,
        onPairingWaiting,
        onAuthorizeUrl,
        fetchImpl,
      });
      if (fresh?.token && fresh.token !== activeToken) {
        auth = fresh;
        activeToken = fresh.token;
        res = await postMcp(mcpUrl, activeToken, toolName, args, fetchImpl);
      }
    }
  }

  if (res.status === 401) {
    throw new CliError(
      "PinDrop session expired or disconnected. Run `pindrop login` to reconnect.",
      2,
    );
  }

  if (res.status >= 400) {
    const msg =
      res.payload?.error?.message ||
      res.payload?.error ||
      `PinDrop request failed (${res.status}).`;
    throw new CliError(String(msg), res.status === 404 ? 3 : 1);
  }

  if (res.payload?.error) {
    const msg = res.payload.error.message || "PinDrop tool error.";
    throw new CliError(msg, classifyToolFailure(msg));
  }

  const result = res.payload?.result;
  if (!result || typeof result !== "object") {
    throw new CliError("Unexpected response from PinDrop server.", 1);
  }

  const textBlocks = Array.isArray(result.content)
    ? result.content
        .filter((item) => item && item.type === "text" && typeof item.text === "string")
        .map((item) => item.text)
    : [];

  if (result.isError) {
    const msg = textBlocks.join("\n").trim() || "PinDrop returned an error.";
    throw new CliError(msg, classifyToolFailure(msg));
  }

  return {
    structured: result.structuredContent ?? null,
    text: textBlocks.join("\n").trim(),
    content: Array.isArray(result.content) ? result.content : [],
    authToken: activeToken,
    cliSecret: auth.cliSecret ?? null,
  };
}

export async function callSandboxApi({
  mcpUrl,
  method,
  path,
  claimCode,
  body,
  fetchImpl = fetch,
}) {
  const base = mcpUrl.replace(/\/mcp$/, "").replace(/\/+$/, "");
  const response = await fetchWithRetry(
    `${base}${path}`,
    {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Sandbox ${claimCode}`,
        "User-Agent": "pindrop-cli/0.1.6",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
    fetchImpl,
  );
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const msg =
      payload?.error?.message ||
      payload?.error ||
      `PinDrop sandbox request failed (${response.status}).`;
    throw new CliError(
      String(msg),
      response.status === 401 ? 2 : response.status === 404 ? 3 : 1,
    );
  }
  return payload;
}
