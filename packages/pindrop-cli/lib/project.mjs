import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const REPO_CONFIG_FILENAME = ".pindrop.json";

export function readRepoProjectConfig(cwd = process.cwd()) {
  let dir = resolve(cwd);
  for (let depth = 0; depth < 25; depth += 1) {
    const file = join(dir, REPO_CONFIG_FILENAME);
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        const projectId =
          typeof parsed?.projectId === "string" && parsed.projectId.trim().length > 0
            ? parsed.projectId.trim()
            : null;
        if (projectId) {
          return {
            path: file,
            projectId,
            shareUrl:
              typeof parsed.shareUrl === "string" && parsed.shareUrl.trim().length > 0
                ? parsed.shareUrl.trim()
                : null,
            targetUrl:
              typeof parsed.targetUrl === "string" && parsed.targetUrl.trim().length > 0
                ? parsed.targetUrl.trim()
                : null,
          };
        }
      } catch {
        // Ignore malformed .pindrop.json and fall back to other project hints.
      }
      return null;
    }
    if (existsSync(join(dir, ".git"))) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function writeRepoProjectConfig(cwd, { projectId, shareUrl, targetUrl }) {
  if (!projectId || typeof projectId !== "string" || !projectId.trim()) {
    throw new Error("projectId is required to write .pindrop.json.");
  }
  const file = join(resolve(cwd), REPO_CONFIG_FILENAME);
  const payload = {
    projectId: projectId.trim(),
    ...(shareUrl ? { shareUrl } : {}),
    ...(targetUrl ? { targetUrl } : {}),
  };
  writeFileSync(file, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return { path: file, ...payload };
}

const IGNORED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "example.com",
  "www.example.com",
  "your-domain.com",
  "yourdomain.com",
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "npmjs.com",
  "www.npmjs.com",
  "vercel.com",
]);

function normalizeCandidateUrl(raw) {
  if (!raw || typeof raw !== "string") return null;
  let value = raw.trim().replace(/^["'`]+|["'`.,;)>]+$/g, "");
  if (!value || value.includes("${") || value.includes("<") || value.includes(" ")) {
    return null;
  }
  if (!/^https?:\/\//i.test(value)) {
    if (!/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(value)) return null;
    value = `https://${value}`;
  }
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    if (
      IGNORED_HOSTS.has(host) ||
      host.endsWith(".local") ||
      host.endsWith(".localhost") ||
      host.endsWith(".example") ||
      host.endsWith(".test")
    ) {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export function inferProjectHint(cwd = process.cwd()) {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
    if (remote) return remote;
  } catch {
    // Not a git repo or no origin remote.
  }

  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (typeof pkg.name === "string" && pkg.name.trim()) {
        return pkg.name.trim();
      }
    } catch {
      // Ignore invalid package.json.
    }
  }

  return basename(cwd);
}

export function inferSiteUrl(cwd = process.cwd()) {
  // 1. CNAME (GitHub Pages / Cloudflare / static hosts)
  for (const rel of ["CNAME", "public/CNAME"]) {
    const file = join(cwd, rel);
    if (!existsSync(file)) continue;
    const firstLine = readFileSync(file, "utf8").split(/\r?\n/)[0];
    const url = normalizeCandidateUrl(firstLine);
    if (url) return { url, source: rel };
  }

  // 2. package.json homepage
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      const url = normalizeCandidateUrl(pkg.homepage);
      if (url) return { url, source: "package.json" };
    } catch {
      // Ignore invalid JSON.
    }
  }

  // 3. Public site URL env vars in .env* (strictly allowlisted public keys only)
  const PUBLIC_URL_KEYS = new Set([
    "NEXT_PUBLIC_SITE_URL",
    "SITE_URL",
    "PUBLIC_SITE_URL",
    "VITE_SITE_URL",
    "ASTRO_SITE",
    "NUXT_PUBLIC_SITE_URL",
  ]);
  for (const rel of [".env.production", ".env.local", ".env"]) {
    const file = join(cwd, rel);
    if (!existsSync(file)) continue;
    try {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      for (const line of lines) {
        const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+)\s*$/);
        if (!match || !PUBLIC_URL_KEYS.has(match[1])) continue;
        const url = normalizeCandidateUrl(match[2]);
        if (url) return { url, source: `${rel} (${match[1]})` };
      }
    } catch {
      // Ignore unreadable env files.
    }
  }

  // 4. Astro / Next config `site:` or `SITE_URL`
  for (const rel of [
    "astro.config.mjs",
    "astro.config.ts",
    "astro.config.js",
    "src/lib/seo.ts",
    "lib/seo.ts",
  ]) {
    const file = join(cwd, rel);
    if (!existsSync(file)) continue;
    try {
      const content = readFileSync(file, "utf8");
      const match = content.match(
        /(?:site\s*:|SITE_URL\s*=)\s*["'`](https?:\/\/[^"'`\s]+)["'`]/,
      );
      if (match) {
        const url = normalizeCandidateUrl(match[1]);
        if (url) return { url, source: rel };
      }
    } catch {
      // Ignore read errors.
    }
  }

  return null;
}
