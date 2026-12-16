// Webbläge: chill web – chatt med Chill AI i webbläsaren.
import http from "node:http";
import { runChunkedTask, makePlan } from "./agent.mjs";
import { maybeAutoTrain } from "./autotrain.mjs";
import { AbortError, makeLLM, ollamaBase, listModels } from "./ollama.mjs";
import { bold, cyan, dim, green, red } from "./ui.mjs";
import { loadSessions } from "./sessions.mjs";
import { loadLessons } from "./lessons.mjs";

const PAGE = `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chill AI</title>
<style>
  body { margin:0; font-family: "Cascadia Mono", Consolas, "Courier New", monospace; background:#050505; color:#b8ffb8; background-image: repeating-linear-gradient(0deg, rgba(0,0,0,.28) 0 1px, transparent 1px 3px); }
  header { padding:14px 20px; border-bottom:2px solid #33ff33; color:#33ff33; font-weight:bold; }
  header span { color:#66ff66; }
  #log { padding:16px 20px 160px; white-space:pre-wrap; }
  .line { margin:2px 0; }
  .user { color:#00ffff; margin-top:14px; font-weight:bold; }
  .plan { color:#ffff00; }
  .tool { color:#ff00ff; }
  .ok { color:#33ff33; }
  .fail { color:#ff3333; }
  .ask { color:#ffaa00; }
  .answer { color:#aaaaaa; }
  .sub { color:#00ffff; }
  .warn { color:#ffaa00; }
  .done { color:#33ff33; font-weight:bold; }
  .cmd { color:#ffff00; font-weight:bold; }
  .dim { color:#888888; }
  #cmds { display:flex; gap:8px; padding:10px 20px; background:#0a0a0a; border-top:1px solid #333; flex-wrap:wrap; }
  #cmds button { background:#111111; color:#c8c8c8; border:1px solid #444444; border-radius:2px; padding:6px 12px; font:inherit; cursor:pointer; }
  #cmds button:hover { background:#222222; color:#ffffff; }
  #bar { position:fixed; bottom:0; left:0; right:0; display:flex; gap:8px; padding:12px 20px; background:#0a0a0a; border-top:1px solid #333; align-items:center; }
  #task { flex:1; background:#111111; border:1px solid #444444; color:#c8c8c8; padding:10px; border-radius:2px; font:inherit; resize:none; height:48px; }
  #task:focus { outline:none; border-color:#33ff33; }
  #send { background:#006600; color:#00ff00; border:0; border-radius:2px; padding:0 22px; font:inherit; cursor:pointer; }
  #send:disabled { opacity:.5; cursor:default; }
  #stop { background:#660000; color:#ff8888; border:0; border-radius:2px; padding:0 18px; font:inherit; cursor:pointer; }
  #stop:disabled { opacity:.4; cursor:default; }
  #model, #mode { background:#111111; border:1px solid #444444; color:#c8c8c8; border-radius:2px; font:inherit; padding:0 10px; cursor:pointer; }
  #model { max-width:220px; }
</style>
</head>
<body>
<header>Chill AI <span>Made By GaGGo</span></header>
<div id="log"></div>
<div id="cmds">
  <button id="cmd-plan" title="/plan">Plan</button>
  <button id="cmd-sessions" title="/sessions">Sessions</button>
  <button id="cmd-lessons" title="/lessons">Lärdomar</button>
  <button id="cmd-auto" title="/auto">Auto</button>
  <button id="cmd-safe" title="/safe">Safe</button>
  <button id="cmd-check" title="/check">Check</button>
  <button id="cmd-exit" title="/exit">Avsluta</button>
</div>
<div id="bar">
  <select id="model" title="Modell"></select>
  <button id="mode" title="Växla mellan Build och Plan">Build</button>
  <textarea id="task" placeholder="Beskriv uppgiften… (Enter = kör)"></textarea>
  <button id="send">Kör</button>
  <button id="stop" disabled>Stopp</button>
</div>
<script>
const log = document.getElementById("log");
const input = document.getElementById("task");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const modelSel = document.getElementById("model");
const modeBtn = document.getElementById("mode");
let busy = false;
let streamLine = null;
let controller = null;
let mode = "build";

modeBtn.addEventListener("click", () => {
  mode = mode === "build" ? "plan" : "build";
  modeBtn.textContent = mode === "build" ? "Build" : "Plan";
  modeBtn.classList.toggle("plan", mode === "plan");
});

const cmdPlanBtn = document.getElementById("cmd-plan");
const cmdSessionsBtn = document.getElementById("cmd-sessions");
const cmdLessonsBtn = document.getElementById("cmd-lessons");
const cmdAutoBtn = document.getElementById("cmd-auto");
const cmdSafeBtn = document.getElementById("cmd-safe");
const cmdCheckBtn = document.getElementById("cmd-check");
const cmdExitBtn = document.getElementById("cmd-exit");

cmdPlanBtn.addEventListener("click", () => {
  mode = "plan";
  modeBtn.textContent = "Plan";
  modeBtn.classList.add("plan");
});

cmdSessionsBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/sessions");
    const data = await res.json();
    const sessions = data.sessions || [];
    if (!sessions.length) { addLine("Inga sparade sessioner."); return; }
    addLine("Sessions (" + sessions.length + "):", "cmd");
    sessions.forEach((s) => addLine("  " + (s.id || "?") + "  " + String(s.task || "").replace(/\s+/g, " ").slice(0, 80)));
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdLessonsBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/lessons");
    const data = await res.json();
    const lessons = data.lessons || [];
    if (!lessons.length) { addLine("Inga lärdomar sparade."); return; }
    addLine("Lärdomar (" + lessons.length + "):", "cmd");
    lessons.forEach((l) => addLine("  " + String(l).replace(/\s+/g, " ").slice(0, 120)));
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdAutoBtn.addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: true }) });
  addLine("Autopilot på.");
});

cmdSafeBtn.addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: false }) });
  addLine("Autopilot av - frågar före varje steg.");
});

cmdCheckBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/check");
    const data = await res.json();
    if (data.text) addLine(data.text);
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdExitBtn.addEventListener("click", () => { window.close(); });

async function loadModels() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    modelSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = "Standardmodell";
    modelSel.appendChild(def);
    (data.models || []).forEach((m) => {
      const o = document.createElement("option");
      o.value = m;
      o.textContent = m;
      modelSel.appendChild(o);
    });
  } catch (err) {}
}
loadModels();

function addLine(text, cls) {
  const div = document.createElement("div");
  div.className = "line " + (cls || "");
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

function render(e) {
  switch (e.type) {
    case "plan":
      addLine("Plan:", "plan");
      (e.steps || []).forEach((s, i) => addLine("  " + (i + 1) + ". " + s, "plan"));
      break;
    case "tool":
      addLine("⚙ " + e.tool + " " + JSON.stringify(e.args || {}), "tool");
      break;
    case "tool_result":
      addLine((e.ok ? "✓ " : "✗ ") + String(e.result || "").split("\\n").slice(0, 3).join("\\n"), e.ok ? "ok" : "fail");
      break;
    case "ask":
      addLine("? frågar tänkaren: " + e.question, "ask");
      streamLine = null;
      break;
    case "token":
      if (!streamLine) streamLine = addLine("→ ", "answer");
      streamLine.textContent += e.text;
      log.scrollTop = log.scrollHeight;
      break;
    case "ask_answer":
      if (streamLine) streamLine = null;
      else addLine("→ " + e.answer, "answer");
      break;
    case "subagent":
      addLine("↳ " + (e.tasks || []).length + " subagenter startas", "sub");
      (e.tasks || []).forEach((t, i) => addLine("  [" + (i + 1) + "] " + t, "sub"));
      break;
    case "sub_tool":
      addLine("  [" + (e.subIndex || 1) + "] ⚙ " + e.tool, "sub");
      break;
    case "subagent_result":
      addLine("↳ " + e.summary, "sub");
      break;
    case "image":
      addLine("🖼 bild: " + e.path, "tool");
      break;
    case "warn":
      addLine("⚠ " + e.message, "warn");
      break;
    case "done":
      addLine("Klart: " + e.summary, "done");
      break;
    case "error":
      addLine("✗ " + e.message, "fail");
      break;
    case "end":
      busy = false; sendBtn.disabled = false; stopBtn.disabled = true; input.focus();
      input.placeholder = "Tråden är kvar – fortsätt skriva… (Enter = kör)";
      break;
  }
}

async function submit() {
  const task = input.value.trim();
  if (!task || busy) return;
  busy = true; sendBtn.disabled = true; stopBtn.disabled = false;
  addLine("chill> " + task, "user");
  input.value = "";
  streamLine = null;
  controller = new AbortController();
  try {
    const res = await fetch("/api/task", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task: task, mode: mode, model: modelSel.value }),
      signal: controller.signal
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\\n\\n")) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = chunk.split("\\n").find((l) => l.startsWith("data: "));
        if (line) { try { render(JSON.parse(line.slice(6))); } catch (err) {} }
      }
    }
  } catch (err) {
    if (err.name === "AbortError") addLine("⛔ Avbruten – tråden är kvar.", "warn");
    else addLine("✗ " + err.message, "fail");
  }
  controller = null;
  busy = false; sendBtn.disabled = false; stopBtn.disabled = true; input.focus();
}

stopBtn.addEventListener("click", () => {
  if (controller) controller.abort();
});

sendBtn.addEventListener("click", submit);
input.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); submit(); }
});
input.focus();
</script>
</body>
</html>`;

