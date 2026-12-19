// Test för webb-API:t: startar webbservern på en slumpad port och kollar endpoints.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startWeb } from "../lib/web.mjs";

const workdir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-web-test-"));
const configFile = path.join(workdir, "config.json");
await fs.writeFile(configFile, JSON.stringify({ models: { planner: "m1", coder: "m2" }, maxSteps: 5 }, null, 2));
process.env.CHILL_CONFIG = configFile;
const cpDir = path.join(os.tmpdir(), "chill-web-checkpoints-" + process.pid + "-" + Date.now());
process.env.CHILL_CHECKPOINT_DIR = cpDir;
process.env.CHILL_JOBS_FILE = path.join(os.tmpdir(), "chill-web-jobs-" + Date.now() + ".json");
process.env.CHILL_SCHEDULES_STATE = path.join(os.tmpdir(), "chill-web-sched-" + Date.now() + ".json");
await fs.writeFile(path.join(workdir, "hello.txt"), "hej fran filen");

const config = {
  ollama: { base: "http://127.0.0.1:1" },
  models: { planner: "m1", coder: "m2" },
  maxSteps: 5,
  autopilot: true,
  trainingMinSamples: 100,
};

const server = startWeb({ config, cwd: workdir, port: 0 });
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const get = async (p) => {
  const r = await fetch(base + p);
  const text = await r.text();
  return { status: r.status, text };
};
const post = async (p, body) => {
  const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return await r.json();
};

