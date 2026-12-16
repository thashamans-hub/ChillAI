// Maskinkarta: vad som finns på datorn (diskar, verktyg, modeller, emulatorer).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listModels, ollamaBase } from "./ollama.mjs";
import { runCommand } from "./tools.mjs";

export function envMapFile() {
  return path.join(os.homedir(), ".chill", "environment.md");
}

export async function buildEnvMap(config = {}) {
  const lines = [];
  lines.push("# Maskinkarta för Chill AI");
  lines.push(`Uppdaterad: ${new Date().toISOString().slice(0, 16).replace("T", " ")}`);
  lines.push("Kontrollera detta innan du laddar ner eller installerar något.");
  lines.push("");
  lines.push("## System");
  lines.push(`- OS: ${os.platform()} ${os.release()} (${process.arch})`);
  lines.push(`- Användare: ${os.userInfo().username} · Hem: ${os.homedir()}`);
  lines.push(`- Node: ${process.version}`);
  lines.push(`- Skrivbord: ${path.join(os.homedir(), "Desktop")}`);

  const drives = await runCommand(
    `Get-PSDrive -PSProvider FileSystem | ForEach-Object { "{0}: {1:n1} GB ledigt" -f $_.Name, ($_.Free/1GB) }`,
    { timeoutMs: 15000 }
  );
  if (drives.code === 0 && drives.out.trim()) {
    lines.push("", "## Diskar");
    for (const l of drives.out.trim().split(/\r?\n/)) lines.push(`- ${l.trim()}`);
  }

  for (const letter of ["C:", "I:"]) {
    const ls = await runCommand(
      `Get-ChildItem '${letter}\\' -Directory -ErrorAction SilentlyContinue | Select-Object -First 40 -ExpandProperty Name`,
      { timeoutMs: 15000 }
    );
    if (ls.code === 0 && ls.out.trim()) {
      lines.push("", `## ${letter}\\ (toppmappar)`);
      for (const n of ls.out.trim().split(/\r?\n/)) lines.push(`- ${letter}\\${n.trim()}`);
    }
  }

  lines.push("", "## Verktyg i PATH");
  for (const tool of ["node", "git", "py", "pip", "ollama", "7z", "ffmpeg"]) {
    const w = await runCommand(`(Get-Command ${tool} -ErrorAction SilentlyContinue | Select-Object -First 1).Source`, {
      timeoutMs: 10000,
    });
    lines.push(`- ${tool}: ${w.out.trim() || "saknas"}`);
  }

  const py = await runCommand("py -0p", { timeoutMs: 15000 });
  if (py.code === 0 && py.out.trim()) {
    lines.push("- Python-versioner:");
    for (const l of py.out.trim().split(/\r?\n/)) lines.push(`  ${l.trim()}`);
  }

  try {
    const models = await listModels(ollamaBase(config));
    lines.push("", `## Ollama (${ollamaBase(config)})`);
    for (const m of models) lines.push(`- ${m.name}`);
  } catch {
    lines.push("", "## Ollama", `- svarar inte på ${ollamaBase(config)}`);
  }

  // Kända emulatorer/verktyg som inte ligger i PATH.
  const candidates = [
    "C:\\Program Files\\WinUAE\\winuae64.exe",
    "C:\\Program Files\\WinUAE\\WinUAE.exe",
    "I:\\GODS\\hatari\\hatari-2.5.0_windows64\\hatari.exe",
  ];
  const found = [];
  for (const c of candidates) {
    try {
      await fs.access(c);
      found.push(c);
    } catch {}
  }
  if (found.length) {
    lines.push("", "## Kända emulatorer/verktyg");
    for (const f of found) lines.push(`- ${f}`);
  }
  return lines.join("\n") + "\n";
}

export async function writeEnvMap(config = {}) {
  const text = await buildEnvMap(config);
  const file = envMapFile();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, "utf8");
  return { file, text };
}

export async function loadEnvMap(limit = 3000) {
  try {
    return (await fs.readFile(envMapFile(), "utf8")).slice(0, limit);
  } catch {
    return "";
  }
}
