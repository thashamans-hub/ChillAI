// Test: online-läget mot ett OpenAI-kompatibelt API (mockad server).
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../lib/agent.mjs";
import { makeLLM } from "../lib/ollama.mjs";

let executorCall = 0;
let seenAuth = null;
const seenAuths = [];
let seenModel = null;
let seenImage = false;

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    seenAuth = req.headers.authorization;
    seenAuths.push(seenAuth);
    const payload = JSON.parse(body || "{}");
    if (seenAuth === "Bearer bad-key") {
      // Simulerar slut på kvoten för första nyckeln.
      res.statusCode = 429;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "quota exceeded" }));
      return;
    }
    seenModel = payload.model;
    if (JSON.stringify(payload.messages).includes("image_url")) seenImage = true;

    const sys = payload.messages?.[0]?.content;
    const sysText = Array.isArray(sys) ? sys.map((p) => p.text || "").join(" ") : String(sys || "");
    let content;
    if (sysText.startsWith("You are Chill AI's planner")) {
      content = JSON.stringify({ steps: ["titta på bilden", "skapa filen"] });
    } else {
      executorCall++;
      content = JSON.stringify(
        executorCall === 1
          ? { action: "tool", tool: "view_image", args: { path: "pixel.png" } }
          : executorCall === 2
            ? { action: "tool", tool: "write_file", args: { path: "online.txt", content: "via online" } }
            : { action: "done", summary: "Klart online." }
      );
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: payload.model, choices: [{ message: { role: "assistant", content } }] }));
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const workdir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-online-test-"));
await fs.writeFile(
  path.join(workdir, "pixel.png"),
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
);

try {
  const result = await runAgent({
    config: {
      online: { enabled: true, baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "test-key", model: "mock-online" },
      maxSteps: 6,
      saveSessions: false,
      saveTrainingData: false,
      autoLearn: false,
      commandTimeoutMs: 10000,
      maxOutputChars: 3000,
    },
    task: "Skapa online.txt.",
    cwd: workdir,
    onEvent: () => {},
  });

  assert.equal(await fs.readFile(path.join(workdir, "online.txt"), "utf8"), "via online");
  assert.equal(result.summary, "Klart online.");
  assert.equal(seenAuth, "Bearer test-key", "API-nyckeln ska skickas som bearer");
  assert.equal(seenModel, "mock-online");
  assert.equal(seenImage, true, "bilden ska skickas som image_url-del i OpenAI-format");

  // Leverantörsmallar: rätt baseURL och nyckelvariabel, men explicit config vinner.
  const hf = makeLLM({ online: { enabled: true, provider: "huggingface", model: "x" } });
  assert.equal(hf.baseURL, "https://router.huggingface.co/v1");
  assert.equal(hf.apiKeyEnv, "HF_TOKEN");
  assert.equal(hf.providerName, "Hugging Face");
  const custom = makeLLM({ online: { enabled: true, provider: "groq", baseURL: "http://localhost:9999/v1" } });
  assert.equal(custom.baseURL, "http://localhost:9999/v1", "explicit baseURL vinner över mallen");
  const lm = makeLLM({ online: { enabled: true, provider: "lmstudio" } });
  assert.equal(lm.baseURL, "http://127.0.0.1:1234/v1");

  // Nyckelrotation: första nyckeln får 429, nästa används automatiskt.
  seenAuths.length = 0;
  await runAgent({
    config: {
      online: { enabled: true, baseURL: `http://127.0.0.1:${port}/v1`, apiKeys: ["bad-key", "good-key"], model: "mock-online" },
      maxSteps: 4,
      saveSessions: false,
      saveTrainingData: false,
      autoLearn: false,
      commandTimeoutMs: 10000,
      maxOutputChars: 3000,
    },
    task: "Fortsätt.",
    cwd: workdir,
    onEvent: () => {},
  });
  assert.ok(seenAuths.includes("Bearer bad-key"), "första nyckeln ska ha provats");
  assert.ok(seenAuths.includes("Bearer good-key"), "andra nyckeln ska ha använts efter 429");
  console.log("OK – nyckelrotation: 429 på första nyckeln byter automatiskt till nästa");
  console.log("OK – online-läget fungerar: auth, modell och bilddelar i OpenAI-format");
} finally {
  server.close();
  await fs.rm(workdir, { recursive: true, force: true });
}
