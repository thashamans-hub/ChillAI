// Checkpoints: återställningspunkter före varje körning + ångra.
// Git-repo: patch för spårade filer + kopior av otrackade filer.
// Icke-git: kopia av katalogen (utan tunga mappar som node_modules).
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "__pycache__", ".cache"]);
const KEEP = 20;

export function checkpointsRoot() {
  return process.env.CHILL_CHECKPOINT_DIR || path.join(os.homedir(), ".chill", "checkpoints");
}

function run(cmd, args, { cwd, timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: String(e.message || e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

async function gitRoot(cwd) {
  const r = await run("git", ["rev-parse", "--show-toplevel"], { cwd, timeoutMs: 10000 });
  return r.code === 0 ? r.out.trim() : null;
}

function inside(base, rel) {
  const full = path.resolve(base, rel);
  const b = path.resolve(base);
  if (full !== b && !full.startsWith(b + path.sep)) throw new Error(`Otillåten sökväg: ${rel}`);
  return full;
}

/** Git-status som absoluta sökvägar + repo-relativa. Hanterar mellanslag via -z. */
async function gitStatus(cwd, root) {
  const r = await run("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd, timeoutMs: 20000 });
  if (r.code !== 0) return [];
  const parts = r.out.split("\0");
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i];
    if (item.length < 4) continue;
    const xy = item.slice(0, 2);
    const p = item.slice(3);
    if (/[RC]/.test(xy)) i++; // hoppa över ursprunglig sökväg vid rename/copy
    const abs = path.resolve(cwd, p);
    entries.push({ xy, abs, relFromCwd: path.relative(cwd, abs), relFromRoot: path.relative(root, abs), untracked: xy === "??" });
  }
  return entries;
}

async function walkFiles(root, base = root, out = []) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      await walkFiles(path.join(root, e.name), base, out);
    } else if (e.isFile()) {
      out.push(path.relative(base, path.join(root, e.name)));
    }
  }
  return out;
}

function newId() {
  return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "-" + Math.random().toString(36).slice(2, 6);
}

/** Skapar en återställningspunkt. Returnerar manifestet (utan stora fält). */
export async function createCheckpoint({ cwd, label = "" }) {
  const id = newId();
  const dir = path.join(checkpointsRoot(), id);
  const filesDir = path.join(dir, "files");
  await fs.mkdir(filesDir, { recursive: true });
  const root = await gitRoot(cwd);
  const manifest = {
    id,
    ts: new Date().toISOString(),
    cwd: path.resolve(cwd),
    label: String(label).slice(0, 200),
    mode: root ? "git" : "copy",
    gitRoot: root || null,
    untracked: [],
    patchBytes: 0,
    fileCount: 0,
  };

  if (root) {
    const status = await gitStatus(cwd, root);
    const untracked = status.filter((e) => e.untracked).map((e) => e.relFromCwd);
    const dirtyTracked = status.filter((e) => !e.untracked).map((e) => e.relFromCwd);
    manifest.untracked = untracked;
    manifest.dirtyTracked = dirtyTracked;
    manifest.baselineDeleted = [];
    for (const p of [...untracked, ...dirtyTracked]) {
      try {
        const src = inside(cwd, p);
        const dest = inside(filesDir, p);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(src, dest);
      } catch {
        if (dirtyTracked.includes(p)) manifest.baselineDeleted.push(p);
      }
    }
  } else {
    const files = await walkFiles(cwd);
    manifest.fileCount = files.length;
    const cpRoot = path.resolve(checkpointsRoot());
    await fs.cp(cwd, filesDir, {
      recursive: true,
      filter: (src) => {
        const full = path.resolve(src);
        if (full === cpRoot || full.startsWith(cpRoot + path.sep)) return false;
        const name = path.basename(src);
        return src === cwd || !SKIP_DIRS.has(name);
      },
    });
  }

  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  await pruneCheckpoints(KEEP);
  return publicManifest(manifest);
}

function publicManifest(m) {
  return {
    id: m.id,
    ts: m.ts,
    cwd: m.cwd,
    label: m.label,
    mode: m.mode,
    untracked: m.untracked?.length || 0,
    dirtyTracked: m.dirtyTracked?.length || 0,
    fileCount: m.fileCount || 0,
  };
}

