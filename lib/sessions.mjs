// Session-hantering delad mellan CLI och webbgränssnittet.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const SESSION_DIR = path.join(os.homedir(), ".chill", "sessions");

export async function loadSessions(limit = 20) {
  let files;
  try {
    files = await fs.readdir(SESSION_DIR);
  } catch {
    return [];
  }
  const sessions = [];
  for (const f of files.filter((f) => f.endsWith(".json")).sort().reverse().slice(0, limit)) {
    try {
      sessions.push(JSON.parse(await fs.readFile(path.join(SESSION_DIR, f), "utf8")));
    } catch {}
  }
  return sessions;
}

export async function findSession(prefix) {
  if (!prefix) return null;
  const sessions = await loadSessions(200);
  return sessions.find((s) => s.id === prefix) || sessions.find((s) => s.id.startsWith(prefix)) || null;
}
