// Smoke-test: kör hela agentloopen mot en mockad Ollama-server + verktygstester.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../lib/agent.mjs";
import { executeTool } from "../lib/tools.mjs";

// Flöde som testas:
//   ask -> tänkaren svarar (streamat)
//   subagent (2 st parallellt) -> varje hjälpagent skriver sin fil och blir klar
//   run (exit 1, ska bli "failed") -> done
const executorReplies = [
  { action: "ask", question: "Vilka filnamn ska jag använda?" },
  { action: "tool", tool: "view_image", args: { path: "pixel.png" } },
  { action: "tool", tool: "subagent", args: { tasks: ["Skapa a.txt med bokstaven A.", "Skapa b.txt med bokstaven B."] } },
  { action: "tool", tool: "run", args: { command: "exit 1" } },
  { action: "tool", tool: "run", args: { command: "exit 1" } },
  { action: "tool", tool: "run", args: { command: "exit 1" } },
  { action: "done", summary: "Klart via sub-agenterna." },
];
let executorCall = 0;
let thinkerCalls = 0;
let imagesSeen = false;
let skillsSeen = false;
const subCounters = { a: 0, b: 0 };

const server = http.createServer((req, res) => {
  if (req.method === "GET" || req.method === "HEAD") {
    if (req.url === "/missing") {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }
    if (req.url === "/fake.zip") {
      res.setHeader("content-type", "text/html");
      res.end("<html>fel sida</html>");
      return;
    }
    if (req.url === "/download.php") {
      res.setHeader("content-type", "text/html");
      res.end("<html>lander</html>");
      return;
    }
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Hej från web");
    return;
  }
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const payload = JSON.parse(body || "{}");
    const sys = payload.messages?.[0]?.content || "";
    if (payload.messages?.some((m) => Array.isArray(m.images) && m.images.length)) imagesSeen = true;
    if (payload.messages?.some((m) => String(m.content).includes("SKILL: test-skill"))) skillsSeen = true;

    // Tänkaren streamas: svara som NDJSON-rader.
    if (payload.stream) {
      thinkerCalls++;
      const answer = "Använd a.txt och b.txt och fortsätt.";
      let ndjson = "";
      for (const part of [answer.slice(0, 12), answer.slice(12)]) {
        ndjson += JSON.stringify({ model: payload.model, message: { role: "assistant", content: part }, done: false }) + "\n";
      }
      ndjson += JSON.stringify({ model: payload.model, message: { role: "assistant", content: "" }, done: true }) + "\n";
      res.setHeader("content-type", "application/x-ndjson");
      res.end(ndjson);
      return;
    }

    let content;
    if (sys.startsWith("You are Chill AI's planner")) {
      content = JSON.stringify({ steps: ["Skapa a.txt och b.txt parallellt", "Verifiera"] });
    } else if (sys.startsWith("You are Chill AI's thinker")) {
      thinkerCalls++;
      content = "Använd a.txt och b.txt och fortsätt.";
    } else if (sys.startsWith("You are Chill AI's overseer")) {
      content = JSON.stringify({ verdict: "ok", steps: ["Skapa a.txt och b.txt parallellt", "Verifiera"], notes: "planen ar bra", score: 100, issues: [], followUp: "" });
    } else if (sys.startsWith("You are Chill AI's sub-agent")) {
      // Titta på uppgiftstexten (inte verktygslistan, som kan innehålla exempel med a.txt).
      const taskText = payload.messages.map((m) => String(m.content || "")).find((c) => /Skapa [ab]\.txt/.test(c)) || "";
      const key = taskText.includes("b.txt") ? "b" : "a";
      subCounters[key]++;
      content = JSON.stringify(
        subCounters[key] === 1
          ? { action: "write_file", args: { path: `${key}.txt`, content: key.toUpperCase() } }
          : { action: "done", summary: `Klar med ${key}.txt` }
      );
    } else {
      content = JSON.stringify(executorReplies[Math.min(executorCall++, executorReplies.length - 1)]);
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: payload.model, message: { role: "assistant", content } }));
  });
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const workdir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-ai-test-"));
// En liten riktig PNG (1x1) för bildanalys-testet.
await fs.writeFile(
  path.join(workdir, "pixel.png"),
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
);
// Projektets skills ska laddas in i agentens kontext.
await fs.mkdir(path.join(workdir, ".chill", "skills"), { recursive: true });
await fs.writeFile(path.join(workdir, ".chill", "skills", "test-skill.md"), "Always mention the skill when answering.");
const config = {
  ollama: { base: `http://127.0.0.1:${port}` },
  models: { planner: "mock-thinker", coder: "mock-coder" },
  maxSteps: 8,
  subAgentMaxSteps: 4,
  maxParallelSubAgents: 4,
  commandTimeoutMs: 15000,
  maxOutputChars: 4000,
  saveSessions: false,
  saveTrainingData: false,
  autoLearn: false,
  oversight: true,
};