export function startWeb({ config, cwd, port = 4646 }) {
  // Modeller som går att välja i webbgränssnittet.
  const availableModels = async () => {
    if (config.online?.enabled) {
      const m = makeLLM(config).models;
      return [...new Set([m.planner, m.coder].filter(Boolean))];
    }
    try {
      const res = await fetch(`${ollamaBase(config)}/api/tags`);
      const data = await res.json();
      return (data.models || []).map((m) => m.name);
    } catch {
      return [];
    }
  };
  const withModel = (cfg, model) => {
    if (!model) return cfg;
    const next = { ...cfg, models: { ...cfg.models, planner: model, coder: model } };
    if (cfg.online?.enabled) next.online = { ...cfg.online, model };
    return next;
  };

  // Statusrad för /api/check (samma kontroll som chill --check).
  const checkStatus = async () => {
    if (config.online?.enabled) {
      const llm = makeLLM(config);
      const models = [...new Set([llm.models.planner, llm.models.coder].filter(Boolean))];
      const hasKey = Boolean(llm.apiKey);
      const lines = [];
      lines.push(`Online: ${llm.providerName ? llm.providerName + " - " : ""}${llm.baseURL || "(baseURL saknas)"}`);
      lines.push(`  ${hasKey ? "✓" : "?"} API-nyckel (${llm.apiKeyEnv})${hasKey ? "" : " saknas"}`);
      if (!models.length) lines.push("  Ingen modell vald - sätt online.model i config.json");
      else lines.push(`  Modeller: ${models.join(", ")}`);
      return lines.join("\n");
    }
    const base = ollamaBase(config);
    let models = [];
    try { models = await listModels(base); } catch {}
    const lines = [`Ollama: ${base}`];
    if (!models.length) {
      lines.push("  Inga modeller installerade");
    } else {
      lines.push(`  Modeller: ${models.map((m) => m.name).join(", ")}`);
      for (const [role, name] of [["planner", config.models?.planner], ["coder", config.models?.coder]]) {
        if (!name) continue;
        const found = models.some((m) => m.name === name || m.name.split(":")[0] === name.split(":")[0]);
        lines.push(`  ${found ? "✓" : "?"} ${role}: ${name}` + (found ? "" : `  (saknas - kör: ollama pull ${name})`));
      }
    }
    return lines.join("\n");
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(PAGE);
        return;
      }
      if (req.method === "GET" && req.url === "/api/models") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ models: await availableModels() }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/sessions") {
        const sessions = await loadSessions(20);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ sessions }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/lessons") {
        const lessons = await loadLessons(200);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ lessons }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/check") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ text: await checkStatus() }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/toggle") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const parsed = JSON.parse(body);
          if (parsed.key === "autopilot") config.autopilot = Boolean(parsed.value);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, autopilot: config.autopilot }));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/task") {
        let body = "";
        for await (const chunk of req) body += chunk;
        let task = "";
        let mode = "build";
        let model = "";
        try {
          const parsed = JSON.parse(body);
          task = String(parsed.task ?? "").trim();
          mode = parsed.mode === "plan" ? "plan" : "build";
          model = String(parsed.model ?? "").trim();
        } catch {}
        if (!task) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"task krävs"}');
          return;
        }
        const runConfig = withModel(config, model);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const send = (obj) => {
          try {
            res.write(`data: ${JSON.stringify(obj)}\n\n`);
          } catch {}
        };
        // Plan-läge: visa bara planen, kör inget.
        if (mode === "plan") {
          try {
            const llm = makeLLM(runConfig);
            const plannerModel = llm.models.planner || llm.models.coder || "qwen3.5:9b";
            send({ type: "status", message: `Planerar med ${plannerModel}…` });
            const plan = await makePlan({ llm, model: plannerModel, task, cwd });
            send({ type: "plan", steps: plan.steps });
            send({
              type: "end",
              summary: plan.steps.length ? `Plan med ${plan.steps.length} steg – inget kördes (plan-läge).` : "Ingen plan kunde skapas.",
            });
          } catch (err) {
            send({ type: "error", message: err.message });
            send({ type: "end" });
          }
          res.end();
          return;
        }
        // Stoppknapp: om klienten kopplar ner avbryts körningen.
        const controller = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) controller.abort();
        });
        try {
          const result = await runChunkedTask({ config: runConfig, task, cwd, onEvent: send, signal: controller.signal });
          send({ type: "end", summary: result.summary });
          try {
            await maybeAutoTrain(config);
          } catch {}
        } catch (err) {
          send({ type: "error", message: err instanceof AbortError ? "Avbruten." : err.message });
          send({ type: "end" });
        }
        res.end();
        return;
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("404");
    } catch (err) {
      try {
        res.writeHead(500);
        res.end(err.message);
      } catch {}
    }
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") console.log(red(`  Port ${port} är upptagen – kör med --port <annan>`));
    else console.log(red(`  ${err.message}`));
    process.exitCode = 1;
  });

  server.listen(port, "127.0.0.1", () => {
    console.log("");
    console.log(`  ${bold(green("Chill AI web"))} ${dim("kör på")} ${cyan(`http://127.0.0.1:${port}`)}`);
    console.log(dim(`  Arbetskatalog: ${cwd}`));
    console.log(dim("  Stoppa med Ctrl+C."));
    console.log("");
  });
  return server;
}
