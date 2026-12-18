// Körningskö och schemaläggning: jobb sparas i ~/.chill/jobs.json.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function jobsFile() {
  return process.env.CHILL_JOBS_FILE || path.join(os.homedir(), ".chill", "jobs.json");
}

export function schedulesStateFile() {
  return process.env.CHILL_SCHEDULES_STATE || path.join(os.homedir(), ".chill", "schedules-state.json");
}

const MAX_EVENTS = 300;
const KEEP_FINISHED = 100;

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix = "j") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Gör en SSE-händelse till en läsbar loggrad. */
export function formatEvent(e) {
  if (!e || typeof e !== "object") return "";
  switch (e.type) {
    case "status":
      return "⏳ " + (e.message || "");
    case "plan":
      return "📋 Plan: " + (e.steps || []).map((s, i) => `${i + 1}. ${s}`).join(" | ");
    case "tool":
      return "⚙ " + e.tool + " " + JSON.stringify(e.args || {}).slice(0, 300);
    case "tool_result":
      return (e.ok ? "✓ " : "✗ ") + String(e.result || "").split(/\r?\n/).slice(0, 4).join(" / ").slice(0, 500);
    case "thinking":
      return "💭 " + String(e.text || "").trim().slice(0, 400);
    case "warn":
      return "⚠ " + (e.message || "");
    case "error":
      return "✗ " + (e.message || "");
    case "done":
      return "Klart: " + (e.summary || "");
    case "fallback":
      return "🔁 " + (e.message || "byter modell");
    case "checkpoint":
      return "↩ Checkpoint " + e.id;
    case "overseer":
      return "👁 Översittare: " + (e.notes || e.verdict || "") + (typeof e.score === "number" ? " (poäng " + e.score + ")" : "");
    case "ask":
      return "? Tänkaren: " + (e.question || "");
    case "ask_answer":
      return "→ " + String(e.answer || "").slice(0, 500);
    case "lesson":
      return "📚 Lärdom: " + (e.text || "");
    case "subagent":
      return "↳ " + (e.tasks || []).length + " subagenter: " + (e.tasks || []).join(" | ").slice(0, 400);
    case "subagent_result":
      return "↳ " + String(e.summary || "").slice(0, 500);
    case "subagent_start":
      return "  [" + (e.index || 1) + "/" + (e.total || 1) + "] start: " + (e.task || "").slice(0, 200);
    case "subagent_done":
      return "  [" + (e.index || 1) + "/" + (e.total || 1) + "] " + (e.ok ? "klar" : "fel") + ": " + String(e.summary || "").slice(0, 300);
    case "sub_tool":
      return "    ⚙ " + e.tool;
    case "sub_tool_result":
      return "    " + (e.ok ? "✓ " : "✗ ") + String(e.result || "").slice(0, 200);
    default:
      return "";
  }
}

function appendEvent(job, e) {
  const line = formatEvent(e);
  if (!line) return;
  if (!Array.isArray(job.events)) job.events = [];
  job.events.push({ ts: nowIso(), text: line.slice(0, 1200) });
  if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS);
  job.lastEvent = job.events[job.events.length - 1].text;
  job.updatedAt = nowIso();
}

/**
 * Skapar en kö. `run(job, { signal, onEvent })` ska returnera { summary }.
 * Jobb körs i ordning (concurrency standard 1) och sparas mellan omstarter.
 */