async function readManifest(id) {
  if (!/^[a-z0-9-]+$/i.test(String(id || ""))) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(checkpointsRoot(), id, "manifest.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Lista återställningspunkter, senaste först. */
export async function listCheckpoints(limit = KEEP) {
  let names = [];
  try {
    names = (await fs.readdir(checkpointsRoot())).filter((n) => !n.startsWith("."));
  } catch {
    return [];
  }
  const items = [];
  for (const name of names) {
    const m = await readManifest(name);
    if (m) items.push(publicManifest(m));
  }
  items.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  return items.slice(0, limit);
}

async function pruneCheckpoints(keep = KEEP) {
  let names = [];
  try {
    names = (await fs.readdir(checkpointsRoot())).filter((n) => !n.startsWith("."));
  } catch {
    return;
  }
  const items = [];
  for (const name of names) {
    const m = await readManifest(name);
    if (m) items.push(m);
  }
  items.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  for (const old of items.slice(keep)) {
    await fs.rm(path.join(checkpointsRoot(), old.id), { recursive: true, force: true }).catch(() => {});
  }
}

/** Återställer en checkpoint. Returnerar en kort rapport. */
export async function undoCheckpoint(id) {
  const m = await readManifest(id);
  if (!m) throw new Error(`Hittade ingen checkpoint "${id}".`);
  const dir = path.join(checkpointsRoot(), m.id);
  const filesDir = path.join(dir, "files");
  const report = [];

  if (m.mode === "git" && m.gitRoot) {
    const baselineUntracked = new Set(m.untracked || []);
    const baselineTracked = new Set(m.dirtyTracked || []);
    const baselineDeleted = new Set(m.baselineDeleted || []);
    const status = await gitStatus(m.cwd, m.gitRoot);

    // 1) Nya otrackade filer (fanns inte vid checkpointen) tas bort.
    let removed = 0;
    for (const e of status) {
      if (!e.untracked || baselineUntracked.has(e.relFromCwd)) continue;
      try {
        await fs.rm(e.abs, { force: true });
        removed++;
      } catch {}
    }
    // 2) Spårade filer som var rena vid checkpointen (eller saknades) återställs från HEAD.
    let restoredTracked = 0;
    for (const e of status) {
      if (e.untracked || baselineTracked.has(e.relFromCwd)) continue;
      const r = await run("git", ["checkout", "HEAD", "--", e.relFromRoot], { cwd: m.gitRoot, timeoutMs: 30000 });
      if (r.code === 0) {
        restoredTracked++;
      } else {
        // Nygit-addade filer finns inte i HEAD: ta bort dem.
        await run("git", ["rm", "--cached", "--ignore-unmatch", "--", e.relFromRoot], { cwd: m.gitRoot, timeoutMs: 30000 });
        await fs.rm(e.abs, { force: true }).catch(() => {});
      }
    }
    // 3) Alla filer som redan var ändrade/otrackade vid checkpointen läggs tillbaka.
    let restored = 0;
    for (const rel of [...baselineTracked, ...baselineUntracked]) {
      if (baselineDeleted.has(rel)) continue;
      try {
        const src = inside(filesDir, rel);
        const dest = inside(m.cwd, rel);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.copyFile(src, dest);
        restored++;
      } catch {}
    }
    // 4) Filer som saknades redan vid checkpointen tas bort igen.
    for (const rel of baselineDeleted) {
      await fs.rm(inside(m.cwd, rel), { force: true }).catch(() => {});
    }
    report.push(`borttagna nya filer: ${removed}`, `återställda från HEAD: ${restoredTracked}`, `återställda från checkpoint: ${restored}`);
  } else {
    // Kopia-läge: ta bort filer som inte fanns i snapshotet, kopiera tillbaka allt.
    const snapFiles = new Set(await walkFiles(filesDir));
    const nowFiles = await walkFiles(m.cwd);
    let removed = 0;
    for (const rel of nowFiles) {
      if (!snapFiles.has(rel)) {
        try {
          await fs.rm(inside(m.cwd, rel), { force: true });
          removed++;
        } catch {}
      }
    }
    await fs.cp(filesDir, m.cwd, { recursive: true, force: true });
    report.push(`borttagna nya filer: ${removed}`, `återställda filer: ${snapFiles.size}`);
  }
  // En checkpoint kan bara ångras en gång.
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  return { ok: true, id: m.id, report };
}