try {
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.match(page.text, /Chill AI/);
  assert.match(page.text, /Made By GaGGo/);
  // Den inbäddade klient-JS:en måste gå att tolka (fångar trasiga escapes i mallen).
  const script = page.text.match(/<script>([\s\S]*)<\/script>/)?.[1] || "";
  assert.doesNotThrow(() => new Function(script), "PAGE-js ska vara giltig JavaScript");
  assert.match(page.text, /id="welcome"/, "startsidan med välkomsthälsning ska finnas");
  assert.match(page.text, /class="chip"/, "förslagschips ska finnas");
  assert.match(page.text, /\.line\b/, "chattstilsättning ska finnas");
  // Agentflödet: Planerare → Tänkare → Byggare → Översittare med weed-animation.
  assert.match(page.text, /id="role-rail"/, "agentflödet ska finnas");
  for (const role of ["planner", "thinker", "coder", "overseer"]) {
    assert.match(page.text, new RegExp('class="role-node" data-role="' + role + '"'), "rollnod ska finnas: " + role);
  }
  assert.match(page.text, /id="role-splash"/, "roll-banner ska finnas");
  assert.match(page.text, /@keyframes splashCard/, "roll-banneranimation ska finnas");
  assert.match(page.text, /function setRole\(/, "setRole ska finnas i klient-JS");
  assert.match(page.text, /case "overseer":\s*setRole\("overseer"\)/, "översittarhändelser ska trigga flödet");
  assert.match(page.text, /\[data-theme="weed"\] \.role-node\.active/, "weed-temat ska ha egen effekt på aktiv roll");

  const manifest = JSON.parse((await get("/manifest.webmanifest")).text);
  assert.equal(manifest.name, "Chill AI");
  assert.match((await get("/sw.js")).text, /addEventListener/);
  assert.match((await get("/icon.svg")).text, /<svg/);

  const models = JSON.parse((await get("/api/models")).text);
  assert.ok(Array.isArray(models.models));

  const online = JSON.parse((await get("/api/online")).text);
  assert.ok(online.providers.length >= 10, "alla leverantörer ska listas");
  assert.ok(online.providers.every((p) => !("key" in p) && !("apiKey" in p)), "nycklar får aldrig skickas ut");

  const cfg = JSON.parse((await get("/api/config")).text);
  assert.equal(cfg.maxSteps, 5);

  assert.deepEqual(await post("/api/config", { maxSteps: 7, autopilot: false }), { ok: true });
  const cfg2 = JSON.parse((await get("/api/config")).text);
  assert.equal(cfg2.maxSteps, 7);
  assert.equal(cfg2.autopilot, false);
  const saved = JSON.parse(await fs.readFile(configFile, "utf8"));
  assert.equal(saved.maxSteps, 7, "inställningen ska sparas till configfilen");

  const toggled = await post("/api/toggle", { key: "autopilot", value: true });
  assert.equal(toggled.autopilot, true);

  const sessions = JSON.parse((await get("/api/sessions")).text);
  assert.ok(Array.isArray(sessions.sessions));
  const missing = JSON.parse((await get("/api/session?id=finns-inte")).text);
  assert.equal(missing.ok, false);

  const lessons = JSON.parse((await get("/api/lessons")).text);
  assert.ok(Array.isArray(lessons.lessons));

  const file = JSON.parse((await get("/api/file?path=hello.txt")).text);
  assert.equal(file.content, "hej fran filen");
  const outside = JSON.parse((await get("/api/file?path=../../secret.txt")).text);
  assert.match(outside.error, /utanfor/);

  const training = JSON.parse((await get("/api/training")).text);
  assert.equal(typeof training.sessions, "number");
  assert.equal(training.minSamples, 100);

  // Skills/plugins och säkerhetsskanning.
  const sk = JSON.parse((await get("/api/skills")).text);
  assert.ok(Array.isArray(sk.skills));
  assert.ok(Array.isArray(sk.plugins));
  assert.deepEqual(await post("/api/skills/toggle", { name: "demo-skill", enabled: false }), { ok: true, enabled: false });
  const savedSkills = JSON.parse(await fs.readFile(configFile, "utf8"));
  assert.deepEqual(savedSkills.disabledSkills, ["demo-skill"]);
  const sec = await post("/api/security", {});
  assert.ok("text" in sec || "error" in sec);

  // MCP-endpoint (inga servrar konfigurerade i testet).
  const mcp = JSON.parse((await get("/api/mcp")).text);
  assert.ok(Array.isArray(mcp.servers));

  // Checkpoints: lista och ångra via API.
  const { createCheckpoint } = await import("../lib/checkpoints.mjs");
  const cp = await createCheckpoint({ cwd: workdir, label: "webbtest" });
  await fs.writeFile(path.join(workdir, "hello.txt"), "andrad");
  await fs.writeFile(path.join(workdir, "ny.txt"), "ny");
  const cpList = JSON.parse((await get("/api/checkpoints")).text);
  assert.ok(cpList.checkpoints.some((c) => c.id === cp.id));
  const undone = await post("/api/checkpoint/undo", { id: cp.id });
  assert.equal(undone.ok, true);
  assert.equal(await fs.readFile(path.join(workdir, "hello.txt"), "utf8"), "hej fran filen");
  await assert.rejects(fs.stat(path.join(workdir, "ny.txt")));
  const noCp = await post("/api/checkpoint/undo", {});
  assert.match(noCp.error, /checkpoint/i);

  // Hälsokontroll.
  const health = JSON.parse((await get("/api/health")).text);
  assert.equal(health.ok, true);
  assert.equal(typeof health.uptimeSec, "number");
  assert.equal(typeof health.jobs?.total, "number");

  // Online-cooldown kan nollställas.
  assert.equal((await post("/api/online/cooldown/clear", {})).ok, true);

  // Körningskö och scheman.
  const enq = await post("/api/jobs/enqueue", { task: "testjobb" });
  assert.equal(enq.ok, true);
  assert.ok(enq.job.id);
  const cancel = await post("/api/jobs/cancel", { id: enq.job.id });
  assert.equal(cancel.ok, true);
  assert.ok(["queued", "running", "cancelled", "done", "failed"].includes(cancel.job.status));
  const jobLog = JSON.parse((await get("/api/jobs/log?id=" + encodeURIComponent(enq.job.id))).text);
  assert.equal(jobLog.ok, true);
  assert.ok(Array.isArray(jobLog.job.events));
  const badJob = await post("/api/jobs/enqueue", { task: "" });
  assert.match(badJob.error, /Uppgift/);
  const jobList = JSON.parse((await get("/api/jobs")).text);
  assert.ok(jobList.jobs.some((j) => j.id === enq.job.id));
  const cleared = await post("/api/jobs/clear", {});
  assert.equal(cleared.ok, true);
  assert.ok(cleared.removed >= 1, "avbrutet jobb ska rensas bort");
  const afterClear = JSON.parse((await get("/api/jobs")).text).jobs;
  assert.ok(!afterClear.some((j) => j.id === enq.job.id), "rensat jobb ska vara borta");

  assert.equal((await post("/api/schedules", { task: "daglig", when: "08:00" })).ok, true);
  assert.equal((await post("/api/schedules", { task: "varje", when: "30m" })).ok, true);
  assert.match((await post("/api/schedules", { task: "fel", when: "ibland" })).error, /Tid saknas/);
  const schedules = JSON.parse((await get("/api/schedules")).text).schedules;
  assert.equal(schedules.length, 2);
  const savedSchedules = JSON.parse(await fs.readFile(configFile, "utf8")).schedules;
  assert.equal(savedSchedules.length, 2);
  // Stäng av och slå på ett schema, samt kör det direkt.
  assert.deepEqual(await post("/api/schedules/toggle", { id: schedules[0].id, enabled: false }), { ok: true, enabled: false });
  assert.equal(JSON.parse((await get("/api/schedules")).text).schedules.find((s) => s.id === schedules[0].id).enabled, false);
  assert.deepEqual(await post("/api/schedules/toggle", { id: schedules[0].id, enabled: true }), { ok: true, enabled: true });
  assert.match((await post("/api/schedules/toggle", { id: "finns-inte", enabled: true })).error, /schema/);
  assert.match((await post("/api/schedules/run", { id: "finns-inte" })).error, /schema/);
  const runNow = await post("/api/schedules/run", { id: schedules[1].id });
  assert.equal(runNow.ok, true);
  assert.ok(runNow.job.id, "schemat ska bli ett jobb");
  await post("/api/jobs/cancel", { id: runNow.job.id });
  assert.equal((await post("/api/schedules/remove", { id: schedules[0].id })).ok, true);
  assert.equal(JSON.parse((await get("/api/schedules")).text).schedules.length, 1);

  // Online-fallback-inställningen ska gå att spara.
  await post("/api/config", { onlineFallback: false });
  assert.equal(JSON.parse((await get("/api/config")).text).onlineFallback, false);
  await post("/api/config", { onlineFallback: true });

  // Fjärrläge med token (CHILL_WEB_TOKEN).
  process.env.CHILL_WEB_TOKEN = "test-token";
  const tokenServer = startWeb({ config, cwd: workdir, port: 0 });
  await new Promise((resolve) => tokenServer.once("listening", resolve));
  const tBase = `http://127.0.0.1:${tokenServer.address().port}`;
  try {
    assert.equal((await fetch(tBase + "/")).status, 401, "utan token ska det nekas");
    const allowed = await fetch(tBase + "/?token=test-token");
    assert.equal(allowed.status, 200);
    const cookie = allowed.headers.get("set-cookie");
    assert.match(cookie, /chill_token=/);
    const withCookie = await fetch(tBase + "/api/config", { headers: { cookie: cookie.split(";")[0] } });
    assert.equal(withCookie.status, 200, "cookie ska släppa igenom API:t");
  } finally {
    tokenServer.close();
    delete process.env.CHILL_WEB_TOKEN;
  }

  console.log("OK – webb-API: sida, manifest, sw, ikon, modeller, online, config (läs/skriv), toggle");
  console.log("OK – sessions, lärdomar, filvisning med katalogspärr, träningsstatus");
  console.log("OK – checkpoint: lista och ångra via API");
  console.log("OK – körningskö och scheman via API");
  console.log("OK – token-skyddat fjärrläge (401 utan token, cookie släpper igenom)");
} finally {
  server.close();
  await (server.queue?.drain?.().catch(() => {}) || Promise.resolve());
  for (let i = 0; i < 100; i++) {
    try {
      await fs.rm(workdir, { recursive: true, force: true });
      break;
    } catch (err) {
      if (err.code !== "EBUSY" && err.code !== "EPERM" && err.code !== "ENOTEMPTY") throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  await fs.rm(cpDir, { recursive: true, force: true }).catch(() => {});
}
