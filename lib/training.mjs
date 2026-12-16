// Bygger ett finjusteringsdataset av sparade sessioner.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function defaultPaths() {
  const home = os.homedir();
  return {
    sessionsDir: path.join(home, ".chill", "sessions"),
    outFile: path.join(home, ".chill", "training", "dataset.jsonl"),
  };
}

/**
 * Läser alla sessioner och skriver ett JSONL-dataset med kompletta
 * konversationer (system/user/assistant/tool-resultat) redo för SFT.
 */
export async function exportDataset({ sessionsDir, outFile, minSamples = 100 } = {}) {
  const defaults = defaultPaths();
  sessionsDir = sessionsDir || defaults.sessionsDir;
  outFile = outFile || defaults.outFile;

  let files = [];
  try {
    files = (await fs.readdir(sessionsDir)).filter((f) => f.endsWith(".json"));
  } catch {}

  const samples = [];
  let skipped = 0;
  for (const f of files) {
    let s;
    try {
      s = JSON.parse(await fs.readFile(path.join(sessionsDir, f), "utf8"));
    } catch {
      skipped++;
      continue;
    }
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    const hasUser = msgs.some((m) => m.role === "user");
    const hasAssistant = msgs.some((m) => m.role === "assistant");
    if (!hasUser || !hasAssistant || s.incomplete) {
      skipped++;
      continue;
    }
    samples.push({ id: s.id, task: s.task, cwd: s.cwd, summary: s.summary, messages: msgs });
  }

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  const body = samples.map((x) => JSON.stringify(x)).join("\n") + (samples.length ? "\n" : "");
  await fs.writeFile(outFile, body, "utf8");

  return {
    total: files.length,
    samples: samples.length,
    skipped,
    outFile,
    minSamples,
    ready: samples.length >= minSamples,
  };
}
