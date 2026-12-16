// Bestående lärdomar som Chill AI drar av misslyckade körningar.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function lessonsFile() {
  return path.join(os.homedir(), ".chill", "lessons.md");
}

export async function loadLessons(limit = 30) {
  try {
    const text = await fs.readFile(lessonsFile(), "utf8");
    const bullets = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- "));
    return bullets.slice(-limit);
  } catch {
    return [];
  }
}

/** Lägger till nya lärdomar utan dubbletter. Returnerar antalet som sparades. */
export async function addLessons(newOnes) {
  const existing = await loadLessons(1000);
  const norm = (s) => s.toLowerCase().replace(/^-\s*/, "").replace(/\s+/g, " ").trim();
  const seen = new Set(existing.map(norm));
  const toAdd = [];
  for (const raw of newOnes) {
    const line = String(raw).trim().replace(/^\d+[.)]\s*/, "");
    if (!line) continue;
    const bullet = line.startsWith("- ") ? line : `- ${line}`;
    const key = norm(bullet);
    if (key.length < 10 || seen.has(key)) continue;
    seen.add(key);
    toAdd.push(bullet);
  }
  if (!toAdd.length) return 0;
  await fs.mkdir(path.dirname(lessonsFile()), { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  await fs.appendFile(lessonsFile(), `\n<!-- ${stamp} -->\n${toAdd.join("\n")}\n`, "utf8");
  return toAdd.length;
}
