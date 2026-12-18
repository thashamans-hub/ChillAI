// Webbläge: chill web – chatt med Chill AI i webbläsaren.
import http from "node:http";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { runChunkedTask, makePlan } from "./agent.mjs";
import { maybeAutoTrain } from "./autotrain.mjs";
import { AbortError, makeLLM, ollamaBase, listModels, ONLINE_PROVIDERS } from "./ollama.mjs";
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
  :root {
    --bg:#06110a; --panel:#0b2113; --panel2:#102c1a; --line:#1f4a2f;
    --lime:#7cf03d; --green:#4ade80; --purple:#c084fc; --amber:#fbbf24;
    --text:#e9ffe9; --dim:#8fb79a;
  }
  * { box-sizing:border-box; }
  html, body { height:100%; }
  body { margin:0; font-family:"Segoe UI", system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text);
    background-image:
      radial-gradient(1200px 600px at 85% -10%, rgba(124,240,61,.10), transparent 60%),
      radial-gradient(900px 500px at -10% 110%, rgba(192,132,252,.08), transparent 60%),
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'%3E%3Cg fill='none' stroke='%234ade80' stroke-opacity='0.05' stroke-width='1.5'%3E%3Cpath d='M70 25c-22 20-22 50 0 70 22-20 22-50 0-70z'/%3E%3Cpath d='M70 35v55'/%3E%3Cpath d='M70 50l-14-12M70 60l16-14M70 72l-16-14'/%3E%3C/g%3E%3C/svg%3E");
    background-attachment:fixed;
  }
  #app { display:flex; flex-direction:column; height:100vh; }
  header { display:flex; align-items:baseline; gap:10px; padding:16px 24px; background:linear-gradient(180deg, rgba(16,44,26,.92), rgba(11,33,19,.72)); border-bottom:1px solid var(--line); }
  header h1 { margin:0; font-size:20px; letter-spacing:.4px; color:var(--lime); }
  header h1 .leaf { margin-right:6px; filter:drop-shadow(0 0 8px rgba(124,240,61,.5)); }
  header span { color:var(--dim); font-size:13px; }
  .head-badge { margin-left:auto; font-size:12px; color:var(--dim); border:1px solid var(--line); border-radius:999px; padding:3px 10px; background:rgba(15,40,24,.6); }
  main { flex:1; overflow:auto; padding:18px 24px 8px; }
  #log { max-width:1100px; margin:0 auto; white-space:pre-wrap; font-size:14px; line-height:1.5; }
  .line { margin:5px 0; padding:7px 12px; border-left:3px solid transparent; border-radius:8px; background:rgba(255,255,255,.02); }
  .user { color:var(--lime); border-color:var(--lime); background:rgba(124,240,61,.07); margin-top:16px; font-weight:600; }
  .plan { color:#fde68a; border-color:var(--amber); background:rgba(251,191,36,.04); }
  .tool { color:var(--purple); border-color:var(--purple); }
  .ok { color:var(--green); border-color:var(--green); }
  .fail { color:#fca5a5; border-color:#ef4444; }
  .ask { color:var(--amber); border-color:var(--amber); }
  .answer { color:#dcffe6; border-color:#2e6b45; }
  .sub { color:#93c5fd; border-color:#60a5fa; }
  .warn { color:var(--amber); border-color:#f59e0b; }
  .done { color:var(--lime); border-color:var(--lime); font-weight:600; }
  .cmd { color:var(--purple); border-color:var(--purple); font-weight:600; }
  .dim { color:var(--dim); }
  #models-panel { padding:10px 24px 12px; background:var(--panel); border-top:1px solid var(--line); }
  .panel-label { max-width:1100px; margin:0 auto 8px; font-size:11px; text-transform:uppercase; letter-spacing:1.5px; color:var(--dim); }
  #models { display:flex; gap:8px; flex-wrap:wrap; max-width:1100px; margin:0 auto; }
  .model-chip { background:var(--panel2); color:var(--text); border:1px solid var(--line); border-radius:9px; padding:6px 12px; font:inherit; font-size:12px; cursor:pointer; transition:all .15s; }
  .model-chip:hover { border-color:var(--green); color:var(--green); }
  .model-chip.active { background:linear-gradient(135deg, rgba(124,240,61,.18), rgba(192,132,252,.14)); border-color:var(--lime); color:var(--lime); box-shadow:0 0 10px rgba(124,240,61,.18); }
  #cmds { display:flex; flex-wrap:wrap; gap:8px; padding:10px 24px; background:var(--panel); border-top:1px solid var(--line); }
  #cmds button { background:var(--panel2); color:var(--text); border:1px solid var(--line); border-radius:999px; padding:7px 14px; font:inherit; font-size:13px; cursor:pointer; transition:all .15s; }
  #cmds button:hover { border-color:var(--lime); color:var(--lime); transform:translateY(-1px); box-shadow:0 0 12px rgba(124,240,61,.22); }
  #cmds button.active { background:rgba(124,240,61,.15); border-color:var(--lime); color:var(--lime); }
  #bar { display:flex; gap:10px; padding:12px 24px 16px; background:var(--panel); border-top:1px solid var(--line); align-items:flex-end; }
  #model { display:none; }
  #mode { background:var(--panel2); border:1px solid var(--line); color:var(--text); border-radius:12px; height:52px; padding:0 16px; font:inherit; font-size:13px; cursor:pointer; transition:all .15s; white-space:nowrap; }
  #mode:hover { border-color:var(--green); }
  #mode.plan { background:rgba(251,191,36,.14); border-color:var(--amber); color:var(--amber); }
  #task { flex:1; min-height:52px; max-height:160px; background:var(--bg); border:1px solid var(--line); border-radius:12px; color:var(--text); padding:14px 16px; font:inherit; resize:vertical; }
  #task::placeholder { color:#5d7f68; }
  #task:focus { outline:none; border-color:var(--lime); box-shadow:0 0 0 3px rgba(124,240,61,.15); }
  #send { background:linear-gradient(135deg, #86efac, #22c55e); color:#04120a; font-weight:700; border:0; border-radius:12px; padding:0 26px; height:52px; font:inherit; cursor:pointer; transition:filter .15s; }
  #send:hover { filter:brightness(1.08); }
  #send:disabled { opacity:.5; cursor:default; }
  #stop { background:rgba(239,68,68,.14); color:#fca5a5; border:1px solid #7f1d1d; border-radius:12px; padding:0 18px; height:52px; font:inherit; cursor:pointer; }
  #stop:disabled { opacity:.4; cursor:default; }
  #online-panel { padding:12px 24px; background:var(--panel2); border-top:1px solid var(--line); }
  #online-panel.hidden { display:none; }
  #online-inner { max-width:1100px; margin:0 auto; display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  #online-provider { background:var(--bg); color:var(--text); border:1px solid var(--line); border-radius:10px; padding:8px 12px; font:inherit; }
  #online-key { flex:1; min-width:240px; background:var(--bg); border:1px solid var(--line); border-radius:10px; color:var(--text); padding:9px 12px; font:inherit; }
  #online-key:focus { outline:none; border-color:var(--lime); }
  #online-save, #online-fetch { background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:10px; padding:8px 14px; font:inherit; cursor:pointer; transition:all .15s; }
  #online-save:hover, #online-fetch:hover { border-color:var(--lime); color:var(--lime); }
  #online-status { font-size:12px; color:var(--dim); }
  #online-status.ok { color:var(--green); }
  #online-status.fail { color:#fca5a5; }
  #online-models { flex-basis:100%; display:flex; gap:8px; flex-wrap:wrap; max-height:150px; overflow:auto; }
  .model-chip.free { border-color:var(--green); }
  .model-chip .tag { color:var(--green); font-size:10px; margin-left:6px; text-transform:uppercase; letter-spacing:.5px; }
  ::-webkit-scrollbar { width:10px; height:10px; }
  ::-webkit-scrollbar-track { background:var(--bg); }
  ::-webkit-scrollbar-thumb { background:var(--line); border-radius:6px; }
  ::-webkit-scrollbar-thumb:hover { background:#2e6b45; }
</style>
</head>
<body>
<div id="app">
  <header>
    <h1><span class="leaf">🌿</span>Chill AI</h1>
    <span>Made By GaGGo</span>
    <div class="head-badge">🦎 lokal · Ollama</div>
  </header>
  <main><div id="log"></div></main>
  <section id="models-panel">
    <div class="panel-label">🌱 Modeller – klicka för att välja</div>
    <div id="models"></div>
  </section>
  <section id="online-panel" class="hidden">
    <div id="online-inner">
      <select id="online-provider" title="Leverantör"></select>
      <input id="online-key" type="password" placeholder="API-nyckel (sparas lokalt i ~/.chill)" autocomplete="off">
      <button id="online-save">Spara nyckel</button>
      <button id="online-fetch">Hämta modeller</button>
      <span id="online-status"></span>
      <div id="online-models"></div>
    </div>
  </section>
  <div id="cmds">
    <button id="cmd-plan" title="Visa bara planen">📋 Plan</button>
    <button id="cmd-sessions" title="Sparade sessioner">🗂 Sessions</button>
    <button id="cmd-lessons" title="Inlärda lärdomar">📚 Lärdomar</button>
    <button id="cmd-auto" title="Autopilot på">⚡ Auto</button>
    <button id="cmd-safe" title="Fråga före varje steg">🛡 Safe</button>
    <button id="cmd-check" title="Kontrollera modeller">✅ Check</button>
    <button id="cmd-online" title="Online-modeller och API-nycklar">🔑 Online</button>
    <button id="cmd-exit" title="Stäng fliken">🚪 Avsluta</button>
  </div>
  <div id="bar">
    <select id="model" title="Modell"></select>
    <button id="mode" title="Växla mellan Build och Plan">🌿 Build</button>
    <textarea id="task" placeholder="Beskriv uppgiften… (Enter = kör, Shift+Enter = ny rad)"></textarea>
    <button id="send">Kör</button>
    <button id="stop" disabled>Stopp</button>
  </div>
</div>
<script>
const log = document.getElementById("log");
const input = document.getElementById("task");
const sendBtn = document.getElementById("send");
const stopBtn = document.getElementById("stop");
const modelSel = document.getElementById("model");
const modelChips = document.getElementById("models");
const modeBtn = document.getElementById("mode");
let busy = false;
let streamLine = null;
let controller = null;
let mode = "build";
let onlineSelection = null;
let onlineProviders = [];

function setMode(next) {
  mode = next;
  modeBtn.textContent = mode === "build" ? "🌿 Build" : "📋 Plan";
  modeBtn.classList.toggle("plan", mode === "plan");
}
modeBtn.addEventListener("click", () => setMode(mode === "build" ? "plan" : "build"));

const cmdPlanBtn = document.getElementById("cmd-plan");
const cmdSessionsBtn = document.getElementById("cmd-sessions");
const cmdLessonsBtn = document.getElementById("cmd-lessons");
const cmdAutoBtn = document.getElementById("cmd-auto");
const cmdSafeBtn = document.getElementById("cmd-safe");
const cmdCheckBtn = document.getElementById("cmd-check");
const cmdExitBtn = document.getElementById("cmd-exit");

cmdPlanBtn.addEventListener("click", () => setMode("plan"));

cmdSessionsBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/sessions");
    const data = await res.json();
    const sessions = data.sessions || [];
    if (!sessions.length) { addLine("Inga sparade sessioner."); return; }
    addLine("Sessions (" + sessions.length + "):", "cmd");
    sessions.forEach((s) => addLine("  " + (s.id || "?") + "  " + String(s.task || "").replace(/\\s+/g, " ").slice(0, 80)));
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdLessonsBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/lessons");
    const data = await res.json();
    const lessons = data.lessons || [];
    if (!lessons.length) { addLine("Inga lärdomar sparade."); return; }
    addLine("Lärdomar (" + lessons.length + "):", "cmd");
    lessons.forEach((l) => addLine("  " + String(l).replace(/\\s+/g, " ").slice(0, 120)));
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdAutoBtn.addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: true }) });
  cmdAutoBtn.classList.add("active");
  cmdSafeBtn.classList.remove("active");
  addLine("⚡ Autopilot på.", "ok");
});

