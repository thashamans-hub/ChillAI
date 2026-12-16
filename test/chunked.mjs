// Test: stora uppgifter styckas upp när max-steg nås.
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { runChunkedTask } from "../lib/agent.mjs";

let plannerCalls = 0;
let executorCalls = 0;

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const payload = JSON.parse(body || "{}");
    const sys = payload.messages?.[0]?.content || "";
    let content;
    if (sys.startsWith("You are Chill AI's planner")) {
      plannerCalls++;
      content = JSON.stringify({ steps: ["titta först", "gör klart"] });
    } else {
      executorCalls++;
      content = JSON.stringify(
        executorCalls === 1
          ? { action: "tool", tool: "list_dir", args: { path: "." } }
          : { action: "done", summary: "Klart efter styckning." }
      );
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: payload.model, message: { role: "assistant", content } }));
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const workdir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-chunk-test-"));

const events = [];
try {
  const result = await runChunkedTask({
    config: {
      ollama: { base: `http://127.0.0.1:${port}` },
      models: { planner: "mock-thinker", coder: "mock-coder" },
      maxSteps: 1,
      maxContinuations: 1,
      saveSessions: false,
      saveTrainingData: false,
      autoLearn: false,
      commandTimeoutMs: 10000,
      maxOutputChars: 2000,
    },
    task: "En stor uppgift.",
    cwd: workdir,
    onEvent: (e) => events.push(e),
  });

  assert.equal(result.summary, "Klart efter styckning.");
  assert.equal(plannerCalls, 2, "uppgiften ska ha planerats om i fortsättningen");
  assert.equal(result.steps, 2, "två etapper à ett steg");
  assert.ok(events.some((e) => e.type === "status" && /Styckar/.test(e.message)));
  console.log("OK – uppgiften styckades upp och fortsatte med färsk kontext");
} finally {
  server.close();
  await fs.rm(workdir, { recursive: true, force: true });
}