export function createJobQueue({ file = jobsFile(), concurrency = 1, run, onChange = () => {} }) {
  let jobs = [];
  let loaded = false;
  let active = 0;
  const controllers = new Map();
  let persistChain = Promise.resolve();

  const persist = () => {
    persistChain = persistChain
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, JSON.stringify({ jobs }, null, 2), "utf8");
      })
      .catch(() => {});
    return persistChain;
  };

  const publicJob = (j, withEvents = false) => {
    const { events, ...rest } = j;
    return withEvents ? { ...rest, events: events || [] } : { ...rest, eventCount: (events || []).length };
  };

  async function load() {
    if (loaded) return;
    loaded = true;
    let data = null;
    try {
      data = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {}
    jobs = Array.isArray(data?.jobs) ? data.jobs : [];
    let changed = false;
    for (const j of jobs) {
      if (j.status === "running" || j.status === "queued") {
        j.status = "failed";
        j.error = "avbruten av omstart (servern startades om)";
        j.finishedAt = nowIso();
        j.updatedAt = nowIso();
        changed = true;
      }
      if (!Array.isArray(j.events)) j.events = [];
    }
    if (changed) await persist();
  }

  function prune() {
    const finished = jobs.filter((j) => ["done", "failed", "cancelled"].includes(j.status));
    if (finished.length <= KEEP_FINISHED) return;
    const remove = new Set(finished.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(0, finished.length - KEEP_FINISHED).map((j) => j.id));
    jobs = jobs.filter((j) => !remove.has(j.id));
  }

  async function pump() {
    await load();
    while (active < Math.max(1, concurrency)) {
      const next = jobs.find((j) => j.status === "queued");
      if (!next) return;
      active++;
      runOne(next);
    }
  }

  async function runOne(job) {
    const controller = new AbortController();
    controllers.set(job.id, controller);
    job.status = "running";
    job.startedAt = nowIso();
    job.error = null;
    job.updatedAt = nowIso();
    appendEvent(job, { type: "status", message: "startar jobb " + job.id });
    await persist();
    onChange(publicJob(job));
    try {
      const result = await run(job, {
        signal: controller.signal,
        onEvent: (e) => {
          appendEvent(job, e);
          onChange(publicJob(job));
        },
      });
      if (job.status === "running") {
        job.status = "done";
        job.summary = result?.summary ?? job.summary ?? "";
        job.finishedAt = nowIso();
        appendEvent(job, { type: "done", summary: job.summary });
      }
    } catch (err) {
      if (job.status === "running") {
        const aborted = controller.signal.aborted || err?.name === "AbortError";
        job.status = aborted ? "cancelled" : "failed";
        job.error = aborted ? "Avbruten." : err?.message || String(err);
        job.finishedAt = nowIso();
        appendEvent(job, { type: aborted ? "warn" : "error", message: job.error });
      }
    } finally {
      controllers.delete(job.id);
      active--;
      job.updatedAt = nowIso();
      prune();
      await persist();
      onChange(publicJob(job));
      pump();
    }
  }

  return {
    async load() {
      await load();
    },
    async list() {
      await load();
      return [...jobs].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).map((j) => publicJob(j));
    },
    async get(id, withEvents = true) {
      await load();
      const j = jobs.find((x) => x.id === id);
      return j ? publicJob(j, withEvents) : null;
    },
    async enqueue(input) {
      await load();
      const job = {
        id: newId("j"),
        task: String(input.task || "").trim(),
        cwd: input.cwd || null,
        model: input.model || "",
        onlineProvider: input.onlineProvider || "",
        source: input.source || "manual",
        scheduleId: input.scheduleId || null,
        status: "queued",
        createdAt: nowIso(),
        updatedAt: nowIso(),
        startedAt: null,
        finishedAt: null,
        summary: "",
        error: null,
        events: [],
        lastEvent: "",
      };
      if (!job.task) throw new Error("Uppgift krävs.");
      jobs.push(job);
      await persist();
      onChange(publicJob(job));
      pump();
      return publicJob(job);
    },
    /** Tar bort avslutade jobb (klara, misslyckade, avbrutna) ur historiken. */
    async clearFinished() {
      await load();
      const before = jobs.length;
      jobs = jobs.filter((j) => !["done", "failed", "cancelled"].includes(j.status));
      const removed = before - jobs.length;
      if (removed) await persist();
      return removed;
    },
    async cancel(id) {
      await load();
      const job = jobs.find((x) => x.id === id);
      if (!job) throw new Error(`Hittade inget jobb "${id}".`);
      if (job.status === "queued") {
        job.status = "cancelled";
        job.error = "Avbruten innan start.";
        job.finishedAt = nowIso();
        appendEvent(job, { type: "warn", message: "Avbruten innan start." });
      } else if (job.status === "running") {
        job.status = "cancelled";
        job.error = "Avbruten.";
        job.finishedAt = nowIso();
        appendEvent(job, { type: "warn", message: "Avbruten av användaren." });
        controllers.get(id)?.abort();
      } else {
        return publicJob(job);
      }
      job.updatedAt = nowIso();
      await persist();
      onChange(publicJob(job));
      return publicJob(job);
    },
    /** Stoppar pågående jobb och avbryter köade (används när servern stängs). */
    stop() {
      for (const c of controllers.values()) c.abort();
      for (const j of jobs) {
        if (j.status === "queued") {
          j.status = "cancelled";
          j.error = "Avbruten innan start (servern stängdes).";
          j.finishedAt = nowIso();
          appendEvent(j, { type: "warn", message: "Avbruten innan start (servern stängdes)." });
        }
      }
      persist();
    },
    /** Väntar tills alla pågående jobb är klara (för tester). */
    async drain() {
      for (let i = 0; i < 5000; i++) {
        await load();
        await persistChain;
        if (active === 0 && !jobs.some((j) => j.status === "queued")) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await persistChain;
    },
  };
}

// ---------- scheman ----------

/** Tolkar "30m", "2h", "45s" → millisekunder. */
export function parseEvery(text) {
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h)$/i.exec(String(text || "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  return Math.round(n * (unit === "s" ? 1000 : unit === "m" ? 60000 : 3600000));
}

/** Tolkar en tidangivelse: "30m"/"2h" → {every}, "08:00" → {daily}. */
export function parseScheduleWhen(when) {
  const s = String(when || "").trim();
  const daily = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (daily) return { daily: `${daily[1].padStart(2, "0")}:${daily[2]}` };
  const every = parseEvery(s);
  if (every) return { every: s.toLowerCase().replace(/\s+/g, "") };
  return null;
}

/** Vilka scheman ska startas nu? Ren funktion så den går att testa. */
export function dueSchedules(schedules, state = {}, now = new Date()) {
  const due = [];
  for (const s of schedules || []) {
    if (!s || s.enabled === false || !s.task) continue;
    const last = state[s.id] ? new Date(state[s.id]) : null;
    const lastOk = last && !Number.isNaN(last.getTime()) ? last : null;
    if (s.every) {
      const every = parseEvery(s.every);
      if (every && (!lastOk || now.getTime() - lastOk.getTime() >= every)) due.push(s);
    } else if (s.daily) {
      const [hh, mm] = String(s.daily).split(":").map(Number);
      if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;
      const target = new Date(now);
      target.setHours(hh, mm, 0, 0);
      if (now.getTime() >= target.getTime() && (!lastOk || lastOk.getTime() < target.getTime())) due.push(s);
    }
  }
  return due;
}

export async function loadScheduleState() {
  try {
    return JSON.parse(await fs.readFile(schedulesStateFile(), "utf8")) || {};
  } catch {
    return {};
  }
}

export async function saveScheduleState(state) {
  await fs.mkdir(path.dirname(schedulesStateFile()), { recursive: true });
  await fs.writeFile(schedulesStateFile(), JSON.stringify(state, null, 2), "utf8");
}

export function newScheduleId() {
  return newId("sch");
}