cmdSafeBtn.addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: false }) });
  cmdSafeBtn.classList.add("active");
  cmdAutoBtn.classList.remove("active");
  addLine("🛡 Autopilot av – frågar före varje steg.", "warn");
});

cmdCheckBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/check");
    const data = await res.json();
    if (data.text) addLine(data.text);
  } catch (err) { addLine("? " + err.message, "fail"); }
});

cmdExitBtn.addEventListener("click", () => { window.close(); });

const cmdOnlineBtn = document.getElementById("cmd-online");
const onlinePanel = document.getElementById("online-panel");
const onlineProvider = document.getElementById("online-provider");
const onlineKey = document.getElementById("online-key");
const onlineSave = document.getElementById("online-save");
const onlineFetch = document.getElementById("online-fetch");
const onlineStatus = document.getElementById("online-status");
const onlineModels = document.getElementById("online-models");

function setOnlineStatus(text, cls) {
  onlineStatus.textContent = text;
  onlineStatus.className = cls || "";
}

cmdOnlineBtn.addEventListener("click", () => {
  onlinePanel.classList.toggle("hidden");
  if (!onlinePanel.classList.contains("hidden")) loadOnline();
});

async function loadOnline() {
  try {
    const res = await fetch("/api/online");
    const data = await res.json();
    onlineProviders = data.providers || [];
    const current = onlineProvider.value;
    onlineProvider.innerHTML = "";
    onlineProviders.forEach((p) => {
      const o = document.createElement("option");
      o.value = p.id;
      o.textContent = p.name + (p.hasKey ? " 🔑" : "");
      onlineProvider.appendChild(o);
    });
    if (current) onlineProvider.value = current;
    updateOnlineProvider();
  } catch (err) { setOnlineStatus("? " + err.message, "fail"); }
}

