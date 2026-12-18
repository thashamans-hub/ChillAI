// Skills: återanvändbara instruktionspaket (markdown) som laddas in i agentens kontext.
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

async function readDir(dir) {
  let files;
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files.filter((f) => f.toLowerCase().endsWith(".md")).sort()) {
    try {
      const content = await fs.readFile(path.join(dir, f), "utf8");
      out.push({ name: f.replace(/\.md$/i, ""), dir, content });
    } catch {}
  }
  return out;
}

/** Alla skills med status (för webb-UI:t). */
export async function listSkills({ cwd, disabled = [] } = {}) {
  const all = [];
  for (const dir of skillDirs(cwd)) {
    for (const s of await readDir(dir)) {
      all.push({
        name: s.name,
        source: dir.startsWith(os.homedir()) ? "global" : "projekt",
        enabled: !disabled.includes(s.name),
        chars: s.content.length,
      });
    }
  }
  return all;
}

/** Aktiva skills (för agentens kontext), begränsade till `limit` tecken totalt. */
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
