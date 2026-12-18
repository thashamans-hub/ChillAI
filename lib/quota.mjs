// Kvoträknare per leverantör och dag. Sparas lokalt i ~/.chill/quota.json.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function quotaFile() {
  return process.env.CHILL_QUOTA_FILE || path.join(os.homedir(), ".chill", "quota.json");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function emptyDay() {
  return { date: today(), providers: {} };
}

export async function readQuota() {
  try {
    const raw = JSON.parse((await fs.readFile(quotaFile(), "utf8")).replace(/^\uFEFF/, ""));
    if (raw?.date !== today() || typeof raw.providers !== "object") return emptyDay();
    return raw;
  } catch {
    return emptyDay();
  }
}

let writeChain = Promise.resolve();

/** Registrerar ett anrop. status = HTTP-kod eller 0 för nätverksfel. */
export function recordRequest({ provider, model, status = 200, ok = true }) {
  const p = String(provider || "ollama");
  writeChain = writeChain
    .then(async () => {
      const data = await readQuota();
      const entry = (data.providers[p] ||= { requests: 0, errors: 0, byStatus: {}, models: {}, lastStatus: null, lastAt: null });
      entry.requests++;
      if (!ok) entry.errors++;
      entry.byStatus[String(status)] = (entry.byStatus[String(status)] || 0) + 1;
      if (model) entry.models[model] = (entry.models[model] || 0) + 1;
      entry.lastStatus = status;
      entry.lastAt = new Date().toISOString();
      data.date = today();
      await fs.mkdir(path.dirname(quotaFile()), { recursive: true });
      await fs.writeFile(quotaFile(), JSON.stringify(data, null, 2), "utf8");
    })
    .catch(() => {});
  return writeChain;
}

/** Kompakt sammanfattning till webb-UI:t. */
export async function quotaSummary() {
  const data = await readQuota();
  return Object.entries(data.providers).map(([id, e]) => ({
    id,
    requests: e.requests,
    errors: e.errors,
    lastStatus: e.lastStatus,
    cooldownUntil: e.cooldownUntil || null,
  }));
}

/** Sätter en cooldown (t.ex. 429) så vi inte hamrar på en slut kvot. */
export function setCooldown(provider, ms = 60 * 60 * 1000) {
  const p = String(provider || "ollama");
  writeChain = writeChain
    .then(async () => {
      const data = await readQuota();
      const entry = (data.providers[p] ||= { requests: 0, errors: 0, byStatus: {}, models: {}, lastStatus: null, lastAt: null });
      entry.cooldownUntil = new Date(Date.now() + ms).toISOString();
      await fs.mkdir(path.dirname(quotaFile()), { recursive: true });
      await fs.writeFile(quotaFile(), JSON.stringify(data, null, 2), "utf8");
    })
    .catch(() => {});
  return writeChain;
}

/** Tar bort cooldown (alla leverantörer eller en angiven) så nya försök kan göras direkt. */
export function clearCooldown(provider = null) {
  writeChain = writeChain
    .then(async () => {
      const data = await readQuota();
      let changed = false;
      for (const [id, e] of Object.entries(data.providers || {})) {
        if ((provider == null || id === String(provider)) && e.cooldownUntil) {
          delete e.cooldownUntil;
          changed = true;
        }
      }
      if (!changed) return;
      await fs.mkdir(path.dirname(quotaFile()), { recursive: true });
      await fs.writeFile(quotaFile(), JSON.stringify(data, null, 2), "utf8");
    })
    .catch(() => {});
  return writeChain;
}

export async function cooldownActive(provider) {
  const data = await readQuota();
  const until = data.providers?.[String(provider)]?.cooldownUntil;
  return Boolean(until && Date.parse(until) > Date.now());
}
