// Test: checkpoints och ångra (både git-repo och vanlig mapp).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCheckpoint, listCheckpoints, undoCheckpoint } from "../lib/checkpoints.mjs";

const base = await fs.mkdtemp(path.join(os.tmpdir(), "chill-cp-"));
process.env.CHILL_CHECKPOINT_DIR = path.join(base, "checkpoints");

// --- git-läge ---
const repo = path.join(base, "repo");
await fs.mkdir(repo);
const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "pipe" }).toString();
git("init", "-q");
git("config", "user.email", "test@localhost");
git("config", "user.name", "test");
await fs.writeFile(path.join(repo, "a.txt"), "fore\n");
git("add", "a.txt");
git("commit", "-qm", "init");
await fs.writeFile(path.join(repo, "notes.txt"), "original anteckning\n");

const cp1 = await createCheckpoint({ cwd: repo, label: "test" });
assert.equal(cp1.mode, "git");
// Ändringar efter checkpoint: modifierad spårad fil + ny fil + ändrad otrackad fil.
await fs.writeFile(path.join(repo, "a.txt"), "efter\n");
await fs.writeFile(path.join(repo, "new.txt"), "ny\n");
await fs.writeFile(path.join(repo, "notes.txt"), "ändrad\n");

const undo1 = await undoCheckpoint(cp1.id);
assert.equal((await fs.readFile(path.join(repo, "a.txt"), "utf8")).trim(), "fore");
assert.equal((await fs.readFile(path.join(repo, "notes.txt"), "utf8")).trim(), "original anteckning");
await assert.rejects(fs.stat(path.join(repo, "new.txt")));
assert.ok(undo1.report.length);

// --- kopia-läge (ingen git) ---
const plain = path.join(base, "plain");
await fs.mkdir(plain);
await fs.writeFile(path.join(plain, "x.txt"), "gammal\n");
const cp2 = await createCheckpoint({ cwd: plain, label: "plain" });
assert.equal(cp2.mode, "copy");
await fs.writeFile(path.join(plain, "x.txt"), "ny text\n");
await fs.writeFile(path.join(plain, "y.txt"), "skapad\n");
const list = await listCheckpoints();
assert.equal(list.length, 1, "ångrad checkpoint tas bort från listan");
assert.equal(list[0].mode, "copy");
await undoCheckpoint(cp2.id);
assert.equal((await fs.readFile(path.join(plain, "x.txt"), "utf8")).trim(), "gammal");
await assert.rejects(fs.stat(path.join(plain, "y.txt")));

// --- för stor mapp i kopia-läge: hoppa över i stället för att kopiera allt ---
const huge = path.join(base, "huge");
await fs.mkdir(huge);
await fs.writeFile(path.join(huge, "stor.bin"), Buffer.alloc(2048, 1));
process.env.CHILL_CHECKPOINT_MAX_MB = "0.001";
await assert.rejects(createCheckpoint({ cwd: huge, label: "huge" }), /för stor/);
await assert.rejects(createCheckpoint({ cwd: huge, label: "huge" }), /checkpointExclude/);
await assert.rejects(createCheckpoint({ cwd: huge, label: "huge" }), /CHILL_CHECKPOINT_MAX_MB/);
delete process.env.CHILL_CHECKPOINT_MAX_MB;
assert.equal((await listCheckpoints()).length, 0, "överhoppad checkpoint ska inte lämna skräp");

// --- checkpointExclude: stora mappar kan uteslutas ---
const proj = path.join(base, "proj");
await fs.mkdir(path.join(proj, "src"), { recursive: true });
await fs.mkdir(path.join(proj, "media"));
await fs.writeFile(path.join(proj, "src", "main.js"), "v1\n");
await fs.writeFile(path.join(proj, "media", "stor.iso"), Buffer.alloc(4096, 7));
process.env.CHILL_CHECKPOINT_MAX_MB = "0.002"; // 2 KB – media-mappen ryms inte
await assert.rejects(createCheckpoint({ cwd: proj, label: "för stor" }), /för stor/);
const cp3 = await createCheckpoint({ cwd: proj, label: "med undantag", exclude: ["media", "*.iso"] });
assert.equal(cp3.mode, "copy");
assert.equal(cp3.fileCount, 1, "bara src/main.js ska ingå");
const manifest = JSON.parse(await fs.readFile(path.join(base, "checkpoints", cp3.id, "manifest.json"), "utf8"));
assert.deepEqual(manifest.exclude, ["media", "*.iso"]);
// Ändra både en inkluderad och en utesluten fil: ångra ska återställa den första men lämna den andra.
await fs.writeFile(path.join(proj, "src", "main.js"), "v2\n");
await fs.writeFile(path.join(proj, "media", "stor.iso"), Buffer.alloc(4096, 9));
await undoCheckpoint(cp3.id);
assert.equal((await fs.readFile(path.join(proj, "src", "main.js"), "utf8")).trim(), "v1");
assert.equal((await fs.readFile(path.join(proj, "media", "stor.iso")))[0], 9, "utesluten fil ska inte röras av ångra");
delete process.env.CHILL_CHECKPOINT_MAX_MB;

console.log("OK – checkpoint + ångra (git och kopia)");
delete process.env.CHECKPOINT_DIR;
delete process.env.CHILL_CHECKPOINT_DIR;
