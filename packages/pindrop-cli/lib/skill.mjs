import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_SOURCE_PATH = fileURLToPath(new URL("../skill/SKILL.md", import.meta.url));
const MANAGED_SKILL_MARKER = /<!--\s*pindrop-skill-managed:\s*[^\s>]+\s*-->/;
// Unmodified SHA-256 digests of earlier bundled SKILL.md releases (v0.1.0-v0.1.5)
// that predate the managed marker, so re-running `pindrop init` / `skill install`
// upgrades them cleanly without clobbering user-edited skills.
const KNOWN_BUNDLED_SKILL_HASHES = new Set([
  "c985698acaf0efb14f28d1c1f3766a429bfac0c74a1067435282691970cd57e1",
]);

function isManagedBundledSkill(content) {
  if (MANAGED_SKILL_MARKER.test(content)) return true;
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  return KNOWN_BUNDLED_SKILL_HASHES.has(digest);
}

export function readBundledSkill() {
  return readFileSync(SKILL_SOURCE_PATH, "utf8");
}

export function resolveSkillTargets({
  scope = "global",
  cwd = process.cwd(),
  home = homedir(),
  agent,
}) {
  if (scope === "local" || scope === "project") {
    const targets = [];
    if (!agent || agent === "claude-code" || agent === "claude") {
      targets.push({ label: "Claude Code (project)", path: join(cwd, ".claude", "skills", "pindrop", "SKILL.md") });
    }
    if (!agent || agent === "agents" || agent === "codex" || agent === "cursor" || agent === "antigravity") {
      targets.push({ label: "Agents (project)", path: join(cwd, ".agents", "skills", "pindrop", "SKILL.md") });
    }
    return targets;
  }

  const targets = [];
  const claudeDir = join(home, ".claude");
  const agentsDir = join(home, ".agents");
  const codexDir = join(home, ".codex");
  const cursorDir = join(home, ".cursor");
  const geminiDir = join(home, ".gemini");

  if (agent === "claude-code" || agent === "claude") {
    targets.push({ label: "Claude Code", path: join(claudeDir, "skills", "pindrop", "SKILL.md") });
    return targets;
  }
  if (agent === "codex") {
    targets.push({ label: "Codex", path: join(codexDir, "skills", "pindrop", "SKILL.md") });
    return targets;
  }
  if (agent === "cursor") {
    targets.push({ label: "Cursor", path: join(cursorDir, "skills", "pindrop", "SKILL.md") });
    return targets;
  }
  if (agent === "gemini") {
    targets.push({ label: "Gemini CLI", path: join(geminiDir, "skills", "pindrop", "SKILL.md") });
    return targets;
  }
  if (agent === "agents") {
    targets.push({ label: "Shared agents", path: join(agentsDir, "skills", "pindrop", "SKILL.md") });
    return targets;
  }

  // Global auto-detect: install to detected agent homes, always including ~/.agents/skills.
  if (existsSync(claudeDir)) {
    targets.push({ label: "Claude Code", path: join(claudeDir, "skills", "pindrop", "SKILL.md") });
  }
  if (existsSync(codexDir)) {
    targets.push({ label: "Codex", path: join(codexDir, "skills", "pindrop", "SKILL.md") });
  }
  if (existsSync(cursorDir)) {
    targets.push({ label: "Cursor", path: join(cursorDir, "skills", "pindrop", "SKILL.md") });
  }
  if (existsSync(geminiDir)) {
    targets.push({ label: "Gemini CLI", path: join(geminiDir, "skills", "pindrop", "SKILL.md") });
  }
  targets.push({ label: "Shared agents", path: join(agentsDir, "skills", "pindrop", "SKILL.md") });
  return targets;
}

export function installSkillFiles({
  scope = "global",
  cwd = process.cwd(),
  home = homedir(),
  agent,
  force = false,
}) {
  const content = readBundledSkill();
  const targets = resolveSkillTargets({ scope, cwd, home, agent });
  const results = [];

  for (const target of targets) {
    let wasManagedUpdate = false;
    if (existsSync(target.path)) {
      const existing = readFileSync(target.path, "utf8");
      if (existing === content) {
        results.push({ ...target, status: "unchanged" });
        continue;
      }
      if (!force && !isManagedBundledSkill(existing)) {
        results.push({ ...target, status: "skipped_modified" });
        continue;
      }
      wasManagedUpdate = !force && isManagedBundledSkill(existing);
    }
    mkdirSync(dirname(target.path), { recursive: true });
    writeFileSync(target.path, content, "utf8");
    results.push({ ...target, status: wasManagedUpdate ? "updated" : "installed" });
  }

  return results;
}
