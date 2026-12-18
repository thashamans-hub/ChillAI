// Test: online 429 -> automatisk fallback till lokal Ollama (mockad) + kvotfil.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../lib/agent.mjs";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "chill-fallback-"));
process.env.CHILL_QUOTA_FILE = path.join(tmp, "quota.json");

const online = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.statusCode = 429;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: { message: "free-models-per-day" } }));
  });
});
const localModelsRequested = [];
const local = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/tags") {
    res.setHeader("content-type", "application/json");
    // Stora hf.co-modellen ligger först – den ska inte väljas när mindre lokala modeller finns.
    res.end(
      JSON.stringify({
        models: [
          { name: "hf.co/huge/Abliterated-27B-GGUF:Q4_K_M", size: 1 },
          { name: "chill-ai:thinker", size: 1 },
          { name: "chill-ai:coder", size: 1 },
          { name: "qwen3.5:9b", size: 1 },
        ],
      })
    );
    return;
  }
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const payload = JSON.parse(body || "{}");
    localModelsRequested.push(payload.model);
    const sys = String(payload.messages?.[0]?.content || "");
    let content;
    if (sys.includes("planner")) content = JSON.stringify({ steps: ["skriv filen"] });
    else if (String(payload.messages?.slice(-1)[0]?.content || "").includes("TOOL RESULT")) content = JSON.stringify({ action: "done", summary: "Klar lokalt." });
    else content = JSON.stringify({ action: "tool", tool: "write_file", args: { path: "lokalt.txt", content: "fallback" } });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: payload.model, message: { role: "assistant", content } }));
  });
});

await new Promise((r) => online.listen(0, "127.0.0.1", r));
await new Promise((r) => local.listen(0, "127.0.0.1", r));
const workdir = path.join(tmp, "work");
await fs.mkdir(workdir);
const events = [];
try {
  const result = await runAgent({
    config: {
      online: { enabled: true, baseURL: `http://127.0.0.1:${online.address().port}/v1`, apiKey: "k", model: "free/model:free" },
      ollama: { base: `http://127.0.0.1:${local.address().port}` },
      // Rollvalen är online-modeller – reserven ska ändå välja lokala standardmodeller.
      models: {
        planner: "online:openrouter:~recursive/flint-latest:free",
        coder: "online:openrouter:~recursive/flint-latest:free",
        thinker: "online:openrouter:~recursive/flint-latest:free",
        overseer: "online:openrouter:~recursive/flint-latest:free",
      },
      onlineFallback: true,
      maxSteps: 6,
      saveSessions: false,
      saveTrainingData: false,
      autoLearn: false,
      commandTimeoutMs: 10000,
      maxOutputChars: 3000,
    },
    task: "Skriv lokalt.txt.",
    cwd: workdir,
    onEvent: (e) => events.push(e),
  });
  assert.equal(await fs.readFile(path.join(workdir, "lokalt.txt"), "utf8"), "fallback");
  assert.equal(result.summary, "Klar lokalt.");
  assert.ok(events.some((e) => e.type === "fallback" && /Lokal|fallback|lokal/i.test(e.message || "")), "ska visa fallback-händelse");
  assert.ok(localModelsRequested.length > 0, "lokala modellen ska ha anropats");
  assert.ok(localModelsRequested.every((m) => !/^hf\.co\//i.test(m)), "stora hf.co-modellen ska inte väljas: " + localModelsRequested.join(", "));
  assert.ok(localModelsRequested.some((m) => /^chill-ai:/.test(m)), "chill-ai-modell ska väljas: " + localModelsRequested.join(", "));
  const quota = JSON.parse(await fs.readFile(process.env.CHILL_QUOTA_FILE, "utf8"));
  assert.ok(quota.providers.online?.byStatus?.["429"] >= 1, "429 ska bokföras i kvoten");
  assert.ok(quota.providers.ollama?.requests >= 1, "lokala anrop ska bokföras");
  // Dygnskvot (free-models-per-day) ska ge cooldown till nästa UTC-midnatt, inte bara 1 timme.
  const until = Date.parse(quota.providers.online?.cooldownUntil || "");
  const now = Date.now();
  const nextMidnight = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
  assert.ok(until > now, "cooldown ska vara aktiv");
  assert.ok(until > now + 50 * 1000, "cooldown ska vara minst en minut");
  assert.ok(until <= nextMidnight + 5 * 60 * 1000, "dygnskvot ska pausa till nästa UTC-midnatt, inte längre");
  console.log("OK – online 429 -> lokal fallback + kvotbokföring");
} finally {
  online.close();
  local.close();
  delete process.env.CHILL_QUOTA_FILE;
}
