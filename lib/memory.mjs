// Persistent memory: globalt minne (~/.chill/memory.md) + projektminne (CHILL.md).
// Läses in i varje uppgift så agenten minns inställningar, projekt och miljö mellan sessioner.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function globalMemoryFile() {
  return process.env.CHILL_MEMORY_FILE || path.join(os.homedir(), ".chill", "memory.md");
}

export function projectMemoryFile(cwd) {
  return path.join(cwd || process.cwd(), "CHILL.md");
}

async function readSlice(file, maxChars) {
  try {
    const text = await fs.readFile(file, "utf8");
    const trimmed = text.trim();
    if (!trimmed) return "";
    return trimmed.length > maxChars ? trimmed.slice(0, maxChars) + "…" : trimmed;
  } catch {
    return "";
  }
}

/**
 * Allt minne som ska med i en körning: globalt först, sedan projektets CHILL.md.
 * `maxChars` gäller per fil.
 */
export async function readMemory(cwd, maxChars = 4000) {
  const parts = [];
  const global = await readSlice(globalMemoryFile(), maxChars);
  if (global) parts.push(`GLOBAL MEMORY (${globalMemoryFile()}) – facts about the user and computer:\n${global}`);
  const project = await readSlice(projectMemoryFile(cwd), maxChars);
  if (project) parts.push(`PROJECT MEMORY (CHILL.md):\n${project}`);
  return parts.join("\n\n");
}

/**
 * Lägger till en anteckning i minnet. scope "project" → CHILL.md, "global" → ~/.chill/memory.md.
 * Dubbletter (samma normaliserade text) hoppas över.
 */
export async function appendMemory(note, { cwd, scope = "project", date = new Date() } = {}) {
  const text = String(note ?? "").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("Tom anteckning.");
  const file = scope === "global" ? globalMemoryFile() : projectMemoryFile(cwd);
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing = "";
  try {
    existing = await fs.readFile(file, "utf8");
  } catch {}
  const norm = (s) => s.toLowerCase().replace(/^-\s*(?:\d{4}-\d{2}-\d{2}:\s*)?/, "").replace(/\s+/g, " ").trim();
  const key = norm(text);
  const dup = existing
    .split(/\r?\n/)
    .some((line) => line.trim().startsWith("- ") && norm(line) === key);
  if (dup) return { file, saved: false };
  const stamp = date.toISOString().slice(0, 10);
  const next = existing.trimEnd() + (existing.trim() ? "\n" : "") + `- ${stamp}: ${text}\n`;
  await fs.writeFile(file, next, "utf8");
  return { file, saved: true };
}

/** Kort sammanfattning för CLI:t: antal rader och filstorlek. */
export async function memoryStats(cwd) {
  const rows = [];
  for (const [scope, file] of [["global", globalMemoryFile()], ["projekt", projectMemoryFile(cwd)]]) {
    try {
      const stat = await fs.stat(file);
      const text = await fs.readFile(file, "utf8");
      const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith("- ")).length;
      rows.push({ scope, file, lines, bytes: stat.size });
    } catch {
      rows.push({ scope, file, lines: 0, bytes: 0 });
    }
  }
  return rows;
}
