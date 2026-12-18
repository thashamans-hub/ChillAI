// Egna verktyg (plugins): .mjs-filer i ~/.chill/tools eller projektets .chill/tools.
// En plugin exporterar { name, description, run } eller en lista med sådana.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cache = new Map(); // dir -> { signature, tools }
const BUNDLED_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins");

/** Katalogen med plugins som följer med Chill AI (override med CHILL_BUNDLED_TOOLS_DIR). */
export function bundledToolsDir() {
  return process.env.CHILL_BUNDLED_TOOLS_DIR || BUNDLED_DIR;
}

export function toolDirs(cwd) {
  if (process.env.CHILL_TOOLS_DIRS) {
    return process.env.CHILL_TOOLS_DIRS.split(path.delimiter).filter(Boolean);
  }
  const dirs = [path.join(os.homedir(), ".chill", "tools")];
  if (cwd) dirs.push(path.join(cwd, ".chill", "tools"));
  // Inbyggda plugins ligger sist så att egna plugins med samma namn vinner.
  dirs.push(bundledToolsDir());
  return dirs;
}

async function loadDir(dir) {
  let names;
  try {
    names = (await fs.readdir(dir)).filter((f) => /\.(mjs|js)$/i.test(f)).sort();
  } catch {
    return new Map();
  }
  const stats = [];
  for (const f of names) {
    try {
      stats.push({ f, mtime: (await fs.stat(path.join(dir, f))).mtimeMs });
    } catch {}
  }
  const signature = stats.map((s) => `${s.f}:${s.mtime}`).join("|");
  const hit = cache.get(dir);
  if (hit && hit.signature === signature) return hit.tools;

  const tools = new Map();
  for (const { f, mtime } of stats) {
    const full = path.join(dir, f);
    try {
      const mod = await import(pathToFileURL(full).href + "?v=" + mtime);
      const def = mod.default || mod.tool || mod;
      const list = Array.isArray(def) ? def : [def];
      for (const t of list) {
        if (!t || !t.name || typeof t.run !== "function") continue;
        tools.set(String(t.name), { ...t, file: full });
      }
    } catch {}
  }
  cache.set(dir, { signature, tools });
  return tools;
}

/** Alla externa verktyg (namn -> definition) för en arbetskatalog. */
export async function loadExternalTools(cwd) {
  const all = new Map();
  for (const dir of toolDirs(cwd)) {
    for (const [name, tool] of await loadDir(dir)) {
      if (!all.has(name)) all.set(name, tool);
    }
  }
  return all;
}

export async function getExternalTool(cwd, name) {
  return (await loadExternalTools(cwd)).get(name) || null;
}