function updateOnlineProvider() {
  const p = onlineProviders.find((x) => x.id === onlineProvider.value);
  setOnlineStatus(p ? (p.hasKey ? "✓ nyckel finns" : "ingen nyckel sparad") : "");
}

onlineProvider.addEventListener("change", () => { updateOnlineProvider(); onlineModels.innerHTML = ""; });

onlineSave.addEventListener("click", async () => {
  const provider = onlineProvider.value;
  const key = onlineKey.value.trim();
  try {
    const res = await fetch("/api/online/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: provider, key: key }) });
    const data = await res.json();
    if (data.error) { setOnlineStatus("✗ " + data.error, "fail"); return; }
    onlineKey.value = "";
    setOnlineStatus(key ? "✓ nyckel sparad" : "nyckel borttagen", key ? "ok" : "");
    await loadOnline();
  } catch (err) { setOnlineStatus("✗ " + err.message, "fail"); }
});

onlineFetch.addEventListener("click", async () => {
  const provider = onlineProvider.value;
  setOnlineStatus("hämtar modeller…");
  onlineModels.innerHTML = "";
  try {
    const res = await fetch("/api/online/models?provider=" + encodeURIComponent(provider));
    const data = await res.json();
    if (data.error) { setOnlineStatus("✗ " + data.error, "fail"); return; }
    const models = data.models || [];
    setOnlineStatus(models.length + " modeller" + (data.freeCount ? " (" + data.freeCount + " gratis)" : ""));
    const local = document.createElement("button");
    local.className = "model-chip";
    local.textContent = "🖥 Lokal (Ollama)";
    local.addEventListener("click", () => {
      onlineSelection = null;
      Array.from(onlineModels.children).forEach((c) => c.classList.toggle("active", c === local));
      addLine("Modell: lokal (Ollama)", "dim");
    });
    onlineModels.appendChild(local);
    models.forEach((m) => {
      const b = document.createElement("button");
      b.className = "model-chip" + (m.free ? " free" : "");
      b.textContent = m.id;
      if (m.free) {
        const t = document.createElement("span");
        t.className = "tag";
        t.textContent = "gratis";
        b.appendChild(t);
      }
      b.addEventListener("click", () => {
        onlineSelection = { provider: provider, model: m.id };
        Array.from(onlineModels.children).forEach((c) => c.classList.toggle("active", c === b));
        addLine("Online-modell: " + m.id + " (" + provider + ")", "ok");
      });
      onlineModels.appendChild(b);
    });
  } catch (err) { setOnlineStatus("✗ " + err.message, "fail"); }
});

function makeChip(label, value) {
  const b = document.createElement("button");
  b.className = "model-chip";
  b.textContent = label;
  b.dataset.value = value;
  b.addEventListener("click", () => {
    modelSel.value = value;
    onlineSelection = null;
    Array.from(modelChips.children).forEach((c) => c.classList.toggle("active", c === b));
    Array.from(document.getElementById("online-models").children).forEach((c) => c.classList.remove("active"));
    addLine("Modell: " + (value || "standard"), "dim");
  });
  return b;
}

async function loadModels() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    modelSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = "Standardmodell";
    modelSel.appendChild(def);
    modelChips.innerHTML = "";
    modelChips.appendChild(makeChip("Standard", ""));
    (data.models || []).forEach((m) => {
      const o = document.createElement("option");
      o.value = m;
      o.textContent = m;
      modelSel.appendChild(o);
      modelChips.appendChild(makeChip(m, m));
    });
    if (modelChips.firstChild) modelChips.firstChild.classList.add("active");
  } catch (err) {}
}
loadModels();

