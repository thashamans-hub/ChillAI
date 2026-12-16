// Automatisk finjustering: startar träningen när datasetet är stort nog.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportDataset } from "./training.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function trainingDir() {
  return path.join(os.homedir(), ".chill", "training");
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function readTrainingStatus() {
  const lockPath = path.join(trainingDir(), "lock.json");
  try {
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    if (lock.pid && isAlive(lock.pid)) return { running: true, ...lock };
    return { running: false, stale: lock };
  } catch {
    return { running: false };
  }
}

function findPython(config) {
  if (config.trainingPython) return config.trainingPython;
  const venv = path.join(APP_DIR, "training", ".venv", "Scripts", "python.exe");
  if (fsSync.existsSync(venv)) return venv;
  return "py";
}

/**
 * Kollar datasetet och startar träning i bakgrunden om det är stort nog
 * och ingen träning redan körs. Returnerar vad som hände.
 */
export async function maybeAutoTrain(config = {}) {
  if (config.autoTrain === false) return { started: false, reason: "autoTrain är avstängt" };

  const minSamples = Number(config.trainingMinSamples) || 100;
  const stats = await exportDataset({ minSamples });
  if (!stats.ready) {
    return { started: false, reason: `behöver ${minSamples} exempel (har ${stats.samples})`, stats };
  }

  const status = await readTrainingStatus();
  if (status.running) return { started: false, reason: `träning körs redan (pid ${status.pid})`, stats };

  const dir = trainingDir();
  const lockPath = path.join(dir, "lock.json");
  if (status.stale) await fs.unlink(lockPath).catch(() => {});

  const python = findPython(config);
  const script = path.resolve(APP_DIR, config.trainingScript || path.join("training", "train-qlora.py"));
  const out = path.join(dir, "lora-out");
  const logDir = path.join(dir, "logs");
  await fs.mkdir(logDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
  const logFile = path.join(logDir, `train-${stamp}.log`);

  const logHandle = await fs.open(logFile, "w");
  let child;
  try {
    child = spawn(python, [script, "--dataset", stats.outFile, "--out", out, ...(config.trainingArgs || [])], {
      cwd: APP_DIR,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", logHandle.fd, logHandle.fd],
    });
  } finally {
    await logHandle.close().catch(() => {});
  }
  child.on("error", async (err) => {
    try {
      await fs.appendFile(path.join(logDir, "spawn-error.log"), `${new Date().toISOString()} ${err.message}\n`);
    } catch {}
  });
  child.unref();

  await fs.writeFile(
    lockPath,
    JSON.stringify({ pid: child.pid, started: new Date().toISOString(), logFile, dataset: stats.outFile }, null, 2),
    "utf8"
  );
  return { started: true, pid: child.pid, logFile, stats };
}