const events = [];
try {
  const result = await runAgent({
    config,
    task: "Skapa a.txt och b.txt och verifiera.",
    cwd: workdir,
    onEvent: (e) => events.push(e),
  });

  assert.equal(await fs.readFile(path.join(workdir, "a.txt"), "utf8"), "A");
  assert.equal(await fs.readFile(path.join(workdir, "b.txt"), "utf8"), "B");
  assert.equal(result.summary, "Klart via sub-agenterna.");
  const subs = result.toolLog.filter((t) => t.tool === "subagent");
  assert.equal(subs.length, 2, "båda sub-agenterna ska loggas");
  assert.ok(subs.every((t) => t.ok));
  assert.equal(result.toolLog.at(-1).ok, false, "exit-kod 1 ska markeras som misslyckat");
  assert.equal(
    events.filter((e) => e.type === "tool" && e.tool === "run").length,
    2,
    "tredje identiska misslyckade körningen ska blockeras"
  );
  assert.ok(events.some((e) => e.type === "warn" && /blockerad/i.test(e.message)));
  assert.equal(subCounters.a, 2);
  assert.equal(subCounters.b, 2);
  assert.equal(thinkerCalls, 2, "frågan + den automatiska rådfrågningen ska gå till tänkaren");
  assert.ok(events.some((e) => e.type === "plan"));
  assert.ok(events.some((e) => e.type === "overseer"), "oversittaren ska granska planen");
  assert.ok(events.some((e) => e.type === "ask"));
  assert.ok(events.some((e) => e.type === "token"), "tänkarens svar ska streamas");
  assert.ok(events.some((e) => e.type === "ask_answer"));
  assert.equal(events.filter((e) => e.type === "subagent_result").length, 2);
assert.equal(events.filter((e) => e.type === "subagent_start").length, 2, "varje subagent ska annonsera start");
assert.equal(events.filter((e) => e.type === "subagent_done" && e.ok).length, 2, "varje subagent ska bli klar");
assert.ok(events.filter((e) => e.type === "subagent_start").every((e) => e.subId && e.parentId), "subagent-trädet ska ha id och förälder");
  assert.ok(events.some((e) => e.type === "tool_result" && e.ok === false));
  assert.ok(events.some((e) => e.type === "image"), "bilden ska ha skickats till modellen");
  assert.equal(imagesSeen, true, "mocken ska ha tagit emot bilddata");
  assert.equal(skillsSeen, true, "skills ska ha laddats in i kontexten");

  // --- Direkta verktygstester ---
  const patch = "@@ -1 +1,2 @@\n-Hej från Chill AI\n+Hej från Chill AI\n+Rad 2";
  await executeTool(workdir, "write_file", { path: "hello.txt", content: "Hej från Chill AI" }, config);
  await executeTool(workdir, "apply_patch", { path: "hello.txt", patch }, config);
  assert.equal(await fs.readFile(path.join(workdir, "hello.txt"), "utf8"), "Hej från Chill AI\nRad 2");

  await executeTool(workdir, "remember", { note: "Projektet använder Node 26." }, config);
  assert.match(await fs.readFile(path.join(workdir, "CHILL.md"), "utf8"), /Node 26/);

  const fetched = await executeTool(workdir, "web_fetch", { url: `http://127.0.0.1:${port}/` }, config);
  assert.match(fetched, /Hej från web/);
  await assert.rejects(
    () => executeTool(workdir, "web_fetch", { url: `http://127.0.0.1:${port}/missing` }, config),
    /HTTP 404/
  );

  // "Mjuka" PowerShell-fel ska ge exit-kod 1 tack vare ErrorActionPreference=Stop.
  const badRead = await executeTool(workdir, "run", { command: "Get-Content 'finns-inte.txt'" }, config);
  assert.match(badRead, /exit-kod: 1/);

  // En HTML-sida som låtsas vara en zip ska stoppas av länkkontrollen.
  await assert.rejects(
    () =>
      executeTool(
        workdir,
        "run",
        { command: `Invoke-WebRequest -Uri 'http://127.0.0.1:${port}/fake.zip' -OutFile x.zip` },
        config
      ),
    /HTML|webbsida/
  );

  // Även när URL:en inte slutar på filändelse: -OutFile avgör att det ska bli en binär fil.
  await assert.rejects(
    () =>
      executeTool(
        workdir,
        "run",
        { command: `Invoke-WebRequest -Uri 'http://127.0.0.1:${port}/download.php' -OutFile hatari_setup.exe` },
        config
      ),
    /HTML|webbsida/
  );

  await executeTool(workdir, "run", { command: "git init -q" }, config);
  const gitOut = await executeTool(workdir, "git", { args: ["status", "--short"] }, config);
  assert.match(gitOut, /exit-kod: 0/);

  // Plugin-verktyg: laddas fran CHILL_TOOLS_DIRS.
  const pluginDir = path.join(workdir, "plugins-test");
  await fs.mkdir(pluginDir, { recursive: true });
  await fs.writeFile(
    path.join(pluginDir, "echo.mjs"),
    'export default { name: "echo_plugin", description: "Ekar text", run: async (args) => "plugin: " + args.text };'
  );
  process.env.CHILL_TOOLS_DIRS = pluginDir;
  assert.equal(await executeTool(workdir, "echo_plugin", { text: "hej" }, config), "plugin: hej");
  delete process.env.CHILL_TOOLS_DIRS;

  // Säkerhetsskanning: fungerar oavsett om trivy finns (annars ett tydligt fel).
  try {
    const scan = await executeTool(workdir, "security_scan", {}, config);
    assert.match(scan, /trivy/);
  } catch (err) {
    assert.match(err.message, /trivy/);
  }

  await assert.rejects(() => executeTool(workdir, "run", { command: "format c:" }, config), /Säkerhetsspärren/);
  await assert.rejects(
    () => executeTool(workdir, "run", { command: "Invoke-WebRequest -Uri 'http://127.0.0.1:1/nope' -OutFile x.zip" }, config),
    /avbröts|svarar inte/
  );

  // Datorstyrning: bara ofarliga verktyg testas (inga musklick/tangenttryck).
  const wins = await executeTool(workdir, "windows", {}, config);
  assert.equal(typeof wins, "string");
  const shot = await executeTool(workdir, "screenshot", { path: "test-shot.png" }, config);
  assert.match(shot, /Skärmbild sparad/);
  await fs.rm(path.join(workdir, "test-shot.png"), { force: true });
  const clip = await executeTool(workdir, "clipboard", {}, config);
  assert.equal(typeof clip, "string");

  // Bilder/filer: metadata och att binärfiler inte läses som text.
  const info = await executeTool(workdir, "file_info", { path: "pixel.png" }, config);
  assert.match(info, /dimensioner: 1x1 px/);
  await assert.rejects(() => executeTool(workdir, "read_file", { path: "pixel.png" }, config), /binär/);

  // Stoppknapp: en avbruten signal ska stoppa körningen.
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => runAgent({ config, task: "Avbryt mig", cwd: workdir, signal: ac.signal, onEvent: () => {} }),
    /Avbruten/
  );

  console.log("OK – plan → ask(streamad tänkare) → 2 parallella subagenter → misslyckat kommando → done");
  console.log("OK – verktyg: apply_patch, remember, web_fetch, git, säkerhetsspärr, URL-koll");
  console.log("OK – datorstyrning: windows, screenshot, clipboard (utan att röra mus/tangentbord)");
} finally {
  server.close();
  await fs.rm(workdir, { recursive: true, force: true });
}
