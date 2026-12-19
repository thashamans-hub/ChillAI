// Test: körningskö (ordning, avbryt, persistens) och schema-tolkning.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createJobQueue,
  dueSchedules,
  formatEvent,
  loadScheduleState,
  parseEvery,
  parseScheduleWhen,
  saveScheduleState,
  schedulesStateFile,
} from "../lib/jobs.mjs";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-jobs-"));
process.env.CHILL_JOBS_FILE = path.join(dir, "jobs.json");
process.env.CHILL_SCHEDULES_STATE = path.join(dir, "sched-state.json");

// Schema-tolkning.
assert.equal(parseEvery("30m"), 30 * 60000);
assert.equal(parseEvery("2h"), 2 * 3600000);
assert.equal(parseEvery("15s"), 15000);
assert.equal(parseEvery("fel"), null);
assert.deepEqual(parseScheduleWhen("08:05"), { daily: "08:05" });
assert.deepEqual(parseScheduleWhen("1h"), { every: "1h" });
assert.equal(parseScheduleWhen("25:00"), null);

const schedules = [
  { id: "a", task: "varje timme", every: "1h" },
  { id: "b", task: "dagligen", daily: "08:00" },
  { id: "c", task: "avstängd", every: "1m", enabled: false },
];
const now = new Date();
now.setHours(8, 30, 0, 0);
// Skicka in now så testet inte beror på vad klockan råkar vara när det körs.
const due1 = dueSchedules(schedules, {}, now).map((s) => s.id);
assert.ok(due1.includes("a") && due1.includes("b") && !due1.includes("c"));
const stateAfter = { a: now.toISOString(), b: now.toISOString() };
const later = new Date(now.getTime() + 60000);
assert.equal(dueSchedules(schedules, stateAfter, later).length, 0, "nyss körda ska inte köras igen");
const nextDay = new Date(now.getTime() + 26 * 3600000);
nextDay.setHours(8, 30, 0, 0);
assert.ok(dueSchedules(schedules, stateAfter, nextDay).some((s) => s.id === "b"), "dagligt schema ska bli dags nästa dag");
await saveScheduleState(stateAfter);
assert.deepEqual(await loadScheduleState(), stateAfter);
assert.ok(schedulesStateFile().endsWith("sched-state.json"));

// Kö: ordning, logg och resultat.
const order = [];
const q = createJobQueue({
  concurrency: 1,
  run: async (job, { onEvent }) => {
    order.push(job.task);
    onEvent({ type: "status", message: "kör " + job.task });
    await new Promise((r) => setTimeout(r, 20));
    return { summary: "klar: " + job.task };
  },
});
const j1 = await q.enqueue({ task: "ett" });
const j2 = await q.enqueue({ task: "två" });
await q.drain();
assert.deepEqual(order, ["ett", "två"]);
const list = await q.list();
assert.equal(list.length, 2);
assert.ok(list.every((j) => j.status === "done"));
const one = await q.get(j1.id);
assert.equal(one.summary, "klar: ett");
assert.ok(one.events.some((e) => e.text.includes("kör ett")));
assert.equal((await q.get(j2.id)).error, null);
assert.ok(one.createdAt && one.finishedAt);
assert.equal(await q.clearFinished(), 2, "avslutade jobb ska kunna rensas");
assert.equal((await q.list()).length, 0);

// Avbryt köat jobb.
const q2File = path.join(dir, "jobs2.json");
const q2 = createJobQueue({
  file: q2File,
  concurrency: 1,
  run: async (job, { signal }) => {
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, 120);
      signal.addEventListener("abort", () => {
        clearTimeout(t);
        const e = new Error("Avbruten.");
        e.name = "AbortError";
        reject(e);
      });
    });
    return { summary: "klar" };
  },
});
const a = await q2.enqueue({ task: "lång" });
const b = await q2.enqueue({ task: "väntar" });
await new Promise((r) => setTimeout(r, 10));
const cancelledQueued = await q2.cancel(b.id);
assert.equal(cancelledQueued.status, "cancelled");
await q2.cancel(a.id);
await q2.drain();
assert.equal((await q2.get(a.id)).status, "cancelled");
assert.equal((await q2.get(b.id)).status, "cancelled");

// Persistens: ett "running"-jobb från en kraschad server blir failed vid omstart.
await fs.writeFile(
  process.env.CHILL_JOBS_FILE,
  JSON.stringify({ jobs: [{ id: "j-gammal", task: "krasch", status: "running", createdAt: new Date().toISOString(), events: [] }] }),
  "utf8"
);
const q3 = createJobQueue({ run: async () => ({ summary: "" }) });
await q3.load();
const old = await q3.get("j-gammal");
assert.equal(old.status, "failed");
assert.match(old.error, /avbruten av omstart/);
assert.equal(formatEvent({ type: "done", summary: "x" }), "Klart: x");
assert.equal(formatEvent({ type: "run" }), "");

delete process.env.CHILL_JOBS_FILE;
delete process.env.CHILL_SCHEDULES_STATE;
console.log("OK – körningskö: ordning, avbryt, persistens och schema-tolkning");