function addLine(text, cls) {
  const div = document.createElement("div");
  div.className = "line " + (cls || "");
  div.textContent = text;
  log.appendChild(div);
  log.parentElement.scrollTop = log.parentElement.scrollHeight;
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
      log.parentElement.scrollTop = log.parentElement.scrollHeight;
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
      body: JSON.stringify({ task: task, mode: mode, model: onlineSelection ? onlineSelection.model : modelSel.value, onlineProvider: onlineSelection ? onlineSelection.provider : "" }),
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
</html>
`;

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

  // Online-nycklar sparas lokalt i ~/.chill/online-keys.json (aldrig i repot).
  const onlineKeysFile = path.join(os.homedir(), ".chill", "online-keys.json");
  const readOnlineKeys = async () => {
    try { return JSON.parse(await fs.readFile(onlineKeysFile, "utf8")); } catch { return {}; }
  };
  const writeOnlineKeys = async (keys) => {
    await fs.mkdir(path.dirname(onlineKeysFile), { recursive: true });
    await fs.writeFile(onlineKeysFile, JSON.stringify(keys, null, 2), "utf8");
  };
  const keyFor = async (providerId, keys) => {
    const preset = ONLINE_PROVIDERS[providerId];
    const stored = keys?.[providerId] || "";
    const fromConfig = config.online?.provider === providerId ? (config.online?.apiKeys?.[0] || config.online?.apiKey || "") : "";
    return stored || fromConfig || (preset ? process.env[preset.apiKeyEnv] || "" : "");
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
      if (req.method === "GET" && req.url === "/api/online") {
        const keys = await readOnlineKeys();
        const providers = [];
        for (const [id, p] of Object.entries(ONLINE_PROVIDERS)) {
          providers.push({ id, name: p.name, baseURL: p.baseURL, hasKey: Boolean(await keyFor(id, keys)) });
        }
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({
          providers,
          online: { enabled: Boolean(config.online?.enabled), provider: config.online?.provider || "", model: config.online?.model || "" },
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/online/key") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const parsed = JSON.parse(body);
          const providerId = String(parsed.provider || "");
          if (!ONLINE_PROVIDERS[providerId]) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end('{"error":"okand leverantor"}');
            return;
          }
          const keys = await readOnlineKeys();
          const key = String(parsed.key || "").trim();
          if (key) keys[providerId] = key;
          else delete keys[providerId];
          await writeOnlineKeys(keys);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, hasKey: Boolean(keys[providerId]) }));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/online/models")) {
        const url = new URL(req.url, "http://127.0.0.1");
        const providerId = url.searchParams.get("provider") || "openrouter";
        const preset = ONLINE_PROVIDERS[providerId];
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        if (!preset) {
          res.end('{"error":"okand leverantor"}');
          return;
        }
        try {
          const keys = await readOnlineKeys();
          const key = await keyFor(providerId, keys);
          const base = String(preset.baseURL).replace(/\/+$/, "");
          const r = await fetch(base + "/models", { headers: key ? { authorization: "Bearer " + key } : {} });
          if (!r.ok) throw new Error("HTTP " + r.status);
          const data = await r.json();
          const arr = Array.isArray(data) ? data : (data.data || data.models || []);
          const models = arr.map((m) => {
            const id = String(m.id || m.name || m.model || "");
            const price = m.pricing && m.pricing.prompt !== undefined ? Number(m.pricing.prompt) : null;
            const free = /:free$/i.test(id) || (price !== null && price === 0);
            return { id, free };
          }).filter((m) => m.id);
          models.sort((a, b) => (Number(b.free) - Number(a.free)) || a.id.localeCompare(b.id));
          const freeCount = models.filter((m) => m.free).length;
          res.end(JSON.stringify({ models, freeCount }));
        } catch (err) {
          res.end(JSON.stringify({ error: "Kunde inte hamta modeller: " + err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/task") {
        let body = "";
        for await (const chunk of req) body += chunk;
        let task = "";
        let mode = "build";
        let model = "";
        let onlineProvider = "";
        try {
          const parsed = JSON.parse(body);
          task = String(parsed.task ?? "").trim();
          mode = parsed.mode === "plan" ? "plan" : "build";
          model = String(parsed.model ?? "").trim();
          onlineProvider = String(parsed.onlineProvider ?? "").trim();
        } catch {}
        if (!task) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"task krävs"}');
          return;
        }
        let runConfig = withModel(config, model);
        if (onlineProvider && ONLINE_PROVIDERS[onlineProvider]) {
          const keys = await readOnlineKeys();
          const preset = ONLINE_PROVIDERS[onlineProvider];
          const key = await keyFor(onlineProvider, keys);
          runConfig = {
            ...config,
            online: {
              ...(config.online || {}),
              enabled: true,
              provider: onlineProvider,
              baseURL: preset.baseURL,
              apiKeyEnv: preset.apiKeyEnv,
              apiKey: key,
              model,
              plannerModel: model,
              coderModel: model,
            },
          };
        }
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
