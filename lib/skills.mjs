// Skills: återanvändbara instruktionspaket (markdown) som laddas in i agentens kontext.
// Följer agentskills.io-standarden: en mapp per skill med en SKILL.md (frontmatter + brödtext).
// En enkel .md-fil direkt i skills-mappen stöds också.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Kataloger som genomsöks: globala först, sedan projektets. */
export function skillDirs(cwd) {
  if (process.env.CHILL_SKILLS_DIRS) {
    return process.env.CHILL_SKILLS_DIRS.split(path.delimiter).filter(Boolean);
  }
  const dirs = [path.join(os.homedir(), ".chill", "skills")];
  if (cwd) dirs.push(path.join(cwd, ".chill", "skills"));
  return dirs;
}

export function slugifySkill(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[åä]/g, "a")
    .replace(/ö/g, "o")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "skill";
}

/** Tolkar frontmatter (name/description) i en SKILL.md. */
export function parseSkillFile(text, fallbackName) {
  const raw = String(text || "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  let name = fallbackName;
  let description = "";
  let body = raw;
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([a-zA-Z_]+):\s*(.*)$/.exec(line.trim());
      if (!kv) continue;
      if (kv[1] === "name") name = kv[2].trim().replace(/^["']|["']$/g, "");
      if (kv[1] === "description") description = kv[2].trim().replace(/^["']|["']$/g, "");
    }
    body = raw.slice(m[0].length);
  }
  return { name: (name || fallbackName || "skill").trim(), description, body: body.trim() };
}

async function readDir(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (ent.isDirectory()) {
      // Standardformat: <skill>/SKILL.md
      try {
        const content = await fs.readFile(path.join(dir, ent.name, "SKILL.md"), "utf8");
        const parsed = parseSkillFile(content, ent.name);
        out.push({ name: parsed.name, dir, content, description: parsed.description });
      } catch {}
      continue;
    }
    if (!ent.name.toLowerCase().endsWith(".md")) continue;
    if (ent.name === "README.md") continue;
    try {
      const content = await fs.readFile(path.join(dir, ent.name), "utf8");
      const parsed = parseSkillFile(content, ent.name.replace(/\.md$/i, ""));
      out.push({ name: parsed.name, dir, content, description: parsed.description });
    } catch {}
  }
  return out;
}

/** Alla skills med status (för webb-UI:t och CLI:t). */
export async function listSkills({ cwd, disabled = [] } = {}) {
  const globalDir = path.join(os.homedir(), ".chill");
  const projectDir = cwd ? path.resolve(cwd) : "";
  const sourceFor = (dir) => {
    const abs = path.resolve(dir);
    if (abs === globalDir || abs.startsWith(globalDir + path.sep)) return "global";
    if (projectDir && (abs === projectDir || abs.startsWith(projectDir + path.sep))) return "projekt";
    return "global";
  };
  const all = [];
  for (const dir of skillDirs(cwd)) {
    for (const s of await readDir(dir)) {
      all.push({
        name: s.name,
        description: s.description || "",
        source: sourceFor(dir),
        enabled: !disabled.includes(s.name),
        chars: s.content.length,
      });
    }
  }
  return all;
}

/** Aktiva skills (för agentens kontext), begränsade till `maxChars` tecken totalt. */
export async function loadSkills({ cwd, disabled = [], maxChars = 8000 } = {}) {
  const active = [];
  let used = 0;
  for (const dir of skillDirs(cwd)) {
    for (const s of await readDir(dir)) {
      if (disabled.includes(s.name)) continue;
      const room = maxChars - used;
      if (room <= 200) return active;
      const content = s.content.slice(0, room).trim();
      if (!content) continue;
      active.push({ name: s.name, content });
      used += content.length;
    }
  }
  return active;
}

/** Formaterar skills till en text som kan läggas i agentens kontext. */
export function formatSkills(skills) {
  if (!skills.length) return "";
  return skills.map((s) => `### SKILL: ${s.name}\n${s.content}`).join("\n\n");
}

/**
 * Sparar en skill i SKILL.md-format. scope "global" → ~/.chill/skills, "projekt" → <cwd>/.chill/skills.
 * Skriver över en befintlig skill med samma slug.
 */
export async function saveSkill({ name, description = "", body, scope = "global", cwd } = {}) {
  const slug = slugifySkill(name);
  const base = scope === "projekt" && cwd ? path.join(cwd, ".chill", "skills") : path.join(os.homedir(), ".chill", "skills");
  const dir = path.join(base, slug);
  await fs.mkdir(dir, { recursive: true });
  const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();
  const cleanBody = String(body || "").trim();
  const text = [
    "---",
    `name: ${slug}`,
    `description: ${oneLine(description).slice(0, 240) || oneLine(cleanBody.split(/\r?\n/)[0] || slug).slice(0, 160)}`,
    "---",
    "",
    cleanBody,
    "",
  ].join("\n");
  const file = path.join(dir, "SKILL.md");
  await fs.writeFile(file, text, "utf8");
  return { file, dir, slug };
}

/** Installerar en skill från en URL som pekar på en SKILL.md (eller en rå markdown-fil). */
export async function installSkillFromUrl(url, { scope = "global", cwd, timeoutMs = 20000 } = {}) {
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u)) throw new Error("Ange en http(s)-URL till en SKILL.md.");
  const res = await fetch(u, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  if (!res.ok) throw new Error(`Nedladdning misslyckades: HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trim()) throw new Error("Filen var tom.");
  const fallback = (u.split("/").filter(Boolean).pop() || "skill").replace(/\.md$/i, "");
  const parsed = parseSkillFile(text, fallback);
  const saved = await saveSkill({
    name: parsed.name !== "SKILL" ? parsed.name : fallback,
    description: parsed.description,
    body: parsed.body,
    scope,
    cwd,
  });
  return { ...saved, name: parsed.name, description: parsed.description };
}
