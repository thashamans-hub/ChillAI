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
const local = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/tags") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ models: [{ name: "local-mock:latest", size: 1 }] }));
    return;
  }
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const payload = JSON.parse(body || "{}");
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
      models: { planner: "qwen3.5:9b", coder: "qwen2.5-coder:14b" },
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
  const quota = JSON.parse(await fs.readFile(process.env.CHILL_QUOTA_FILE, "utf8"));
  assert.ok(quota.providers.online?.byStatus?.["429"] >= 1, "429 ska bokföras i kvoten");
  assert.ok(quota.providers.ollama?.requests >= 1, "lokala anrop ska bokföras");
  console.log("OK – online 429 -> lokal fallback + kvotbokföring");
} finally {
  online.close();
  local.close();
  delete process.env.CHILL_QUOTA_FILE;
}
