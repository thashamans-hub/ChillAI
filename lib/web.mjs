// Webbläge: chill web – chatt med Chill AI i webbläsaren.
import http from "node:http";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { runChunkedTask, makePlan } from "./agent.mjs";
import { maybeAutoTrain, readTrainingStatus } from "./autotrain.mjs";
import { AbortError, makeLLM, ollamaBase, listModels, ONLINE_PROVIDERS } from "./ollama.mjs";
import { bold, cyan, dim, green, red } from "./ui.mjs";
import { loadSessions, findSession } from "./sessions.mjs";
import { loadLessons, lessonsFile } from "./lessons.mjs";
import { exportDataset } from "./training.mjs";
import { writeEnvMap } from "./env-map.mjs";
import { executeTool } from "./tools.mjs";
import { listSkills } from "./skills.mjs";
import { loadExternalTools } from "./toolbox.mjs";
import { clearCooldown, quotaSummary } from "./quota.mjs";
import { createCheckpoint, listCheckpoints, undoCheckpoint } from "./checkpoints.mjs";
import { loadMcpTools, mcpStatus, resetMcp, stopAllMcp, stopMcpServer } from "./mcp.mjs";
import {
  createJobQueue,
  dueSchedules,
  loadScheduleState,
  newScheduleId,
  parseScheduleWhen,
  saveScheduleState,
} from "./jobs.mjs";

const PAGE = `<!doctype html>
<html lang="sv" data-theme="weed">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#06110a">
<title>Chill AI</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>
  :root {
    --bg:#050d08; --bg-soft:#08170e; --panel:#0b1f13; --panel2:#112a1b;
    --line:#1d4530; --line2:#2b6343;
    --lime:#8df24f; --green:#4ade80; --purple:#c084fc; --amber:#fbbf24;
    --text:#ecffef; --dim:#8fb79a; --danger:#f87171;
    --font:"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif;
    --mono:"Cascadia Code",Consolas,"SF Mono",monospace;
    --shadow:0 18px 50px rgba(0,0,0,.45);
    --glow:0 0 0 3px rgba(124,240,61,.16);
    --radius:14px;
    --pattern:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'%3E%3Cg fill='none' stroke='%234ade80' stroke-opacity='0.05' stroke-width='1.5'%3E%3Cpath d='M70 25c-22 20-22 50 0 70 22-20 22-50 0-70z'/%3E%3Cpath d='M70 35v55'/%3E%3Cpath d='M70 50l-14-12M70 60l16-14M70 72l-16-14'/%3E%3C/g%3E%3C/svg%3E");
    color-scheme:dark;
  }
  [data-theme="retro"] {
    --bg:#050505; --bg-soft:#080808; --panel:#0a0a0a; --panel2:#111111; --line:#262626; --line2:#3a3a3a;
    --lime:#33ff33; --green:#33ff33; --purple:#ff00ff; --amber:#ffff00; --text:#b8ffb8; --dim:#888888;
    --font:"Cascadia Mono",Consolas,"Courier New",monospace; --mono:"Cascadia Mono",Consolas,monospace;
    --shadow:0 18px 50px rgba(0,0,0,.7); --glow:0 0 0 2px rgba(51,255,51,.25); --radius:6px;
    --pattern:repeating-linear-gradient(0deg, rgba(0,0,0,.28) 0 1px, transparent 1px 3px);
    color-scheme:dark;
  }
  [data-theme="light"] {
    --bg:#f2faf4; --bg-soft:#e9f6ec; --panel:#ffffff; --panel2:#e8f5ea; --line:#cfe7d5; --line2:#a7d6b3;
    --lime:#15803d; --green:#16a34a; --purple:#7e22ce; --amber:#b45309; --text:#122f1c; --dim:#5b7d66; --danger:#dc2626;
    --shadow:0 18px 50px rgba(20,60,35,.16); --glow:0 0 0 3px rgba(21,128,61,.15);
    --pattern:none; color-scheme:light;
  }

  * { box-sizing:border-box; }
  html, body { height:100%; }
  ::selection { background:rgba(124,240,61,.28); }
  body {
    margin:0; font-family:var(--font); background:var(--bg); color:var(--text);
    -webkit-font-smoothing:antialiased; text-rendering:optimizeLegibility;
    background-image:
      radial-gradient(1100px 620px at 88% -12%, rgba(124,240,61,.13), transparent 62%),
      radial-gradient(900px 520px at -12% 112%, rgba(192,132,252,.10), transparent 62%),
      var(--pattern);
    background-attachment:fixed;
  }
  [data-theme="light"] body {
    background-image:
      radial-gradient(1000px 520px at 88% -12%, rgba(22,163,74,.12), transparent 62%),
      radial-gradient(800px 420px at -10% 112%, rgba(126,34,206,.07), transparent 62%);
  }
  #app { display:flex; flex-direction:column; height:100vh; height:100dvh; }

  /* ---------- toppfält ---------- */
  header {
    position:relative; z-index:5; display:flex; align-items:center; gap:12px; padding:12px 22px;
    background:linear-gradient(180deg, color-mix(in srgb, var(--panel) 94%, transparent), color-mix(in srgb, var(--panel) 76%, transparent));
    border-bottom:1px solid var(--line); backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px);
  }
  header h1 { margin:0; font-size:19px; font-weight:800; letter-spacing:.2px; display:flex; align-items:center; gap:10px; }
  header h1 .leaf {
    display:grid; place-items:center; width:34px; height:34px; border-radius:11px; font-size:18px;
    background:linear-gradient(135deg, rgba(124,240,61,.26), rgba(124,240,61,.05));
    border:1px solid rgba(124,240,61,.38); box-shadow:inset 0 1px 0 rgba(255,255,255,.12), 0 6px 18px rgba(74,222,128,.18);
  }
  header h1 .brand {
    background:linear-gradient(90deg, var(--text) 10%, var(--lime) 95%);
    -webkit-background-clip:text; background-clip:text; color:transparent;
  }
  .byline {
    color:var(--dim); font-size:10.5px; font-weight:600; text-transform:uppercase; letter-spacing:1.2px;
    border:1px solid var(--line); border-radius:999px; padding:3px 9px; background:rgba(0,0,0,.14);
  }
  .head-right { margin-left:auto; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .head-badge {
    display:inline-flex; align-items:center; gap:7px; font-size:12px; font-weight:600; color:var(--text);
    border:1px solid var(--line); border-radius:999px; padding:6px 12px;
    background:color-mix(in srgb, var(--panel2) 82%, transparent);
  }
  .head-badge::before {
    content:""; width:7px; height:7px; border-radius:50%; background:var(--green);
    box-shadow:0 0 8px var(--green); animation:pulseDot 2.4s ease-in-out infinite;
  }
  .mini-btn {
    font-size:12px; font-weight:600; background:var(--panel2); color:var(--dim); border:1px solid var(--line);
    border-radius:999px; padding:6px 12px; cursor:pointer; font-family:inherit; transition:all .15s ease;
  }
  .mini-btn:hover { color:var(--lime); border-color:var(--lime); transform:translateY(-1px); }
  #themes {
    display:flex; gap:2px; padding:3px; border-radius:12px; border:1px solid var(--line);
    background:rgba(0,0,0,.22);
  }
  [data-theme="light"] #themes { background:var(--panel2); }
  .theme-btn {
    background:transparent; border:1px solid transparent; border-radius:9px; padding:4px 8px; cursor:pointer;
    font-size:13px; line-height:1.2; transition:all .15s ease;
  }
  .theme-btn:hover { background:color-mix(in srgb, var(--panel2) 80%, transparent); }
  .theme-btn.active {
    background:rgba(124,240,61,.16); border-color:rgba(124,240,61,.42);
    box-shadow:inset 0 1px 0 rgba(255,255,255,.08);
  }
  [data-theme="light"] .theme-btn.active { background:rgba(21,128,61,.12); border-color:rgba(21,128,61,.35); }

  /* ---------- chatt ---------- */
  main { flex:1; overflow:auto; padding:26px 22px 30px; position:relative; }
  #log { max-width:1000px; margin:0 auto; white-space:pre-wrap; font-size:14px; line-height:1.58; }

  #welcome { display:none; max-width:720px; margin:2vh auto 0; flex-direction:column; align-items:center; text-align:center; }
  #welcome.show { display:flex; animation:fadeIn .3s ease both; }
  .welcome-mark {
    display:grid; place-items:center; width:66px; height:66px; border-radius:20px; font-size:32px;
    background:linear-gradient(135deg, rgba(124,240,61,.22), rgba(124,240,61,.04));
    border:1px solid rgba(124,240,61,.35); box-shadow:0 18px 50px rgba(74,222,128,.2), inset 0 1px 0 rgba(255,255,255,.12);
    animation:floaty 5s ease-in-out infinite;
  }
  #welcome h2 {
    margin:14px 0 6px; font-size:clamp(24px, 3.6vw, 34px); font-weight:800; letter-spacing:-.6px; line-height:1.15;
    background:linear-gradient(100deg, var(--text) 20%, var(--lime) 90%);
    -webkit-background-clip:text; background-clip:text; color:transparent;
  }
  #welcome p { margin:0; color:var(--dim); font-size:14.5px; line-height:1.6; max-width:520px; }
  .chips { display:flex; flex-wrap:wrap; justify-content:center; gap:10px; margin-top:18px; }
  .chip {
    background:color-mix(in srgb, var(--panel) 78%, transparent); color:var(--text); border:1px solid var(--line);
    border-radius:999px; padding:10px 16px; font:inherit; font-size:13px; cursor:pointer; transition:all .16s ease;
  }
  .chip:hover {
    border-color:var(--lime); color:var(--lime); transform:translateY(-2px);
    box-shadow:0 10px 26px rgba(74,222,128,.14); background:rgba(124,240,61,.07);
  }
  .hints { margin-top:16px; color:var(--dim); font-size:12px; display:flex; align-items:center; gap:6px; flex-wrap:wrap; justify-content:center; }
  .hints kbd {
    font-family:var(--mono); font-size:11px; background:var(--panel2); border:1px solid var(--line);
    border-bottom-width:2px; border-radius:6px; padding:1px 6px; color:var(--text);
  }

  .line {
    position:relative; margin:8px 0; padding:10px 40px 10px 14px; border-radius:12px;
    border:1px solid var(--line); border-left:3px solid var(--line2);
    background:color-mix(in srgb, var(--panel) 58%, transparent);
    animation:lineIn .24s ease both; transition:border-color .15s ease, background .15s ease;
  }
  .line:hover { border-color:var(--line2); border-left-color:var(--line2); }
  [data-theme="light"] .line { background:rgba(255,255,255,.72); }
  .line.dim {
    background:transparent; border-color:transparent; border-left-color:transparent;
    padding:4px 34px 4px 10px; font-size:12.5px; color:var(--dim); animation:none;
  }
  .line.dim:hover { background:rgba(127,127,127,.05); border-color:transparent; }
  .user {
    color:var(--text); border-color:rgba(124,240,61,.35); border-left-color:var(--lime);
    background:linear-gradient(135deg, rgba(124,240,61,.16), rgba(74,222,128,.05));
    margin-top:22px; font-weight:600; border-radius:14px 14px 14px 4px;
  }
  [data-theme="light"] .user { background:linear-gradient(135deg, rgba(21,128,61,.12), rgba(22,163,74,.04)); }
  .plan { color:var(--amber); border-left-color:var(--amber); background:rgba(251,191,36,.05); }
  .tool { color:var(--purple); border-left-color:var(--purple); background:rgba(192,132,252,.05); }
  .ok { color:var(--green); border-left-color:var(--green); }
  .fail { color:#fecaca; border-color:rgba(239,68,68,.4); border-left-color:#ef4444; background:rgba(239,68,68,.09); }
  [data-theme="light"] .fail { color:#991b1b; background:rgba(220,38,38,.07); }
  .ask { color:var(--amber); border-left-color:var(--amber); }
  .answer { color:var(--text); border-left-color:var(--lime); background:color-mix(in srgb, var(--panel) 70%, transparent); }
  .sub { color:#93c5fd; border-left-color:#60a5fa; background:rgba(96,165,250,.05); }
  .warn { color:var(--amber); border-left-color:var(--amber); }
  .done {
    color:var(--text); border-color:rgba(74,222,128,.42); border-left-color:var(--lime); font-weight:600;
    background:linear-gradient(135deg, rgba(74,222,128,.12), rgba(124,240,61,.03));
  }
  .cmd { color:var(--purple); border-left-color:var(--purple); font-weight:600; }
  .dim { color:var(--dim); }
  .line code { background:rgba(127,127,127,.16); padding:1px 6px; border-radius:6px; font-family:var(--mono); font-size:12.5px; }
  .line pre {
    background:rgba(0,0,0,.28); border:1px solid var(--line); border-radius:10px; padding:12px 14px;
    overflow:auto; white-space:pre; font-family:var(--mono); font-size:12.5px; line-height:1.55;
  }
  [data-theme="light"] .line pre { background:#f3f9f4; }
  .md-li { padding-left:8px; }
  .md-h { font-weight:700; margin-top:6px; }
  .copy-btn {
    position:absolute; top:8px; right:8px; background:var(--panel2); border:1px solid var(--line); color:var(--dim);
    border-radius:8px; font-size:11px; padding:2px 7px; cursor:pointer; opacity:0; transition:opacity .15s ease, border-color .15s ease, color .15s ease;
  }
  .line:hover .copy-btn, .copy-btn:focus-visible { opacity:1; }
  .copy-btn:hover { border-color:var(--lime); color:var(--lime); }

  /* ---------- paneler ---------- */
  .panel {
    padding:14px 22px 16px; background:color-mix(in srgb, var(--panel) 88%, transparent);
    border-top:1px solid var(--line); backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px);
    box-shadow:0 -12px 34px rgba(0,0,0,.28); animation:panelIn .2s ease both; max-height:46vh; overflow:auto;
  }
  [data-theme="light"] .panel { box-shadow:0 -12px 34px rgba(20,60,35,.08); }
  .panel.hidden, .overlay.hidden { display:none; }
  .panel-inner { max-width:1000px; margin:0 auto; display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .panel-label {
    max-width:1000px; margin:0 auto 10px; font-size:11px; font-weight:700; text-transform:uppercase;
    letter-spacing:1.4px; color:var(--dim); padding-left:10px; border-left:3px solid var(--lime); line-height:1.3;
  }
  .panel select, .panel input[type="text"], .panel input[type="password"], .panel input[type="number"] {
    background:var(--bg-soft); color:var(--text); border:1px solid var(--line); border-radius:10px;
    padding:8px 12px; font:inherit; font-size:13px; transition:border-color .15s ease, box-shadow .15s ease;
  }
  .panel select:hover, .panel input:hover { border-color:var(--line2); }
  .panel select:focus, .panel input:focus { outline:none; border-color:var(--lime); box-shadow:var(--glow); }
  .panel button {
    background:linear-gradient(180deg, color-mix(in srgb, var(--panel2) 92%, #fff 4%), var(--panel2));
    color:var(--text); border:1px solid var(--line); border-radius:10px; padding:8px 14px; font:inherit;
    font-size:13px; cursor:pointer; transition:all .15s ease;
  }
  .panel button:hover { border-color:var(--lime); color:var(--lime); transform:translateY(-1px); box-shadow:0 6px 16px rgba(0,0,0,.22); }
  .panel button:active { transform:translateY(0); }
  .panel .status { font-size:12px; color:var(--dim); }
  .panel .status.ok { color:var(--green); }
  .panel .status.fail { color:var(--danger); }
  .panel label.set { display:inline-flex; align-items:center; gap:6px; font-size:13px; color:var(--dim); cursor:pointer; }
  .panel .grow { flex:1; min-width:240px; }
  .panel input[type="checkbox"] { accent-color:var(--lime); width:15px; height:15px; cursor:pointer; }
  .panel .modal-row { flex-basis:100%; }

  #models-panel {
    padding:10px 22px 10px; background:color-mix(in srgb, var(--panel) 74%, transparent);
    border-top:1px solid var(--line); backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px);
  }
  #models-panel .panel-label { margin-bottom:8px; }
  #models { max-width:1000px; margin:0 auto; display:flex; gap:14px; align-items:center; flex-wrap:wrap; }
  #free-filter { font-size:12px; color:var(--dim); cursor:pointer; user-select:none; padding:6px 10px; border:1px solid var(--line); border-radius:999px; background:var(--panel2); }
  #free-filter:hover { color:var(--lime); border-color:var(--lime); }
  #model {
    width:100%; max-width:480px; background:var(--bg-soft); color:var(--text); border:1px solid var(--line);
    border-radius:10px; padding:9px 12px; font:inherit; font-size:13px; cursor:pointer; transition:border-color .15s ease, box-shadow .15s ease;
  }
  #model:hover, #model:focus { outline:none; border-color:var(--lime); box-shadow:var(--glow); }
  #online-model {
    background:var(--bg-soft); color:var(--text); border:1px solid var(--line); border-radius:10px;
    padding:9px 12px; font:inherit; font-size:13px; max-width:520px; width:100%; cursor:pointer;
  }
  #online-model:hover, #online-model:focus { outline:none; border-color:var(--lime); box-shadow:var(--glow); }
  #online-model.hidden { display:none; }
  #roles-row { max-width:1000px; margin:8px auto 0; display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; }
  #roles-row label { display:inline-flex; align-items:center; gap:5px; font-size:12px; color:var(--dim); }
  #roles-row select {
    background:var(--bg-soft); color:var(--text); border:1px solid var(--line); border-radius:9px;
    padding:5px 8px; font:inherit; font-size:12px; max-width:150px; cursor:pointer;
  }
  #roles-row select:focus { outline:none; border-color:var(--lime); box-shadow:var(--glow); }
  #online-models-row { flex-basis:100%; }

  /* ---------- kommandofält + skrivyta ---------- */
  #cmds {
    display:flex; flex-wrap:nowrap; gap:8px; padding:10px 22px 6px; overflow-x:auto; scrollbar-width:none;
    background:color-mix(in srgb, var(--panel) 88%, transparent); border-top:1px solid var(--line);
    backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px);
    -webkit-mask-image:linear-gradient(to right, transparent 0, #000 14px, #000 calc(100% - 14px), transparent 100%);
    mask-image:linear-gradient(to right, transparent 0, #000 14px, #000 calc(100% - 14px), transparent 100%);
  }
  #cmds::-webkit-scrollbar { display:none; }
  #cmds button {
    flex:0 0 auto; white-space:nowrap; background:color-mix(in srgb, var(--panel2) 72%, transparent); color:var(--dim);
    border:1px solid var(--line); border-radius:999px; padding:7px 13px; font:inherit; font-size:12.5px; font-weight:600;
    cursor:pointer; transition:all .15s ease;
  }
  #cmds button:hover { border-color:var(--lime); color:var(--lime); background:rgba(124,240,61,.08); transform:translateY(-1px); }
  #cmds button.active { background:rgba(124,240,61,.16); border-color:var(--lime); color:var(--lime); }
  [data-theme="light"] #cmds button.active { background:rgba(21,128,61,.12); }

  #bar {
    display:flex; gap:10px; padding:8px 22px 18px; align-items:stretch;
    background:color-mix(in srgb, var(--panel) 88%, transparent);
    backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px);
  }
  #mode {
    background:var(--panel2); border:1px solid var(--line); color:var(--text); border-radius:var(--radius);
    min-height:54px; padding:0 16px; font:inherit; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap;
    transition:all .15s ease;
  }
  #mode:hover { border-color:var(--lime); color:var(--lime); }
  #mode.plan { background:rgba(251,191,36,.14); border-color:var(--amber); color:var(--amber); }
  #task {
    flex:1; min-height:54px; max-height:180px; background:var(--bg-soft); border:1px solid var(--line);
    border-radius:var(--radius); color:var(--text); padding:15px 16px; font:inherit; font-size:14px; line-height:1.5;
    resize:vertical; transition:border-color .15s ease, box-shadow .15s ease;
  }
  #task::placeholder { color:var(--dim); opacity:.72; }
  #task:hover { border-color:var(--line2); }
  #task:focus { outline:none; border-color:var(--lime); box-shadow:var(--glow); }
  #send {
    background:linear-gradient(135deg, var(--lime), #22c55e); color:#04120a; font-weight:800; letter-spacing:.3px;
    border:0; border-radius:var(--radius); padding:0 26px; min-height:54px; font:inherit; cursor:pointer;
    box-shadow:0 8px 22px rgba(74,222,128,.28); transition:transform .15s ease, box-shadow .15s ease, filter .15s ease, opacity .15s ease;
  }
  #send:hover:not(:disabled) { transform:translateY(-1px); filter:brightness(1.07); box-shadow:0 12px 28px rgba(74,222,128,.38); }
  #send:active:not(:disabled) { transform:translateY(0) scale(.98); }
  #send:disabled { opacity:.45; cursor:default; box-shadow:none; filter:grayscale(.15); }
  [data-theme="light"] #send { background:linear-gradient(135deg, #22c55e, #15803d); color:#fff; }
  #stop {
    background:rgba(239,68,68,.12); color:#fca5a5; border:1px solid rgba(239,68,68,.45); border-radius:var(--radius);
    padding:0 18px; min-height:54px; font:inherit; font-weight:600; cursor:pointer; transition:all .15s ease;
  }
  #stop:hover:not(:disabled) { background:rgba(239,68,68,.2); border-color:#ef4444; }
  #stop:disabled { opacity:.38; cursor:default; }
  [data-theme="light"] #stop { color:#b91c1c; }

  /* ---------- modal & palett ---------- */
  .overlay {
    position:fixed; inset:0; z-index:50; display:flex; align-items:flex-start; justify-content:center;
    padding-top:12vh; background:rgba(2,8,4,.62); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px);
    animation:fadeIn .15s ease both;
  }
  .palette-box, .modal-box {
    background:color-mix(in srgb, var(--panel) 95%, transparent); border:1px solid var(--line2);
    border-radius:18px; width:min(680px, 92vw); box-shadow:0 30px 80px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.05);
    overflow:hidden; animation:popIn .18s ease both;
  }
  #palette-input {
    width:100%; background:transparent; color:var(--text); border:0; border-bottom:1px solid var(--line);
    padding:16px 18px; font:inherit; font-size:15px;
  }
  #palette-input::placeholder { color:var(--dim); opacity:.8; }
  #palette-input:focus { outline:none; }
  #palette-list { max-height:50vh; overflow:auto; padding:8px; }
  .palette-item {
    display:block; width:100%; text-align:left; background:transparent; color:var(--text); border:0;
    border-radius:10px; padding:10px 12px; font:inherit; font-size:13.5px; cursor:pointer; transition:background .12s ease, color .12s ease;
  }
  .palette-item:hover, .palette-item.sel { background:rgba(124,240,61,.12); color:var(--lime); }
  .modal-head { display:flex; align-items:center; justify-content:space-between; padding:14px 18px; border-bottom:1px solid var(--line); }
  .modal-head strong { font-size:14.5px; }
  #modal-close {
    background:var(--panel2); color:var(--text); border:1px solid var(--line); border-radius:9px; padding:4px 10px;
    cursor:pointer; font:inherit; transition:all .15s ease;
  }
  #modal-close:hover { border-color:var(--lime); color:var(--lime); }
  #modal-body { padding:14px 18px 18px; max-height:62vh; overflow:auto; }
  #modal-body pre { white-space:pre-wrap; word-break:break-word; margin:0; font-family:var(--mono); font-size:13px; }
  .modal-row { display:flex; align-items:center; gap:8px; padding:8px 4px; border-bottom:1px solid var(--line); font-size:13px; }
  .modal-row span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .modal-row button {
    background:var(--panel2); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:5px 11px;
    cursor:pointer; font:inherit; font-size:12px; transition:all .15s ease;
  }
  .modal-row button:hover { border-color:var(--lime); color:var(--lime); }

  /* ---------- subagent-träd ---------- */
  .tree-row {
    display:flex; align-items:center; gap:8px; font-size:13px; padding:7px 10px; border:1px solid var(--line);
    border-radius:10px; background:var(--panel); cursor:pointer; max-width:100%; flex-basis:100%; transition:border-color .15s ease, transform .15s ease;
  }
  .tree-row:hover { border-color:var(--lime); transform:translateX(2px); }
  .tree-row .tree-task { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .tree-row .tree-meta { color:var(--dim); font-size:12px; }
  .tree-root { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--lime); flex-basis:100%; font-weight:700; }
  .tree-children { display:flex; flex-direction:column; gap:6px; margin-left:20px; border-left:2px solid var(--line); padding-left:12px; flex-basis:100%; }
  .tree-row.ok { border-left:3px solid var(--green); }
  .tree-row.fail { border-left:3px solid #ef4444; }
  .tree-row.running { border-left:3px solid var(--amber); }

  /* ---------- agentflöde: Planerare → Tänkare → Byggare → Översittare ---------- */
  #role-rail {
    position:relative; z-index:4; display:flex; justify-content:center; padding:8px 22px 9px;
    background:linear-gradient(90deg, transparent, color-mix(in srgb, var(--panel) 62%, transparent) 16%, color-mix(in srgb, var(--panel) 62%, transparent) 84%, transparent);
    border-bottom:1px solid var(--line); overflow:hidden;
  }
  [data-theme="weed"] #role-rail::before {
    content:""; position:absolute; inset:-40px 8%; pointer-events:none; filter:blur(26px);
    background:
      radial-gradient(ellipse at 18% 60%, rgba(141,242,79,.16), transparent 60%),
      radial-gradient(ellipse at 82% 40%, rgba(192,132,252,.14), transparent 60%),
      radial-gradient(ellipse at 50% 95%, rgba(74,222,128,.16), transparent 62%);
    background-size:200% 200%; animation:railAura 7s ease-in-out infinite alternate;
  }
  .rail-leaves { display:none; position:absolute; inset:0; pointer-events:none; overflow:hidden; z-index:0; }
  [data-theme="weed"] .rail-leaves { display:block; }
  .rail-leaves span {
    position:absolute; top:50%; left:-8%; font-size:13px; opacity:0;
    filter:drop-shadow(0 0 6px rgba(141,242,79,.55)); animation:leafDrift 14s linear infinite;
  }
  .rail-leaves span:nth-child(1) { animation-duration:13s; animation-delay:-2s; top:22%; }
  .rail-leaves span:nth-child(2) { animation-duration:17s; animation-delay:-8s; top:64%; font-size:15px; }
  .rail-leaves span:nth-child(3) { animation-duration:15s; animation-delay:-5s; top:34%; }
  .rail-leaves span:nth-child(4) { animation-duration:19s; animation-delay:-12s; top:72%; font-size:12px; }
  .rail-leaves span:nth-child(5) { animation-duration:16s; animation-delay:-9.5s; top:48%; }

  .rail-track { position:relative; z-index:1; display:flex; align-items:center; gap:8px; width:min(880px, 100%); }
  .rail-track::before {
    content:""; position:absolute; left:4%; right:4%; top:50%; height:2px; transform:translateY(-50%);
    border-radius:999px; background:linear-gradient(90deg, transparent, var(--line2) 10%, var(--line2) 90%, transparent); opacity:.6;
  }
  [data-theme="weed"] .rail-track::before {
    background:linear-gradient(90deg, transparent, rgba(141,242,79,.2) 12%, rgba(141,242,79,.55) 50%, rgba(141,242,79,.2) 88%, transparent);
    background-size:200% 100%; animation:railFlow 3.2s linear infinite;
    box-shadow:0 0 14px rgba(141,242,79,.28); opacity:.9;
  }
  .rail-orb {
    position:absolute; z-index:1; top:0; left:0; width:12px; height:12px; border-radius:50%; pointer-events:none; opacity:0;
    background:radial-gradient(circle at 35% 35%, #fff, var(--lime) 45%, transparent 74%);
    box-shadow:0 0 10px 3px rgba(141,242,79,.85), 0 0 30px 10px rgba(74,222,128,.45);
  }
  .role-node {
    --accent:var(--lime);
    position:relative; z-index:2; flex:1 1 0; min-width:0; display:flex; align-items:center; justify-content:center; gap:7px;
    padding:5px 10px; border-radius:999px; border:1px solid var(--line);
    background:color-mix(in srgb, var(--panel) 88%, transparent); color:var(--dim);
    font-size:12px; font-weight:700; letter-spacing:.2px; white-space:nowrap; overflow:hidden;
    transition:color .25s ease, border-color .25s ease, background .25s ease, box-shadow .35s ease, transform .25s ease;
  }
  [data-theme="weed"] .role-node[data-role="planner"], [data-theme="weed"] .splash-card[data-role="planner"] { --accent:#b8f26a; }
  [data-theme="weed"] .role-node[data-role="thinker"], [data-theme="weed"] .splash-card[data-role="thinker"] { --accent:#6ef7d2; }
  [data-theme="weed"] .role-node[data-role="coder"], [data-theme="weed"] .splash-card[data-role="coder"] { --accent:#4ade80; }
  [data-theme="weed"] .role-node[data-role="overseer"], [data-theme="weed"] .splash-card[data-role="overseer"] { --accent:#d8b4fe; }
  .role-node:hover { color:var(--text); border-color:var(--line2); }
  .role-node.visited { color:color-mix(in srgb, var(--accent) 55%, var(--dim)); border-color:color-mix(in srgb, var(--accent) 35%, var(--line)); }
  .role-node.active {
    color:var(--accent); border-color:var(--accent);
    background:radial-gradient(120% 150% at 50% 0%, color-mix(in srgb, var(--accent) 24%, var(--panel)), color-mix(in srgb, var(--panel) 90%, transparent));
    transform:translateY(-2px) scale(1.045);
    box-shadow:0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent), 0 0 20px color-mix(in srgb, var(--accent) 42%, transparent), 0 8px 22px rgba(0,0,0,.35), inset 0 0 16px color-mix(in srgb, var(--accent) 18%, transparent);
    animation:nodeBreath 1.5s ease-in-out infinite;
  }
  .role-node.active::before {
    content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
    background:linear-gradient(105deg, transparent 25%, color-mix(in srgb, var(--accent) 38%, transparent) 47%, rgba(255,255,255,.5) 52%, transparent 76%);
    background-size:220% 100%; animation:roleShine 1.25s linear infinite;
  }
  [data-theme="weed"] .role-node.active::after {
    content:""; position:absolute; left:14%; right:14%; bottom:-3px; height:16px; pointer-events:none; filter:blur(6px);
    background:
      radial-gradient(ellipse at 20% 100%, color-mix(in srgb, var(--accent) 60%, transparent), transparent 62%),
      radial-gradient(ellipse at 55% 100%, rgba(74,222,128,.5), transparent 66%),
      radial-gradient(ellipse at 82% 100%, rgba(192,132,252,.4), transparent 62%);
    background-size:200% 100%; animation:smokeDrift 2.6s ease-in-out infinite alternate;
  }
  .role-node .rn-ico { font-size:14px; line-height:1; filter:grayscale(.35); transition:filter .25s ease, transform .25s ease; }
  .role-node.active .rn-ico {
    filter:grayscale(0) drop-shadow(0 0 8px var(--accent));
    animation:icoPop .55s cubic-bezier(.2,1.6,.4,1) both, icoBob 1.4s ease-in-out .55s infinite alternate;
  }
  .role-node .rn-label { overflow:hidden; text-overflow:ellipsis; }
  .role-node .rn-leaf { display:none; font-size:12px; line-height:1; }
  [data-theme="weed"] .role-node.active .rn-leaf { display:inline-block; animation:leafSpin 1.8s ease-in-out infinite; transform-origin:50% 60%; }

  #role-rail.celebrate .role-node { animation:nodeCelebrate .72s cubic-bezier(.2,1.4,.4,1) both; }
  #role-rail.celebrate .role-node[data-role="thinker"] { animation-delay:.07s; }
  #role-rail.celebrate .role-node[data-role="coder"] { animation-delay:.14s; }
  #role-rail.celebrate .role-node[data-role="overseer"] { animation-delay:.21s; }

  #role-splash { display:none; position:fixed; inset:0; z-index:60; pointer-events:none; overflow:hidden; }
  #role-splash.show { display:block; }
  .splash-card {
    --accent:var(--lime);
    position:absolute; z-index:3; left:50%; top:14vh; display:flex; align-items:center; gap:11px;
    padding:12px 24px 12px 18px; border-radius:999px; white-space:nowrap;
    background:linear-gradient(135deg, color-mix(in srgb, var(--panel) 90%, transparent), color-mix(in srgb, var(--panel2) 84%, transparent));
    border:1px solid color-mix(in srgb, var(--accent) 62%, var(--line)); color:var(--accent);
    font-weight:800; letter-spacing:.4px; font-size:clamp(18px, 3vw, 26px);
    text-shadow:0 0 18px color-mix(in srgb, var(--accent) 65%, transparent);
    box-shadow:0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent), 0 0 40px color-mix(in srgb, var(--accent) 45%, transparent), 0 24px 60px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.18);
    animation:splashCard 1.2s cubic-bezier(.16,1,.3,1) both;
  }
  .splash-card .sp-ico { font-size:1.2em; line-height:1; filter:drop-shadow(0 0 14px var(--accent)); animation:spIco 1.2s cubic-bezier(.16,1,.3,1) both; }
  .splash-card .sp-name { line-height:1.1; }
  .splash-card .sp-sub {
    font-size:11px; font-weight:700; letter-spacing:1.4px; text-transform:uppercase; color:var(--dim); text-shadow:none;
    margin-left:3px; padding-left:12px; border-left:1px solid color-mix(in srgb, var(--accent) 40%, var(--line));
  }
  [data-theme="weed"] .splash-card::before {
    content:""; position:absolute; inset:-34px; z-index:-1; border-radius:50%; filter:blur(11px); opacity:.85;
    background:conic-gradient(from 0deg, transparent, color-mix(in srgb, var(--accent) 70%, transparent), transparent 35%, color-mix(in srgb, var(--accent) 50%, transparent), transparent 70%);
    animation:spSpin 1.2s linear infinite;
  }
  .sp-particle {
    position:absolute; z-index:2; left:50%; top:calc(14vh + 30px); pointer-events:none; line-height:1;
    filter:drop-shadow(0 0 7px rgba(141,242,79,.6)); will-change:transform, opacity;
  }

  /* ---------- scrollbar ---------- */
  ::-webkit-scrollbar { width:10px; height:10px; }
  ::-webkit-scrollbar-track { background:transparent; }
  ::-webkit-scrollbar-thumb { background:var(--line2); border-radius:999px; border:2px solid transparent; background-clip:padding-box; }
  ::-webkit-scrollbar-thumb:hover { background:var(--dim); background-clip:padding-box; }

  /* ---------- animationer ---------- */
  @keyframes lineIn { from { opacity:0; transform:translateY(6px); } to { opacity:1; transform:none; } }
  @keyframes panelIn { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }
  @keyframes popIn { from { opacity:0; transform:translateY(-8px) scale(.98); } to { opacity:1; transform:none; } }
  @keyframes fadeIn { from { opacity:0; } to { opacity:1; } }
  @keyframes floaty { 0%, 100% { transform:translateY(0); } 50% { transform:translateY(-7px); } }
  @keyframes pulseDot { 0%, 100% { opacity:1; box-shadow:0 0 0 0 rgba(74,222,128,.5); } 50% { opacity:.75; box-shadow:0 0 0 4px rgba(74,222,128,0); } }

  /* agentflöde-animationer */
  @keyframes railAura { from { background-position:0% 0%; } to { background-position:100% 100%; } }
  @keyframes railFlow { from { background-position:200% 0; } to { background-position:-200% 0; } }
  @keyframes leafDrift {
    0% { transform:translate(0, 0) rotate(0deg); opacity:0; }
    10% { opacity:.55; }
    50% { transform:translate(56vw, -9px) rotate(190deg); opacity:.4; }
    90% { opacity:.5; }
    100% { transform:translate(114vw, 7px) rotate(380deg); opacity:0; }
  }
  @keyframes roleShine { from { background-position:200% 0; } to { background-position:-200% 0; } }
  @keyframes nodeBreath { 0%, 100% { transform:translateY(-2px) scale(1.04); } 50% { transform:translateY(-3px) scale(1.065); } }
  @keyframes smokeDrift { from { background-position:0% 100%; opacity:.55; } to { background-position:100% 100%; opacity:.95; } }
  @keyframes icoPop { 0% { transform:scale(.35) rotate(-22deg); } 100% { transform:scale(1) rotate(0deg); } }
  @keyframes icoBob { from { transform:translateY(-1px) scale(1); } to { transform:translateY(1px) scale(1.08); } }
  @keyframes leafSpin { 0%, 100% { transform:rotate(-14deg) translateY(0); } 50% { transform:rotate(16deg) translateY(-2px); } }
  @keyframes splashCard {
    0% { opacity:0; transform:translateX(-50%) translateY(16px) scale(.7) rotate(-2deg); filter:blur(8px); }
    22% { opacity:1; transform:translateX(-50%) translateY(0) scale(1.06) rotate(0deg); filter:blur(0); }
    72% { opacity:1; transform:translateX(-50%) translateY(0) scale(1); filter:blur(0); }
    100% { opacity:0; transform:translateX(-50%) translateY(-14px) scale(.96); filter:blur(4px); }
  }
  @keyframes spIco { 0% { transform:scale(.2) rotate(-45deg); } 60% { transform:scale(1.28) rotate(10deg); } 100% { transform:scale(1) rotate(0deg); } }
  @keyframes spSpin { to { transform:rotate(360deg); } }
  @keyframes nodeCelebrate {
    0% { transform:scale(1); }
    38% { transform:translateY(-5px) scale(1.14); color:var(--accent); border-color:var(--accent); box-shadow:0 0 24px color-mix(in srgb, var(--accent) 55%, transparent); }
    100% { transform:scale(1); }
  }

  :where(button, select, input, textarea):focus-visible { outline:2px solid var(--lime); outline-offset:2px; }
  #task:focus-visible, #palette-input:focus-visible { outline:none; }

  /* ---------- retro ---------- */
  [data-theme="retro"] .panel, [data-theme="retro"] #models-panel, [data-theme="retro"] #cmds, [data-theme="retro"] #bar, [data-theme="retro"] header {
    backdrop-filter:none; -webkit-backdrop-filter:none;
  }
  [data-theme="retro"] .line { border-radius:4px; background:rgba(255,255,255,.015); }
  [data-theme="retro"] .palette-box, [data-theme="retro"] .modal-box { border-radius:8px; }
  [data-theme="retro"] #send { text-transform:uppercase; letter-spacing:1px; }
  [data-theme="retro"] header h1 .brand { background:none; -webkit-background-clip:initial; background-clip:initial; color:var(--lime); text-shadow:0 0 12px rgba(51,255,51,.45); }

  @media (max-width: 720px) {
    header { padding:10px 12px; gap:8px; }
    header h1 { font-size:17px; }
    .byline { display:none; }
    main { padding:14px 10px 18px; }
    #welcome { margin-top:3vh; }
    #cmds { padding:8px 12px 4px; }
    #bar { flex-wrap:wrap; padding:8px 12px 12px; }
    #task { flex-basis:100%; order:-1; }
    #send, #stop, #mode { flex:1; }
    #models-panel, .panel { padding-left:12px; padding-right:12px; }
    .line { padding-right:36px; }
    #role-rail { padding:6px 10px 7px; }
    .rail-track { gap:5px; }
    .role-node { font-size:10.5px; padding:4px 6px; gap:4px; }
    .role-node .rn-ico { font-size:12px; }
    .splash-card { padding:10px 16px 10px 13px; gap:8px; }
    .splash-card .sp-sub { display:none; }
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration:.001ms !important; animation-iteration-count:1 !important; transition-duration:.001ms !important; }
  }
</style>
</head>
<body>
<div id="app">
  <header>
    <h1><span class="leaf">🌿</span><span class="brand">Chill AI</span></h1>
    <span class="byline">Made By GaGGo</span>
    <div class="head-right">
      <div id="themes" role="group" aria-label="Tema">
        <button class="theme-btn active" data-theme="weed" title="Weed-tema" aria-label="Weed-tema">🌿</button>
        <button class="theme-btn" data-theme="retro" title="Retro-terminal" aria-label="Retro-tema">🕹</button>
        <button class="theme-btn" data-theme="light" title="Ljust tema" aria-label="Ljust tema">☀</button>
      </div>
      <button id="new-tab" class="mini-btn" title="Öppna ny flik – parallell chatt">🪟 Ny flik</button>
      <div class="head-badge" id="head-badge">🦎 lokal · Ollama</div>
    </div>
  </header>

  <div id="role-rail" data-role="" aria-label="Agentflöde: Planerare, Tänkare, Byggare, Översittare">
    <div class="rail-leaves" aria-hidden="true"><span>🍃</span><span>🌿</span><span>🍃</span><span>🌿</span><span>🍃</span></div>
    <div class="rail-track" id="rail-track">
      <div class="rail-orb" id="rail-orb" aria-hidden="true"></div>
      <div class="role-node" data-role="planner" title="Planerare – gör upp planen"><span class="rn-ico" aria-hidden="true">🧠</span><span class="rn-label">Planerare</span><span class="rn-leaf" aria-hidden="true">🍃</span></div>
      <div class="role-node" data-role="thinker" title="Tänkare – tänker och svarar på frågor"><span class="rn-ico" aria-hidden="true">💭</span><span class="rn-label">Tänkare</span><span class="rn-leaf" aria-hidden="true">🍃</span></div>
      <div class="role-node" data-role="coder" title="Byggare – använder verktyg och skriver kod"><span class="rn-ico" aria-hidden="true">🔧</span><span class="rn-label">Byggare</span><span class="rn-leaf" aria-hidden="true">🍃</span></div>
      <div class="role-node" data-role="overseer" title="Översittare – granskar plan och resultat"><span class="rn-ico" aria-hidden="true">👁</span><span class="rn-label">Översittare</span><span class="rn-leaf" aria-hidden="true">🍃</span></div>
    </div>
  </div>
  <div id="role-splash" aria-hidden="true"></div>

  <main id="main">
    <div id="welcome">
      <div class="welcome-mark">🌿</div>
      <h2>Vad ska vi bygga idag?</h2>
      <p>Chill AI planerar, bygger och testar i din arbetskatalog – lokalt med Ollama eller med online-modeller. Skriv en uppgift nedan så sätter vi igång.</p>
      <div class="chips">
        <button class="chip" type="button" data-fill="Bygg en app som ">🚀 Bygg en app</button>
        <button class="chip" type="button" data-fill="Fixa buggen: ">🐛 Fixa en bugg</button>
        <button class="chip" type="button" data-fill="Skriv tester för ">🧪 Skriv tester</button>
        <button class="chip" type="button" data-fill="Förklara hur ">💡 Förklara koden</button>
        <button class="chip" type="button" data-fill="Lägg till funktionen ">✨ Lägg till funktion</button>
      </div>
      <div class="hints"><kbd>Ctrl</kbd>+<kbd>K</kbd> kommandon <span>·</span> <kbd>Ctrl</kbd>+<kbd>Enter</kbd> kör <span>·</span> <kbd>Esc</kbd> stoppar</div>
    </div>
    <div id="log" role="log" aria-live="polite"></div>
  </main>

  <section id="models-panel">
    <div class="panel-label">🌱 Modell</div>
    <div id="models">
      <select id="model" title="Välj modell (lokal eller online)" aria-label="Modell"></select>
      <label id="free-filter" class="set"><input id="filter-free" type="checkbox"> 🌿 Bara gratis</label>
    </div>
    <div id="roles-row">
      <label class="set">Planerare <select id="set-planner" aria-label="Planerarmodell"></select></label>
      <label class="set">Tänkare <select id="set-thinker" aria-label="Tänkarmodell"></select></label>
      <label class="set">Byggare <select id="set-coder" aria-label="Byggarmodell"></select></label>
      <label class="set">Översittare <select id="set-overseer" aria-label="Översittarmodell"></select></label>
      <label class="set"><input id="set-oversight" type="checkbox"> Översittare aktiv</label>
    </div>
  </section>

  <section id="online-panel" class="panel hidden">
    <div class="panel-inner">
      <select id="online-provider" title="Leverantör" aria-label="Online-leverantör"></select>
      <input id="online-key" class="grow" type="password" placeholder="API-nyckel (sparas lokalt i ~/.chill)" autocomplete="off" aria-label="API-nyckel">
      <button id="online-save">Spara nyckel</button>
      <button id="online-clear">Ta bort nyckel</button>
      <button id="online-fetch">Hämta modeller</button>
      <span id="online-status" class="status"></span>
      <div id="online-quota" class="status" style="flex-basis:100%"></div>
      <button id="online-reset-cooldown" title="Rensa paus efter 429/kvotfel så nya försök kan göras direkt">♻ Nollställ cooldown</button>
      <div id="online-models-row">
        <select id="online-model" class="hidden" title="Välj online-modell" aria-label="Online-modell"></select>
      </div>
    </div>
  </section>

  <section id="settings-panel" class="panel hidden">
    <div class="panel-label">⚙ Inställningar</div>
    <div class="panel-inner">
      <label class="set">Max steg <input id="set-maxsteps" type="number" min="0" max="10000" style="width:80px" title="0 = obegränsat"></label>
      <label class="set">Max etapper <input id="set-maxcont" type="number" min="0" max="10" style="width:70px"></label>
      <label class="set"><input id="set-auto" type="checkbox"> Autopilot</label>
      <label class="set"><input id="set-train" type="checkbox"> Autoträning</label>
      <label class="set"><input id="set-learn" type="checkbox"> Autolärdom</label>
      <label class="set"><input id="set-save" type="checkbox"> Spara sessioner</label>
      <label class="set"><input id="set-subagents" type="checkbox"> Auto-subagenter</label>
      <label class="set"><input id="set-fallback" type="checkbox"> Auto-fallback till lokal</label>
      <button id="settings-save">Spara</button>
      <button id="settings-reload">Ladda om</button>
      <span id="settings-status" class="status"></span>
    </div>
  </section>

  <section id="training-panel" class="panel hidden">
    <div class="panel-label">🎓 Träning</div>
    <div class="panel-inner">
      <span id="training-info" class="status">…</span>
      <button id="training-export">Exportera dataset</button>
      <button id="training-start">Starta träning</button>
      <span id="training-status" class="status"></span>
    </div>
  </section>

  <section id="files-panel" class="panel hidden">
    <div class="panel-label">📝 Ändrade filer</div>
    <div class="panel-inner" id="files-list"></div>
  </section>

  <section id="checkpoints-panel" class="panel hidden">
    <div class="panel-label">↩ Checkpoints – senaste först, ↩ Ångra återställer filerna</div>
    <div class="panel-inner" id="checkpoints-list"></div>
  </section>

  <section id="skills-panel" class="panel hidden">
    <div class="panel-label">🧩 Skills – slå på/av (lägg .md-filer i ~/.chill/skills eller .chill/skills)</div>
    <div class="panel-inner" id="skills-list"></div>
  </section>

  <section id="mcp-panel" class="panel hidden">
    <div class="panel-label">🔌 MCP-servrar – verktyg från config.mcpServers</div>
    <div class="panel-inner" id="mcp-list"></div>
  </section>

  <section id="jobs-panel" class="panel hidden">
    <div class="panel-label">📋 Körningskö – jobb körs i bakgrunden (ett i taget)</div>
    <div class="panel-inner" id="jobs-list"></div>
    <div class="panel-inner" style="margin-top:6px">
      <button id="jobs-clear" title="Ta bort klara, misslyckade och avbrutna jobb ur historiken">🧹 Rensa avslutade jobb</button>
    </div>
    <div class="panel-inner" style="margin-top:8px">
      <input id="job-task" class="grow" type="text" placeholder="Uppgift att lägga i kön…" aria-label="Uppgift till kön">
      <button id="job-add">➕ Lägg i kö</button>
    </div>
    <div class="panel-label" style="margin-top:12px">⏰ Scheman – intervall (30m, 2h) eller dagligen (08:00)</div>
    <div class="panel-inner">
      <input id="schedule-task" class="grow" type="text" placeholder="Schemalagd uppgift…" aria-label="Schemalagd uppgift">
      <input id="schedule-when" type="text" placeholder="30m eller 08:00" style="width:150px" aria-label="När schemat ska köras">
      <button id="schedule-add">⏰ Lägg till schema</button>
    </div>
    <div class="panel-inner" id="schedules-list" style="margin-top:6px"></div>
    <div class="panel-inner" style="margin-top:6px"><span id="jobs-status" class="status"></span></div>
  </section>

  <section id="subagent-panel" class="panel hidden">
    <div class="panel-label">🌳 Subagent-träd – klicka för transcript</div>
    <div class="panel-inner" id="subagent-tree"></div>
  </section>

  <div id="cmds">
    <button id="cmd-plan" title="Visa bara planen">📋 Plan</button>
    <button id="cmd-sessions" title="Sparade sessioner – visa eller återuppta">🗂 Sessions</button>
    <button id="cmd-lessons" title="Inlärda lärdomar – visa eller ta bort">📚 Lärdomar</button>
    <button id="cmd-auto" title="Autopilot på">⚡ Auto</button>
    <button id="cmd-safe" title="Fråga före varje steg">🛡 Safe</button>
    <button id="cmd-check" title="Kontrollera modeller">✅ Check</button>
    <button id="cmd-online" title="Online-modeller och API-nycklar">🔑 Online</button>
    <button id="cmd-settings" title="Inställningar">⚙ Inställningar</button>
    <button id="cmd-training" title="Träningsstatus">🎓 Träning</button>
    <button id="cmd-scan" title="Kartlägg maskinen">🖥 Scan</button>
    <button id="cmd-files" title="Filer som ändrades i senaste körningen">📝 Filer</button>
    <button id="cmd-skills" title="Skills och plugins">🧩 Skills</button>
    <button id="cmd-mcp" title="MCP-servrar och deras verktyg">🔌 MCP</button>
    <button id="cmd-subagents" title="Live-träd över subagenter">🌳 Subagenter</button>
    <button id="cmd-jobs" title="Körningskö och scheman">📋 Kö</button>
    <button id="cmd-undo" title="Ångra senaste körningen (återställ filer)">↩ Ångra</button>
    <button id="cmd-checkpoints" title="Visa alla återställningspunkter">🕰 Checkpoints</button>
    <button id="cmd-security" title="Säkerhetsskanning med trivy">🔒 Säkerhet</button>
    <button id="cmd-newchat" title="Rensa chatten">🧹 Ny chatt</button>
    <button id="cmd-exit" title="Stäng fliken">🚪 Avsluta</button>
  </div>

  <div id="bar">
    <button id="mode" title="Växla mellan Build och Plan">🌿 Build</button>
    <textarea id="task" placeholder="Beskriv uppgiften… (Enter = kör, Shift+Enter = ny rad)" aria-label="Uppgift"></textarea>
    <button id="send">Kör</button>
    <button id="stop" disabled>Stopp</button>
  </div>
</div>

<div id="palette" class="overlay hidden">
  <div class="palette-box">
    <input id="palette-input" placeholder="Skriv ett kommando… (t.ex. online, träning, tema)" aria-label="Kommandopalett">
    <div id="palette-list"></div>
  </div>
</div>

<div id="modal" class="overlay hidden">
  <div class="modal-box">
    <div class="modal-head"><strong id="modal-title"></strong><button id="modal-close" aria-label="Stäng">✕</button></div>
    <div id="modal-body"></div>
  </div>
</div>

<script>
const el = (id) => document.getElementById(id);
const log = el("log"), main = el("main"), input = el("task"), sendBtn = el("send"), stopBtn = el("stop"), modelSel = el("model"), modeBtn = el("mode");
const MAX_LINES = 400;
const entries = [];
let busy = false, streamEntry = null, streamDiv = null, controller = null, mode = "build";
let onlineSelection = null, onlineProviders = [], pendingResume = null, lastPlanTask = null, localModels = [];
const changedFiles = new Set();
const subagentRuns = new Map();
let saveTimer = null;

// ---------- tema ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === "light" ? "#f2faf4" : (t === "retro" ? "#050505" : "#050d08");
  document.querySelectorAll(".theme-btn").forEach((b) => b.classList.toggle("active", b.dataset.theme === t));
  try { localStorage.setItem("chill-theme", t); } catch (e) {}
}
document.querySelectorAll(".theme-btn").forEach((b) => b.addEventListener("click", () => applyTheme(b.dataset.theme)));
try { applyTheme(localStorage.getItem("chill-theme") || "weed"); } catch (e) { applyTheme("weed"); }

// ---------- agentflöde (Planerare → Tänkare → Byggare → Översittare) ----------
const ROLE_META = {
  planner: { label: "Planerare", ico: "🧠", sub: "planerar" },
  thinker: { label: "Tänkare", ico: "💭", sub: "tänker" },
  coder: { label: "Byggare", ico: "🔧", sub: "bygger" },
  overseer: { label: "Översittare", ico: "👁", sub: "granskar" },
};
let activeRole = null;
let roleSplashTimer = null;
let roleCelebrateTimer = null;
function roleNodes() {
  return Array.prototype.slice.call(document.querySelectorAll("#role-rail .role-node"));
}
function roleNode(role) {
  return document.querySelector('#role-rail .role-node[data-role="' + role + '"]');
}
function prefersReducedMotion() {
  try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
}
function roleSplash(role) {
  const box = el("role-splash");
  const meta = ROLE_META[role];
  if (!box || !meta) return;
  box.innerHTML = "";
  const card = document.createElement("div");
  card.className = "splash-card";
  card.dataset.role = role;
  const ico = document.createElement("span");
  ico.className = "sp-ico"; ico.textContent = meta.ico;
  const name = document.createElement("span");
  name.className = "sp-name"; name.textContent = meta.label;
  const sub = document.createElement("span");
  sub.className = "sp-sub"; sub.textContent = meta.sub;
  card.appendChild(ico); card.appendChild(name); card.appendChild(sub);
  box.appendChild(card);
  box.classList.add("show");
  const weed = document.documentElement.dataset.theme === "weed";
  if (weed && !prefersReducedMotion() && box.animate) {
    const glyphs = ["🍃", "🌿", "🍃", "💨", "✨", "🌱"];
    for (let i = 0; i < 20; i++) {
      const p = document.createElement("span");
      p.className = "sp-particle";
      p.textContent = glyphs[i % glyphs.length];
      p.style.fontSize = (11 + Math.random() * 20) + "px";
      box.appendChild(p);
      if (!p.animate) continue;
      const ang = Math.random() * Math.PI * 2;
      const dist = 90 + Math.random() * 280;
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist * 0.62 - 24;
      const rot = (Math.random() * 2 - 1) * 560;
      p.animate([
        { transform: "translate(-50%, -50%) translate(0px, 0px) rotate(0deg) scale(.35)", opacity: 0 },
        { transform: "translate(-50%, -50%) translate(" + (dx * 0.45) + "px," + (dy * 0.45) + "px) rotate(" + (rot * 0.5) + "deg) scale(1.18)", opacity: 1, offset: 0.28 },
        { transform: "translate(-50%, -50%) translate(" + dx + "px," + (dy + 70) + "px) rotate(" + rot + "deg) scale(.7)", opacity: 0 }
      ], { duration: 950 + Math.random() * 750, delay: Math.random() * 130, easing: "cubic-bezier(.16,.8,.3,1)", fill: "both" });
    }
  }
  clearTimeout(roleSplashTimer);
  roleSplashTimer = setTimeout(() => {
    box.classList.remove("show");
    box.innerHTML = "";
  }, 1300);
}
function setRole(role) {
  const meta = ROLE_META[role];
  if (!meta || role === activeRole) return;
  const prev = activeRole;
  activeRole = role;
  const rail = el("role-rail");
  if (rail) {
    rail.dataset.role = role;
    rail.setAttribute("aria-label", "Agentflöde – aktiv: " + meta.label);
  }
  const prevNode = prev ? roleNode(prev) : null;
  const nextNode = roleNode(role);
  roleNodes().forEach((n) => {
    n.classList.toggle("active", n.dataset.role === role);
    if (n.dataset.role !== role && n.classList.contains("active")) n.classList.remove("active");
  });
  if (prevNode) prevNode.classList.add("visited");
  if (nextNode) nextNode.classList.add("visited");
  const orb = el("rail-orb"), track = el("rail-track");
  if (orb && track && nextNode) {
    const tr = track.getBoundingClientRect();
    const nr = nextNode.getBoundingClientRect();
    const tx = nr.left - tr.left + nr.width / 2;
    const ty = nr.top - tr.top + nr.height / 2;
    let fx = -12, fy = ty;
    if (prevNode) {
      const pr = prevNode.getBoundingClientRect();
      fx = pr.left - tr.left + pr.width / 2;
      fy = pr.top - tr.top + pr.height / 2;
    }
    orb.style.transform = "translate(" + (tx - 6) + "px," + (ty - 6) + "px)";
    if (orb.animate && !prefersReducedMotion()) {
      const weed = document.documentElement.dataset.theme === "weed";
      const lift = weed ? 30 : 12;
      orb.animate([
        { transform: "translate(" + (fx - 6) + "px," + (fy - 6) + "px) scale(" + (weed ? ".5" : ".8") + ")", opacity: 0 },
        { transform: "translate(" + ((fx + tx) / 2 - 6) + "px," + (Math.min(fy, ty) - lift - 6) + "px) scale(" + (weed ? "2" : "1.4") + ")", opacity: 1, offset: 0.55 },
        { transform: "translate(" + (tx - 6) + "px," + (ty - 6) + "px) scale(.8)", opacity: 0 }
      ], { duration: 800, easing: "cubic-bezier(.2,.85,.25,1)" });
    }
  }
  roleSplash(role);
}
function finishRoles() {
  activeRole = null;
  const rail = el("role-rail");
  if (rail) {
    rail.dataset.role = "";
    rail.setAttribute("aria-label", "Agentflöde: Planerare, Tänkare, Byggare, Översittare");
    rail.classList.remove("celebrate");
    void rail.offsetWidth;
    rail.classList.add("celebrate");
    clearTimeout(roleCelebrateTimer);
    roleCelebrateTimer = setTimeout(() => rail.classList.remove("celebrate"), 1400);
  }
  roleNodes().forEach((n) => n.classList.remove("active", "visited"));
}
function resetRoles() {
  activeRole = null;
  clearTimeout(roleSplashTimer);
  clearTimeout(roleCelebrateTimer);
  const rail = el("role-rail");
  if (rail) {
    rail.dataset.role = "";
    rail.setAttribute("aria-label", "Agentflöde: Planerare, Tänkare, Byggare, Översittare");
    rail.classList.remove("celebrate");
  }
  roleNodes().forEach((n) => n.classList.remove("active", "visited"));
  const box = el("role-splash");
  if (box) { box.classList.remove("show"); box.innerHTML = ""; }
}
function noteRole(e) {
  switch (e.type) {
    case "plan":
      if (!activeRole) setRole("planner");
      break;
    case "status": {
      const m = String(e.message || "");
      if (/^Planerar\\b/.test(m)) setRole("planner");
      else if (/Översittaren/.test(m)) setRole("overseer");
      break;
    }
    case "ask": case "token": case "thinking": case "ask_answer":
      setRole("thinker");
      break;
    case "tool": case "tool_result": case "subagent": case "subagent_start":
    case "sub_tool": case "subagent_result": case "sub_tool_result": case "subagent_done":
      setRole("coder");
      break;
    case "overseer":
      setRole("overseer");
      break;
    case "done":
      finishRoles();
      break;
    case "end":
      if (activeRole) finishRoles();
      break;
  }
}

// ---------- logg ----------
function esc(s) { return String(s).split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;"); }
function md(text) {
  const FENCE = String.fromCharCode(96).repeat(3);
  const TICK = String.fromCharCode(96);
  const lines = String(text).split("\\n");
  let out = "", inCode = false, code = "";
  const inline = (s) => {
    let h = esc(s);
    h = h.split(TICK).map((p, i) => (i % 2 ? "<code>" + p + "</code>" : p)).join("");
    h = h.split("**").map((p, i) => (i % 2 ? "<strong>" + p + "</strong>" : p)).join("");
    return h;
  };
  for (const line of lines) {
    if (line.trim().startsWith(FENCE)) {
      if (inCode) { out += "<pre><code>" + esc(code) + "</code></pre>"; code = ""; inCode = false; }
      else inCode = true;
      continue;
    }
    if (inCode) { code += line + "\\n"; continue; }
    if (line.startsWith("- ")) { out += "<div class='md-li'>• " + inline(line.slice(2)) + "</div>"; continue; }
    if (line.startsWith("#")) { let t = line; while (t.startsWith("#")) t = t.slice(1); out += "<div class='md-h'>" + inline(t.trim()) + "</div>"; continue; }
    out += inline(line) + "<br>";
  }
  if (inCode && code) out += "<pre><code>" + esc(code) + "</code></pre>";
  return out;
}
const MD_CLASSES = ["answer", "done", "ask", "plan"];
function renderEntry(entry, div) {
  div.className = "line " + entry.cls;
  if (MD_CLASSES.indexOf(entry.cls) >= 0) div.innerHTML = md(entry.text);
  else div.textContent = entry.text;
  return div;
}
function makeLine(entry) {
  const div = document.createElement("div");
  renderEntry(entry, div);
  const copy = document.createElement("button");
  copy.className = "copy-btn";
  copy.textContent = "📋";
  copy.title = "Kopiera";
  copy.setAttribute("aria-label", "Kopiera raden");
  copy.addEventListener("click", () => {
    try { navigator.clipboard.writeText(entry.text); } catch (e) {}
    copy.textContent = "✓";
    setTimeout(() => { copy.textContent = "📋"; }, 1200);
  });
  div.appendChild(copy);
  return div;
}
function nearBottom() { return main.scrollTop + main.clientHeight >= main.scrollHeight - 80; }
function scrollDown() { main.scrollTop = main.scrollHeight; }
function trimDom() { while (log.children.length > MAX_LINES) log.removeChild(log.firstChild); }
function toggleWelcome() {
  const w = el("welcome");
  if (w) w.classList.toggle("show", log.children.length === 0);
}
function saveLogSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem("chill-log", JSON.stringify(entries.slice(-MAX_LINES))); } catch (e) {}
  }, 400);
}
function addLine(text, cls) {
  const entry = { text: String(text), cls: cls || "" };
  entries.push(entry);
  while (entries.length > MAX_LINES) entries.shift();
  const stick = nearBottom();
  log.appendChild(makeLine(entry));
  trimDom();
  toggleWelcome();
  if (stick) scrollDown();
  saveLogSoon();
  return entry;
}
(function restoreLog() {
  try {
    const saved = JSON.parse(localStorage.getItem("chill-log") || "[]");
    if (!Array.isArray(saved)) return;
    saved.forEach((e) => {
      if (!e || typeof e.text !== "string") return;
      entries.push({ text: e.text, cls: e.cls || "" });
      log.appendChild(makeLine(entries[entries.length - 1]));
    });
    trimDom();
    toggleWelcome();
    scrollDown();
  } catch (e) {}
})();
document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
  input.value = c.dataset.fill || "";
  input.focus();
  try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
}));

// ---------- modal & palett ----------
function openModal(title) {
  el("modal-title").textContent = title;
  const body = el("modal-body");
  body.innerHTML = "";
  el("modal").classList.remove("hidden");
  return body;
}
el("modal-close").addEventListener("click", () => el("modal").classList.add("hidden"));
el("modal").addEventListener("click", (e) => { if (e.target === el("modal")) el("modal").classList.add("hidden"); });

const palette = el("palette"), paletteInput = el("palette-input"), paletteList = el("palette-list");
const actions = [];
function action(label, fn) { actions.push({ label, fn }); }
function renderPalette(filter) {
  paletteList.innerHTML = "";
  const q = (filter || "").toLowerCase();
  actions.filter((a) => a.label.toLowerCase().indexOf(q) >= 0).forEach((a, i) => {
    const b = document.createElement("button");
    b.className = "palette-item" + (i === 0 ? " sel" : "");
    b.textContent = a.label;
    b.addEventListener("click", () => { closePalette(); a.fn(); });
    paletteList.appendChild(b);
  });
}
function openPalette() { palette.classList.remove("hidden"); paletteInput.value = ""; renderPalette(""); paletteInput.focus(); }
function closePalette() { palette.classList.add("hidden"); }
paletteInput.addEventListener("input", () => renderPalette(paletteInput.value));
paletteInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePalette();
  if (e.key === "Enter") { const first = paletteList.querySelector(".palette-item"); if (first) first.click(); }
});
palette.addEventListener("click", (e) => { if (e.target === palette) closePalette(); });

// ---------- läge ----------
function setMode(next) {
  mode = next;
  modeBtn.textContent = mode === "build" ? "🌿 Build" : "📋 Plan";
  modeBtn.classList.toggle("plan", mode === "plan");
}
modeBtn.addEventListener("click", () => setMode(mode === "build" ? "plan" : "build"));
el("cmd-plan").addEventListener("click", () => setMode("plan"));

// ---------- modeller ----------
async function loadModels() {
  try {
    const res = await fetch("/api/models");
    const data = await res.json();
    localModels = data.models || [];
    modelSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = ""; def.textContent = "Standardmodell";
    modelSel.appendChild(def);
    localModels.forEach((m) => {
      const o = document.createElement("option");
      o.value = m; o.textContent = m;
      modelSel.appendChild(o);
    });
    syncRoleSelects();
    loadConfig();
  } catch (e) {}
}
function syncRoleSelects() {
  ["set-planner", "set-thinker", "set-coder", "set-overseer"].forEach((id) => {
    const sel = el(id);
    const cur = sel.value;
    sel.innerHTML = modelSel.innerHTML;
    const exists = Array.from(sel.options).some((o) => o.value === cur);
    if (cur && exists) sel.value = cur;
  });
}
function providerLabel(id) {
  const p = onlineProviders.filter((x) => x.id === id)[0];
  return p ? p.name : id;
}
const onlineModelCache = {};
let freeOnly = false;
function renderModelGroup(provider, models) {
  onlineModelCache[provider] = models;
  paintModelGroup(provider);
  syncRoleSelects();
}
function paintModelGroup(provider) {
  const models = onlineModelCache[provider] || [];
  const groupId = "grp-online-" + provider;
  let grp = document.getElementById(groupId);
  if (!grp) {
    grp = document.createElement("optgroup");
    grp.id = groupId;
    modelSel.appendChild(grp);
  }
  grp.label = "🔑 " + providerLabel(provider) + " (online" + (freeOnly ? " · gratis" : "") + ")";
  grp.innerHTML = "";
  models.filter((m) => !freeOnly || m.free).forEach((m) => {
    const o = document.createElement("option");
    o.value = "online:" + provider + ":" + m.id;
    o.textContent = m.id + (m.free ? "  (gratis)" : "");
    grp.appendChild(o);
  });
  if (!grp.children.length) grp.remove();
}
async function mergeProviderModels(provider) {
  try {
    const res = await fetch("/api/online/models?provider=" + encodeURIComponent(provider));
    const data = await res.json();
    if (data.error || !data.models) return;
    renderModelGroup(provider, data.models);
  } catch (e) {}
}
async function mergeAllOnline() {
  try {
    const res = await fetch("/api/online");
    const data = await res.json();
    onlineProviders = data.providers || [];
    onlineProviders.filter((p) => p.hasKey).forEach((p) => mergeProviderModels(p.id));
  } catch (e) {}
}
loadModels();
mergeAllOnline();
loadConfig();
modelSel.addEventListener("change", () => {
  const v = modelSel.value;
  const om = el("online-model");
  om.value = "";
  if (v.indexOf("online:") === 0) {
    const rest = v.slice(7);
    const idx = rest.indexOf(":");
    const provider = rest.slice(0, idx);
    const model = rest.slice(idx + 1);
    onlineSelection = { provider: provider, model: model };
    el("head-badge").textContent = "🔑 " + provider;
    addLine("Online-modell: " + model + " (" + provider + ")", "ok");
  } else {
    onlineSelection = null;
    el("head-badge").textContent = "🦎 lokal · Ollama";
    addLine("Modell: " + (v || "standard"), "dim");
  }
});

const freeFilter = el("filter-free");
try {
  freeOnly = localStorage.getItem("chill-free-only") === "1";
  freeFilter.checked = freeOnly;
} catch (e) {}
freeFilter.addEventListener("change", () => {
  freeOnly = freeFilter.checked;
  try { localStorage.setItem("chill-free-only", freeOnly ? "1" : "0"); } catch (e) {}
  Object.keys(onlineModelCache).forEach(paintModelGroup);
  const exists = Array.from(modelSel.options).some((o) => o.value === modelSel.value);
  if (!exists) {
    modelSel.value = "";
    onlineSelection = null;
    el("head-badge").textContent = "🦎 lokal · Ollama";
  }
  syncRoleSelects();
  addLine(freeOnly ? "Filter: bara gratis-modeller" : "Filter: alla modeller", "dim");
});

// ---------- online ----------
const onlineProvider = el("online-provider"), onlineKey = el("online-key"), onlineStatus = el("online-status"), onlineModelSel = el("online-model");
function setOnlineStatus(text, cls) { onlineStatus.textContent = text; onlineStatus.className = "status " + (cls || ""); }
el("cmd-online").addEventListener("click", () => {
  const panel = el("online-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadOnline();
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
    const q = data.quota || [];
    const nowMs = Date.now();
    el("online-quota").textContent = q.length
      ? "📊 Idag: " + q.map((x) => {
          const cooling = x.cooldownUntil && Date.parse(x.cooldownUntil) > nowMs;
          return providerLabel(x.id) + " " + x.requests + " anrop" + (x.errors ? " (" + x.errors + " fel)" : "") + (x.lastStatus && x.lastStatus !== 200 ? " · senast HTTP " + x.lastStatus : "") + (cooling ? " · ⏸ pausad till " + new Date(x.cooldownUntil).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" }) : "");
        }).join(" · ")
      : "";
  } catch (e) { setOnlineStatus("? " + e.message, "fail"); }
}
function updateOnlineProvider() {
  const p = onlineProviders.filter((x) => x.id === onlineProvider.value)[0];
  setOnlineStatus(p ? (p.hasKey ? "✓ nyckel finns" : "ingen nyckel sparad") : "");
}
el("online-reset-cooldown").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/online/cooldown/clear", { method: "POST" });
    const d = await res.json();
    if (d.error) { setOnlineStatus("✗ " + d.error, "fail"); return; }
    addLine("♻ Cooldown nollställd – online-modeller kan provas igen.", "dim");
    await loadOnline();
  } catch (e) { setOnlineStatus("✗ " + e.message, "fail"); }
});
onlineProvider.addEventListener("change", () => {
  updateOnlineProvider();
  onlineModelSel.innerHTML = "";
  onlineModelSel.classList.add("hidden");
  onlineSelection = null;
});
async function saveOnlineKey(key) {
  const res = await fetch("/api/online/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: onlineProvider.value, key: key }) });
  const data = await res.json();
  if (data.error) { setOnlineStatus("✗ " + data.error, "fail"); return false; }
  setOnlineStatus(key ? "✓ nyckel sparad" : "nyckel borttagen", key ? "ok" : "");
  await loadOnline();
  return true;
}
el("online-save").addEventListener("click", async () => { const ok = await saveOnlineKey(onlineKey.value.trim()); if (ok) onlineKey.value = ""; });
el("online-clear").addEventListener("click", async () => { await saveOnlineKey(""); onlineKey.value = ""; });
el("online-fetch").addEventListener("click", async () => {
  const provider = onlineProvider.value;
  setOnlineStatus("hämtar modeller…");
  onlineModelSel.innerHTML = "";
  onlineModelSel.classList.add("hidden");
  try {
    const res = await fetch("/api/online/models?provider=" + encodeURIComponent(provider));
    const data = await res.json();
    if (data.error) { setOnlineStatus("✗ " + data.error, "fail"); return; }
    const models = data.models || [];
    setOnlineStatus(models.length + " modeller" + (data.freeCount ? " (" + data.freeCount + " gratis)" : ""));
    const local = document.createElement("option");
    local.value = ""; local.textContent = "🖥 Lokal (Ollama)";
    onlineModelSel.appendChild(local);
    models.filter((m) => !freeOnly || m.free).forEach((m) => {
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = m.id + (m.free ? "  (gratis)" : "");
      onlineModelSel.appendChild(o);
    });
    onlineModelSel.classList.remove("hidden");
    renderModelGroup(provider, models);
  } catch (e) { setOnlineStatus("✗ " + e.message, "fail"); }
});
onlineModelSel.addEventListener("change", () => {
  if (!onlineModelSel.value) {
    onlineSelection = null;
    addLine("Modell: lokal (Ollama)", "dim");
  } else {
    onlineSelection = { provider: onlineProvider.value, model: onlineModelSel.value };
    el("head-badge").textContent = "🔑 " + onlineProvider.value;
    addLine("Online-modell: " + onlineModelSel.value + " (" + onlineProvider.value + ")", "ok");
  }
});

// ---------- inställningar ----------
el("cmd-settings").addEventListener("click", () => {
  const panel = el("settings-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadConfig();
});
async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    const c = await res.json();
    el("set-planner").value = (c.models && c.models.planner) || "";
    el("set-thinker").value = (c.models && c.models.thinker) || "";
    el("set-coder").value = (c.models && c.models.coder) || "";
    el("set-overseer").value = (c.models && c.models.overseer) || "";
    el("set-oversight").checked = Boolean(c.oversight);
    el("set-maxsteps").value = c.maxSteps ?? 25;
    el("set-maxcont").value = c.maxContinuations ?? 2;
    el("set-auto").checked = Boolean(c.autopilot);
    el("set-train").checked = Boolean(c.autoTrain);
    el("set-learn").checked = Boolean(c.autoLearn);
    el("set-save").checked = c.saveSessions !== false;
    el("set-subagents").checked = c.autoSubagents !== false;
    el("set-fallback").checked = c.onlineFallback !== false;
    setSettingsStatus("inläst");
  } catch (e) { setSettingsStatus("? " + e.message, "fail"); }
}
function setSettingsStatus(t, cls) { el("settings-status").textContent = t; el("settings-status").className = "status " + (cls || ""); }
async function postConfig(payload) {
  try {
    const res = await fetch("/api/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const data = await res.json();
    if (data.error) setSettingsStatus("✗ " + data.error, "fail");
    else setSettingsStatus("✓ sparat", "ok");
  } catch (e) { setSettingsStatus("✗ " + e.message, "fail"); }
}
async function saveRoles() {
  await postConfig({
    models: { planner: el("set-planner").value, thinker: el("set-thinker").value, coder: el("set-coder").value, overseer: el("set-overseer").value },
    oversight: el("set-oversight").checked,
  });
}
el("settings-save").addEventListener("click", () => postConfig({
  models: { planner: el("set-planner").value, thinker: el("set-thinker").value, coder: el("set-coder").value, overseer: el("set-overseer").value },
  oversight: el("set-oversight").checked,
  maxSteps: el("set-maxsteps").value === "" ? 25 : Number(el("set-maxsteps").value),
  maxContinuations: Number(el("set-maxcont").value) || 0,
  autopilot: el("set-auto").checked,
  autoTrain: el("set-train").checked,
  autoLearn: el("set-learn").checked,
  saveSessions: el("set-save").checked,
  autoSubagents: el("set-subagents").checked,
  onlineFallback: el("set-fallback").checked,
}));
["set-planner", "set-thinker", "set-coder", "set-overseer"].forEach((id) => {
  el(id).addEventListener("change", () => {
    saveRoles();
    addLine("Roll: " + id.replace("set-", "") + " = " + (el(id).value || "standard"), "dim");
  });
});
el("set-oversight").addEventListener("change", () => {
  saveRoles();
  addLine("Översittare " + (el("set-oversight").checked ? "på" : "av"), "dim");
});
el("settings-reload").addEventListener("click", loadConfig);

// ---------- träning ----------
el("cmd-training").addEventListener("click", () => {
  const panel = el("training-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadTraining();
});
async function loadTraining() {
  try {
    const res = await fetch("/api/training");
    const t = await res.json();
    el("training-info").textContent = "Sessioner: " + t.sessions + " · dataset: " + t.datasetSamples + " exempel (min " + t.minSamples + ")" + (t.running ? " · träning körs" : (t.stale ? " · senaste träning: " + t.stale : ""));
  } catch (e) { el("training-info").textContent = "? " + e.message; }
}
el("training-export").addEventListener("click", async () => {
  el("training-status").textContent = "exporterar…";
  const res = await fetch("/api/training/export", { method: "POST" });
  const d = await res.json();
  el("training-status").textContent = d.error ? "✗ " + d.error : "✓ " + d.samples + " exempel → " + d.outFile;
  loadTraining();
});
el("training-start").addEventListener("click", async () => {
  el("training-status").textContent = "startar…";
  const res = await fetch("/api/training/start", { method: "POST" });
  const d = await res.json();
  el("training-status").textContent = d.started ? "✓ träning startad" : "⏳ " + d.reason;
  loadTraining();
});

// ---------- scan ----------
el("cmd-scan").addEventListener("click", async () => {
  const body = openModal("🖥 Maskinkarta");
  body.textContent = "scannar…";
  try {
    const res = await fetch("/api/scan");
    const d = await res.json();
    body.innerHTML = "";
    const pre = document.createElement("pre");
    pre.textContent = d.text || d.error || "(tomt)";
    body.appendChild(pre);
  } catch (e) { body.textContent = "✗ " + e.message; }
});

// ---------- filer ----------
el("cmd-files").addEventListener("click", () => {
  const panel = el("files-panel");
  panel.classList.toggle("hidden");
  renderFiles();
});
function renderFiles() {
  const list = el("files-list");
  list.innerHTML = "";
  if (!changedFiles.size) {
    const s = document.createElement("span");
    s.className = "status";
    s.textContent = "Inga ändrade filer i den här chatten än.";
    list.appendChild(s);
    return;
  }
  changedFiles.forEach((p) => {
    const b = document.createElement("button");
    b.textContent = "📄 " + p;
    b.addEventListener("click", () => viewFile(p));
    list.appendChild(b);
  });
  const clear = document.createElement("button");
  clear.textContent = "🧹 Rensa";
  clear.addEventListener("click", () => { changedFiles.clear(); renderFiles(); });
  list.appendChild(clear);
}
async function viewFile(p) {
  const body = openModal("📄 " + p);
  body.textContent = "laddar…";
  try {
    const res = await fetch("/api/file?path=" + encodeURIComponent(p));
    const d = await res.json();
    body.innerHTML = "";
    const pre = document.createElement("pre");
    pre.textContent = d.error ? "✗ " + d.error : d.content;
    body.appendChild(pre);
  } catch (e) { body.textContent = "✗ " + e.message; }
}

// ---------- MCP ----------
el("cmd-mcp").addEventListener("click", () => {
  const panel = el("mcp-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadMcpPanel();
});
async function loadMcpPanel() {
  const list = el("mcp-list");
  list.textContent = "ansluter…";
  try {
    const res = await fetch("/api/mcp");
    const data = await res.json();
    const servers = data.servers || [];
    list.innerHTML = "";
    if (!servers.length) {
      const s = document.createElement("span");
      s.className = "status";
      s.textContent = "Inga MCP-servrar i config.mcpServers. Lägg till t.ex. { \\"mcpServers\\": { \\"namn\\": { \\"command\\": \\"npx\\", \\"args\\": [\\"-y\\", \\"paket\\"] } } } i ~/.chill/config.json.";
      list.appendChild(s);
      return;
    }
    servers.forEach((srv) => {
      const row = document.createElement("label");
      row.className = "set";
      row.style.flexBasis = "100%";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !srv.disabled;
      cb.addEventListener("change", async () => {
        await fetch("/api/mcp/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: srv.name, enabled: cb.checked }) });
        addLine("MCP " + srv.name + ": " + (cb.checked ? "på" : "av"), "dim");
        loadMcpPanel();
      });
      const info = document.createElement("span");
      info.className = "status";
      const state = srv.disabled ? "avstängd" : srv.connected ? "✓ ansluten (" + srv.tools.length + " verktyg)" : srv.error ? "✗ " + srv.error : "inte ansluten";
      info.textContent = " " + srv.name + " – " + state + (srv.tools.length ? " · " + srv.tools.map((t) => t.originalName).join(", ") : "");
      row.appendChild(cb);
      row.appendChild(info);
      list.appendChild(row);
    });
  } catch (e) { list.textContent = "✗ " + e.message; }
}

// ---------- körningskö & scheman ----------
let jobsTimer = null;
function jobIcon(status) {
  return status === "done" ? "✓" : status === "failed" ? "✗" : status === "running" ? "⚙" : status === "cancelled" ? "⛔" : "⏳";
}
el("cmd-jobs").addEventListener("click", () => {
  const panel = el("jobs-panel");
  panel.classList.toggle("hidden");
  if (panel.classList.contains("hidden")) {
    if (jobsTimer) clearInterval(jobsTimer);
    jobsTimer = null;
  } else {
    loadJobs();
    jobsTimer = setInterval(() => { if (!document.hidden) loadJobs(); }, 2500);
  }
});
el("jobs-clear").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/jobs/clear", { method: "POST" });
    const d = await res.json();
    if (d.error) { el("jobs-status").textContent = "✗ " + d.error; return; }
    el("jobs-status").textContent = "🧹 Rensade " + d.removed + " avslutade jobb";
    loadJobs();
  } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
});
el("job-add").addEventListener("click", async () => {
  const inp = el("job-task");
  const task = inp.value.trim();
  if (!task) { el("jobs-status").textContent = "Skriv en uppgift först."; return; }
  let payload;
  if (onlineSelection) payload = { task: task, model: onlineSelection.model, onlineProvider: onlineSelection.provider };
  else payload = { task: task, model: modelSel.value, onlineProvider: "" };
  try {
    const res = await fetch("/api/jobs/enqueue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const d = await res.json();
    if (d.error) { el("jobs-status").textContent = "✗ " + d.error; return; }
    inp.value = "";
    el("jobs-status").textContent = "✓ jobb " + d.job.id + " i kön";
    loadJobs();
  } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
});
el("schedule-add").addEventListener("click", async () => {
  const task = el("schedule-task").value.trim();
  const when = el("schedule-when").value.trim();
  try {
    const res = await fetch("/api/schedules", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: task, when: when }) });
    const d = await res.json();
    if (d.error) { el("jobs-status").textContent = "✗ " + d.error; return; }
    el("schedule-task").value = "";
    el("schedule-when").value = "";
    el("jobs-status").textContent = "✓ schema " + d.schedule.id + " sparat";
    loadJobs();
  } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
});
async function loadJobs() {
  try {
    const results = await Promise.all([fetch("/api/jobs"), fetch("/api/schedules")]);
    const data = await results[0].json();
    const sdata = await results[1].json();
    const jobs = data.jobs || [];
    const list = el("jobs-list");
    list.innerHTML = "";
    if (!jobs.length) {
      const sp = document.createElement("span");
      sp.className = "status";
      sp.textContent = "Inga jobb i kön än.";
      list.appendChild(sp);
    }
    jobs.forEach((j) => {
      const row = document.createElement("div");
      row.className = "modal-row";
      const span = document.createElement("span");
      span.textContent = jobIcon(j.status) + " " + (j.task || "").slice(0, 70) + " — " + j.status + (j.lastEvent ? " · " + j.lastEvent.slice(0, 60) : "");
      span.title = j.task || "";
      const view = document.createElement("button");
      view.textContent = "Visa";
      view.addEventListener("click", async () => {
        const body = openModal("📋 Jobb " + j.id);
        body.textContent = "laddar…";
        try {
          const r = await fetch("/api/jobs/log?id=" + encodeURIComponent(j.id));
          const d = await r.json();
          body.innerHTML = "";
          const pre = document.createElement("pre");
          if (d.error) pre.textContent = "✗ " + d.error;
          else {
            const jb = d.job;
            pre.textContent = "Uppgift: " + jb.task + "\\nStatus: " + jb.status + (jb.summary ? "\\nResultat: " + jb.summary : "") + (jb.error ? "\\nFel: " + jb.error : "") + "\\n\\n" + (jb.events || []).map((e) => e.ts.slice(11, 19) + "  " + e.text).join("\\n");
          }
          body.appendChild(pre);
        } catch (e) { body.textContent = "✗ " + e.message; }
      });
      row.appendChild(span);
      row.appendChild(view);
      if (j.status === "queued" || j.status === "running") {
        const cancel = document.createElement("button");
        cancel.textContent = "Avbryt";
        cancel.addEventListener("click", async () => {
          await fetch("/api/jobs/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: j.id }) });
          loadJobs();
        });
        row.appendChild(cancel);
      }
      list.appendChild(row);
    });
    const schedules = sdata.schedules || [];
    const slist = el("schedules-list");
    slist.innerHTML = "";
    if (!schedules.length) {
      const sp = document.createElement("span");
      sp.className = "status";
      sp.textContent = "Inga scheman än.";
      slist.appendChild(sp);
    }
    schedules.forEach((s) => {
      const row = document.createElement("div");
      row.className = "modal-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = s.enabled !== false;
      cb.title = s.enabled === false ? "Avstängd" : "Aktiv";
      cb.addEventListener("change", async () => {
        try {
          const res = await fetch("/api/schedules/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id, enabled: cb.checked }) });
          const d = await res.json();
          if (d.error) { el("jobs-status").textContent = "✗ " + d.error; cb.checked = !cb.checked; return; }
          el("jobs-status").textContent = "⏰ Schema " + (cb.checked ? "på" : "av") + ": " + (s.task || "").slice(0, 40);
          loadJobs();
        } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
      });
      const span = document.createElement("span");
      span.textContent = "⏰ " + (s.task || "").slice(0, 60) + " — " + (s.every ? "var " + s.every : "dagligen " + s.daily) + (s.enabled === false ? " · AVSTÄNGT" : "") + (s.lastRun ? " · senast " + new Date(s.lastRun).toLocaleString("sv-SE", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : " · aldrig körd");
      const runNow = document.createElement("button");
      runNow.textContent = "▶ Kör nu";
      runNow.title = "Lägg schemats uppgift i kön direkt";
      runNow.addEventListener("click", async () => {
        try {
          const res = await fetch("/api/schedules/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id }) });
          const d = await res.json();
          if (d.error) { el("jobs-status").textContent = "✗ " + d.error; return; }
          el("jobs-status").textContent = "▶ " + (s.task || "").slice(0, 40) + " körs nu";
          loadJobs();
        } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
      });
      const rm = document.createElement("button");
      rm.textContent = "Ta bort";
      rm.addEventListener("click", async () => {
        await fetch("/api/schedules/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id }) });
        loadJobs();
      });
      row.appendChild(cb);
      row.appendChild(span);
      row.appendChild(runNow);
      row.appendChild(rm);
      slist.appendChild(row);
    });
  } catch (e) { el("jobs-status").textContent = "✗ " + e.message; }
}

// ---------- subagent-träd ----------
el("cmd-subagents").addEventListener("click", () => {
  const panel = el("subagent-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) renderSubagentTree();
});
function renderSubagentTree() {
  const box = el("subagent-tree");
  if (!box || el("subagent-panel").classList.contains("hidden")) return;
  box.innerHTML = "";
  if (!subagentRuns.size) {
    const s = document.createElement("span");
    s.className = "status";
    s.textContent = "Inga subagenter i den här körningen.";
    box.appendChild(s);
    return;
  }
  const root = document.createElement("div");
  root.className = "tree-root";
  root.textContent = "🌿 Huvudagent";
  box.appendChild(root);
  const children = document.createElement("div");
  children.className = "tree-children";
  subagentRuns.forEach((run) => {
    const row = document.createElement("div");
    row.className = "tree-row " + run.status;
    const icon = run.status === "ok" ? "✓" : run.status === "fail" ? "✗" : "⏳";
    const task = document.createElement("span");
    task.className = "tree-task";
    task.textContent = icon + " [" + run.index + "/" + run.total + "] " + run.task;
    const meta = document.createElement("span");
    meta.className = "tree-meta";
    meta.textContent = run.tools.length + " verktyg";
    row.appendChild(task);
    row.appendChild(meta);
    row.addEventListener("click", () => {
      const body = openModal("🌳 Subagent [" + run.index + "/" + run.total + "]");
      const pre = document.createElement("pre");
      pre.textContent = "Uppgift: " + run.task + "\\nStatus: " + run.status + (run.summary ? "\\nResultat: " + run.summary : "") + "\\n\\n" + (run.log.join("\\n") || "(inget loggat än)");
      body.appendChild(pre);
    });
    children.appendChild(row);
  });
  box.appendChild(children);
}

let lastCheckpointId = null;
el("cmd-undo").addEventListener("click", async () => {
  if (!confirm("Ångra senaste körningen och återställ filerna?")) return;
  try {
    const res = await fetch("/api/checkpoint/undo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: lastCheckpointId || "" }) });
    const d = await res.json();
    if (d.error) { addLine("✗ " + d.error, "fail"); return; }
    lastCheckpointId = null;
    addLine("↩ Ångrade " + d.id + (d.report && d.report.length ? " (" + d.report.join(", ") + ")" : ""), "ok");
    if (!el("checkpoints-panel").classList.contains("hidden")) loadCheckpoints();
  } catch (e) { addLine("✗ " + e.message, "fail"); }
});
el("cmd-checkpoints").addEventListener("click", () => {
  const panel = el("checkpoints-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadCheckpoints();
});
async function loadCheckpoints() {
  const list = el("checkpoints-list");
  if (!list) return;
  try {
    const res = await fetch("/api/checkpoints");
    const data = await res.json();
    list.innerHTML = "";
    const items = data.checkpoints || [];
    if (!items.length) {
      const s = document.createElement("span");
      s.className = "status";
      s.textContent = "Inga checkpoints sparade än. En skapas automatiskt före varje körning (hoppas över för enorma mappar utan git).";
      list.appendChild(s);
      return;
    }
    items.forEach((c) => {
      const row = document.createElement("div");
      row.className = "modal-row";
      const span = document.createElement("span");
      const when = new Date(c.ts).toLocaleString("sv-SE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
      const size = c.totalBytes ? " · " + Math.max(1, Math.round(c.totalBytes / 1024)) + " kB" : "";
      span.textContent = "↩ " + when + " · " + String(c.label || "(utan etikett)").slice(0, 60) + " · " + (c.mode === "git" ? "git (" + ((c.untracked || 0) + (c.dirtyTracked || 0)) + " filer)" : "kopia (" + (c.fileCount || 0) + " filer" + size + ")");
      span.title = c.cwd + " · " + c.id;
      const btn = document.createElement("button");
      btn.textContent = "↩ Ångra";
      btn.addEventListener("click", async () => {
        if (!confirm("Ångra checkpointen och återställ filerna i " + c.cwd + "?")) return;
        try {
          const r = await fetch("/api/checkpoint/undo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: c.id }) });
          const d = await r.json();
          if (d.error) { addLine("✗ " + d.error, "fail"); return; }
          if (lastCheckpointId === c.id) lastCheckpointId = null;
          addLine("↩ Ångrade " + d.id + (d.report && d.report.length ? " (" + d.report.join(", ") + ")" : ""), "ok");
          loadCheckpoints();
        } catch (e) { addLine("✗ " + e.message, "fail"); }
      });
      row.appendChild(span);
      row.appendChild(btn);
      list.appendChild(row);
    });
  } catch (e) { list.textContent = "✗ " + e.message; }
}

// ---------- skills & säkerhet ----------
el("cmd-skills").addEventListener("click", () => {
  const panel = el("skills-panel");
  panel.classList.toggle("hidden");
  if (!panel.classList.contains("hidden")) loadSkillsPanel();
});
async function loadSkillsPanel() {
  const list = el("skills-list");
  list.textContent = "laddar…";
  try {
    const res = await fetch("/api/skills");
    const data = await res.json();
    list.innerHTML = "";
    const skills = data.skills || [];
    if (!skills.length) {
      const s = document.createElement("span");
      s.className = "status";
      s.textContent = "Inga skills hittade – lägg .md-filer i ~/.chill/skills eller .chill/skills i projektet.";
      list.appendChild(s);
    }
    skills.forEach((s) => {
      const label = document.createElement("label");
      label.className = "set";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = s.enabled;
      cb.addEventListener("change", async () => {
        await fetch("/api/skills/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: s.name, enabled: cb.checked }) });
        addLine("Skill " + s.name + ": " + (cb.checked ? "på" : "av"), "dim");
      });
      label.appendChild(cb);
      label.appendChild(document.createTextNode(" " + s.name + " (" + s.source + ", " + s.chars + " tecken)"));
      list.appendChild(label);
    });
    if (data.plugins && data.plugins.length) {
      const s = document.createElement("span");
      s.className = "status";
      s.textContent = "🔌 Plugins: " + data.plugins.join(", ");
      list.appendChild(s);
    }
  } catch (e) { list.textContent = "✗ " + e.message; }
}
el("cmd-security").addEventListener("click", async () => {
  const body = openModal("🔒 Säkerhetsskanning (trivy)");
  body.textContent = "skannar… (kan ta en stund)";
  try {
    const res = await fetch("/api/security", { method: "POST" });
    const data = await res.json();
    body.innerHTML = "";
    const pre = document.createElement("pre");
    pre.textContent = data.error ? "✗ " + data.error : data.text;
    body.appendChild(pre);
  } catch (e) { body.textContent = "✗ " + e.message; }
});

// ---------- sessioner ----------
el("cmd-sessions").addEventListener("click", async () => {
  const body = openModal("🗂 Sessions");
  body.textContent = "laddar…";
  try {
    const res = await fetch("/api/sessions");
    const data = await res.json();
    const sessions = data.sessions || [];
    body.innerHTML = "";
    if (!sessions.length) { body.textContent = "Inga sparade sessioner."; return; }
    sessions.forEach((s) => {
      const row = document.createElement("div");
      row.className = "modal-row";
      const label = document.createElement("span");
      label.textContent = (s.id || "?") + "  " + String(s.task || "").split("\\n").join(" ").slice(0, 70);
      const view = document.createElement("button");
      view.textContent = "Visa";
      view.addEventListener("click", () => {
        body.innerHTML = "";
        const pre = document.createElement("pre");
        pre.textContent = "Uppgift: " + (s.task || "") + "\\n\\nPlan:\\n" + ((s.plan || []).join("\\n")) + "\\n\\nResultat: " + (s.summary || "") + ((s.subagents || []).length ? "\\n\\nSubagenter:\\n" + s.subagents.map((x) => (x.ok ? "✓ " : "✗ ") + x.task + " → " + x.summary).join("\\n") : "");
        body.appendChild(pre);
      });
      const resume = document.createElement("button");
      resume.textContent = "▶ Återuppta";
      resume.addEventListener("click", () => {
        pendingResume = s.id;
        el("modal").classList.add("hidden");
        addLine("Återupptar " + s.id + " – nästa uppgift bygger vidare på den.", "warn");
        input.focus();
      });
      row.appendChild(label); row.appendChild(view); row.appendChild(resume);
      body.appendChild(row);
    });
  } catch (e) { body.textContent = "✗ " + e.message; }
});

// ---------- lärdomar ----------
el("cmd-lessons").addEventListener("click", async () => {
  const body = openModal("📚 Lärdomar");
  body.textContent = "laddar…";
  try {
    const res = await fetch("/api/lessons");
    const data = await res.json();
    const lessons = data.lessons || [];
    body.innerHTML = "";
    if (!lessons.length) { body.textContent = "Inga lärdomar sparade."; return; }
    lessons.forEach((l) => {
      const row = document.createElement("div");
      row.className = "modal-row";
      const span = document.createElement("span");
      span.textContent = String(l).slice(0, 140);
      const del = document.createElement("button");
      del.textContent = "✕";
      del.title = "Ta bort";
      del.addEventListener("click", async () => {
        await fetch("/api/lessons/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: l }) });
        row.remove();
      });
      row.appendChild(span); row.appendChild(del);
      body.appendChild(row);
    });
    const clear = document.createElement("button");
    clear.textContent = "Rensa alla";
    clear.addEventListener("click", async () => {
      await fetch("/api/lessons/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
      body.innerHTML = "Alla lärdomar borttagna.";
    });
    body.appendChild(clear);
  } catch (e) { body.textContent = "✗ " + e.message; }
});

// ---------- auto / safe / check / exit ----------
el("cmd-auto").addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: true }) });
  el("cmd-auto").classList.add("active");
  el("cmd-safe").classList.remove("active");
  addLine("⚡ Autopilot på.", "ok");
});
el("cmd-safe").addEventListener("click", async () => {
  await fetch("/api/toggle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "autopilot", value: false }) });
  el("cmd-safe").classList.add("active");
  el("cmd-auto").classList.remove("active");
  addLine("🛡 Autopilot av – frågar före varje steg.", "warn");
});
el("cmd-check").addEventListener("click", async () => {
  try {
    const res = await fetch("/api/check");
    const data = await res.json();
    if (data.text) addLine(data.text, "dim");
  } catch (e) { addLine("? " + e.message, "fail"); }
});
el("cmd-exit").addEventListener("click", () => { window.close(); });
el("cmd-newchat").addEventListener("click", () => {
  if (busy && !confirm("En körning pågår – rensa chatten ändå?")) return;
  entries.length = 0;
  log.innerHTML = "";
  resetRoles();
  try { localStorage.removeItem("chill-log"); } catch (e) {}
  pendingResume = null;
  addLine("Ny chatt.", "dim");
});
el("new-tab").addEventListener("click", () => { window.open(location.href, "_blank"); });

// ---------- körning ----------
function setBusy(b) {
  busy = b;
  sendBtn.disabled = b;
  stopBtn.disabled = !b;
  sendBtn.textContent = b ? "Kör…" : "Kör";
}
function notify(msg) {
  try {
    if (document.hidden && "Notification" in window && Notification.permission === "granted") new Notification("Chill AI", { body: msg });
  } catch (e) {}
}
function trackFile(p) {
  if (!p) return;
  changedFiles.add(p);
  if (!el("files-panel").classList.contains("hidden")) renderFiles();
}
function render(e) {
  noteRole(e);
  switch (e.type) {
    case "plan":
      addLine("Plan:", "plan");
      (e.steps || []).forEach((s, i) => addLine("  " + (i + 1) + ". " + s, "plan"));
      if (mode === "plan" && lastPlanTask) {
        const row = document.createElement("div");
        row.className = "line plan";
        const runBtn = document.createElement("button");
        runBtn.textContent = "▶ Kör planen";
        runBtn.className = "mini-btn";
        runBtn.addEventListener("click", () => { setMode("build"); input.value = lastPlanTask; submit(); });
        const editBtn = document.createElement("button");
        editBtn.textContent = "✏️ Redigera";
        editBtn.className = "mini-btn";
        editBtn.addEventListener("click", () => { input.value = lastPlanTask + "\\n\\nPlan:\\n- " + (e.steps || []).join("\\n- "); input.focus(); });
        row.appendChild(runBtn); row.appendChild(editBtn);
        log.appendChild(row);
        scrollDown();
      }
      break;
    case "tool":
      addLine("⚙ " + e.tool + " " + JSON.stringify(e.args || {}), "tool");
      if (e.args && e.args.path) trackFile(String(e.args.path));
      break;
    case "tool_result":
      addLine((e.ok ? "✓ " : "✗ ") + String(e.result || "").split("\\n").slice(0, 3).join("\\n"), e.ok ? "ok" : "fail");
      break;
    case "ask":
      addLine("? frågar tänkaren: " + e.question, "ask");
      streamEntry = null; streamDiv = null;
      break;
    case "token":
      if (!streamEntry) {
        streamEntry = addLine("→ ", "answer");
        streamDiv = log.lastChild;
      }
      streamEntry.text += e.text;
      if (streamDiv) renderEntry(streamEntry, streamDiv);
      if (nearBottom()) scrollDown();
      saveLogSoon();
      break;
    case "ask_answer":
      if (streamEntry) { streamEntry = null; streamDiv = null; }
      else addLine("→ " + e.answer, "answer");
      break;
    case "subagent":
      addLine("↳ " + (e.tasks || []).length + " subagenter startas", "sub");
      (e.tasks || []).forEach((t, i) => addLine("  [" + (i + 1) + "] " + t, "sub"));
      break;
    case "sub_tool": {
      addLine("  [" + (e.subIndex || 1) + "] ⚙ " + e.tool, "sub");
      const run = subagentRuns.get(e.subId);
      if (run) {
        run.tools.push(e.tool);
        run.log.push("⚙ " + e.tool + " " + JSON.stringify(e.args || {}));
        renderSubagentTree();
      }
      break;
    }
    case "subagent_result":
      addLine("↳ " + e.summary, "sub");
      break;
    case "subagent_start": {
      subagentRuns.set(e.subId, { id: e.subId, index: e.index || 1, total: e.total || 1, task: e.task || "", status: "running", tools: [], log: [] });
      renderSubagentTree();
      break;
    }
    case "sub_tool_result": {
      const run = subagentRuns.get(e.subId);
      if (run) {
        run.log.push((e.ok ? "✓ " : "✗ ") + String(e.result || "").split("\\n").slice(0, 4).join("\\n"));
        renderSubagentTree();
      }
      break;
    }
    case "subagent_done": {
      const run = subagentRuns.get(e.subId);
      if (run) {
        run.status = e.ok ? "ok" : "fail";
        run.summary = e.summary || "";
        run.log.push((e.ok ? "✓ Klart: " : "✗ Fel: ") + (e.summary || ""));
        renderSubagentTree();
      }
      break;
    }
    case "image":
      addLine("🖼 bild: " + e.path, "tool");
      break;
    case "status":
      addLine("⏳ " + e.message, "dim");
      break;
    case "fallback":
      addLine("🔁 " + (e.message || "Byter modell") + " (" + (e.reason || "fel") + " → " + (e.to || "fallback") + ")", "warn");
      notify(e.message || "Byter modell");
      break;
    case "checkpoint":
      lastCheckpointId = e.id;
      addLine("↩ Checkpoint " + e.id + " skapad – ↩ Ångra återställer filerna.", "dim");
      if (!el("checkpoints-panel").classList.contains("hidden")) loadCheckpoints();
      break;
    case "thinking":
      addLine("💭 " + String(e.text || "").trim().slice(0, 400), "dim");
      break;
    case "warn":
      addLine("⚠ " + e.message, "warn");
      break;
    case "overseer":
      addLine("👁 Översittare: " + (e.notes || e.verdict) + (typeof e.score === "number" ? " (poäng " + e.score + ")" : ""), e.verdict === "changed" || e.verdict === "fix" ? "warn" : "ok");
      break;
    case "done":
      addLine("Klart: " + e.summary, "done");
      notify("Klart: " + (e.summary || "uppgiften är klar"));
      break;
    case "error":
      addLine("✗ " + e.message, "fail");
      notify("Fel: " + (e.message || ""));
      break;
    case "end":
      setBusy(false);
      input.placeholder = "Tråden är kvar – fortsätt skriva… (Enter = kör)";
      input.focus();
      break;
  }
}
async function submit() {
  const task = input.value.trim();
  if (!task || busy) return;
  if (!onlineSelection && modelSel.value.indexOf("online:") === 0) {
    const rest = modelSel.value.slice(7);
    const idx = rest.indexOf(":");
    onlineSelection = { provider: rest.slice(0, idx), model: rest.slice(idx + 1) };
  }
  if ("Notification" in window && Notification.permission === "default") { try { Notification.requestPermission(); } catch (e) {} }
  lastPlanTask = task;
  subagentRuns.clear();
  renderSubagentTree();
  resetRoles();
  setBusy(true);
  addLine("chill> " + task, "user");
  input.value = "";
  streamEntry = null; streamDiv = null;
  controller = new AbortController();
  const payload = {
    task: task,
    mode: mode,
    model: onlineSelection ? onlineSelection.model : modelSel.value,
    onlineProvider: onlineSelection ? onlineSelection.provider : "",
    resume: pendingResume || ""
  };
  pendingResume = null;
  try {
    const res = await fetch("/api/task", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: controller.signal });
    if (!res.ok) throw new Error("HTTP " + res.status + ": " + (await res.text()).slice(0, 300));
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
        const line = chunk.split("\\n").filter((l) => l.indexOf("data: ") === 0)[0];
        if (line) { try { render(JSON.parse(line.slice(6))); } catch (e) {} }
      }
    }
  } catch (e) {
    if (e.name === "AbortError") addLine("⛔ Avbruten – tråden är kvar.", "warn");
    else if (e instanceof TypeError || /network|fetch|load failed/i.test(e.message || "")) addLine("✗ Tappade kontakten med servern – kontrollera att Chill AI körs, ladda om sidan och försök igen.", "fail");
    else addLine("✗ " + e.message, "fail");
  }
  controller = null;
  setBusy(false);
  input.focus();
}
sendBtn.addEventListener("click", submit);
stopBtn.addEventListener("click", () => { if (controller) controller.abort(); });
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!palette.classList.contains("hidden")) { closePalette(); return; }
    if (!el("modal").classList.contains("hidden")) { el("modal").classList.add("hidden"); return; }
    if (busy && controller) controller.abort();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); submit(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
});
input.focus();

// ---------- kommandopalett ----------
action("⚡ Auto (autopilot på)", () => el("cmd-auto").click());
action("🛡 Safe (fråga före steg)", () => el("cmd-safe").click());
action("📋 Plan (plan-läge)", () => el("cmd-plan").click());
action("🗂 Sessions", () => el("cmd-sessions").click());
action("📚 Lärdomar", () => el("cmd-lessons").click());
action("✅ Check (modeller)", () => el("cmd-check").click());
action("🔑 Online-modeller", () => el("cmd-online").click());
action("⚙ Inställningar", () => el("cmd-settings").click());
action("🎓 Träning", () => el("cmd-training").click());
action("🖥 Scan (maskinkarta)", () => el("cmd-scan").click());
action("📝 Ändrade filer", () => el("cmd-files").click());
action("🧩 Skills och plugins", () => el("cmd-skills").click());
action("🔌 MCP-servrar", () => el("cmd-mcp").click());
action("🌳 Subagent-träd", () => el("cmd-subagents").click());
action("📋 Körningskö och scheman", () => el("cmd-jobs").click());
action("🔒 Säkerhetsskanning (trivy)", () => el("cmd-security").click());
action("↩ Ångra senaste körningen", () => el("cmd-undo").click());
action("🕰 Alla checkpoints", () => el("cmd-checkpoints").click());
action("🧹 Ny chatt", () => el("cmd-newchat").click());
action("🌿 Tema weed", () => applyTheme("weed"));
action("🕹 Tema retro", () => applyTheme("retro"));
action("☀ Tema ljust", () => applyTheme("light"));
action("🪟 Ny flik (parallell chatt)", () => el("new-tab").click());

// ---------- PWA ----------
if ("serviceWorker" in navigator) { navigator.serviceWorker.register("/sw.js").catch(() => {}); }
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
    try {
      const text = await fs.readFile(onlineKeysFile, "utf8");
      return JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      return {};
    }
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

  // Fjärrläge (valfritt): CHILL_WEB_HOST=0.0.0.0 och CHILL_WEB_TOKEN=hemlig sträng.
  const host = process.env.CHILL_WEB_HOST || "127.0.0.1";
  const webToken = process.env.CHILL_WEB_TOKEN || config.webToken || "";
  const configPath = process.env.CHILL_CONFIG || path.join(os.homedir(), ".chill", "config.json");
  const sessionContext = (s) =>
    `Tidigare arbete i session ${s.id} (${s.ts}), katalog ${s.cwd}:\nUppgift: ${s.task}\nPlan: ${(s.plan || []).join(" | ")}\nResultat: ${s.summary}\n\nFortsätt därifrån. Ny uppgift: `;
  const saveConfig = async () => {
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8");
  };

  // Bygger körkonfiguration utifrån modellval i UI:t (lokal modell, online-leverantör och rollval).
  const buildRunConfig = async ({ model = "", onlineProvider = "" } = {}) => {
    const parseOnline = (v) => {
      const s = String(v || "");
      if (!s.startsWith("online:")) return null;
      const rest = s.slice(7);
      const i = rest.indexOf(":");
      return i > 0 ? { provider: rest.slice(0, i), model: rest.slice(i + 1) } : null;
    };
    const roleOnline = {};
    for (const r of ["planner", "thinker", "coder", "overseer"]) {
      const p = parseOnline(config.models?.[r]);
      if (p) roleOnline[r] = p;
    }
    const mainOnline = onlineProvider && ONLINE_PROVIDERS[onlineProvider] && model ? { provider: onlineProvider, model } : null;
    let runConfig = withModel(config, model);
    if (mainOnline || Object.keys(roleOnline).length) {
      const first = Object.values(roleOnline)[0] || mainOnline;
      const providerId = first.provider;
      const preset = ONLINE_PROVIDERS[providerId] || ONLINE_PROVIDERS[mainOnline?.provider] || null;
      if (preset) {
        const keys = await readOnlineKeys();
        const key = await keyFor(providerId, keys);
        const pick = (role) => {
          const r = roleOnline[role];
          if (r && r.provider === providerId) return r.model;
          if (mainOnline && mainOnline.provider === providerId) return mainOnline.model;
          return first.model;
        };
        runConfig = {
          ...config,
          online: {
            ...(config.online || {}),
            enabled: true,
            provider: providerId,
            baseURL: preset.baseURL,
            apiKeyEnv: preset.apiKeyEnv,
            apiKey: key,
            model: pick("coder"),
            plannerModel: pick("planner"),
            coderModel: pick("coder"),
            thinkerModel: pick("thinker"),
            overseerModel: pick("overseer"),
          },
        };
      }
    }
    return runConfig;
  };

  // Körningskö: jobb körs i bakgrunden med samma agent som chatten.
  const queue = createJobQueue({
    concurrency: Math.max(1, Number(config.jobConcurrency) || 1),
    run: async (job, { signal, onEvent }) => {
      const jobCwd = job.cwd || cwd;
      const aborted = () => {
        if (!signal?.aborted) return;
        const e = new Error("Avbruten.");
        e.name = "AbortError";
        throw e;
      };
      aborted();
      try {
        const cp = await createCheckpoint({ cwd: jobCwd, label: job.task, exclude: config.checkpointExclude || [] });
        onEvent({ type: "checkpoint", id: cp.id, mode: cp.mode });
      } catch (cpErr) {
        if (cpErr?.name === "AbortError") throw cpErr;
        onEvent({ type: "warn", message: "Kunde inte skapa checkpoint: " + cpErr.message });
      }
      aborted();
      const runConfig = await buildRunConfig({ model: job.model || "", onlineProvider: job.onlineProvider || "" });
      const result = await runChunkedTask({ config: runConfig, task: job.task, cwd: jobCwd, onEvent, signal });
      try {
        await maybeAutoTrain(config);
      } catch {}
      return result;
    },
  });

  // Schemaläggning: var 15:e sekund kollas vilka scheman som är dags.
  let schedulerTimer = null;
  let schedulerKick = null;
  let schedulerBusy = false;
  const tickSchedules = async () => {
    if (schedulerBusy) return;
    const schedules = Array.isArray(config.schedules) ? config.schedules : [];
    if (!schedules.length) return;
    schedulerBusy = true;
    try {
      const state = await loadScheduleState();
      const due = dueSchedules(schedules, state, new Date());
      if (!due.length) return;
      const now = new Date().toISOString();
      for (const s of due) {
        state[s.id] = now;
        await queue.enqueue({ task: s.task, cwd: s.cwd || cwd, source: "schedule", scheduleId: s.id });
      }
      await saveScheduleState(state);
    } catch (err) {
      console.log(red("  Schemafel: " + err.message));
    } finally {
      schedulerBusy = false;
    }
  };
  const armScheduler = () => {
    schedulerKick = setTimeout(() => tickSchedules(), 1500);
    schedulerTimer = setInterval(() => tickSchedules(), 15000);
    if (schedulerTimer.unref) schedulerTimer.unref();
    if (schedulerKick.unref) schedulerKick.unref();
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

  const MANIFEST = JSON.stringify({
    name: "Chill AI",
    short_name: "Chill",
    start_url: "/",
    display: "standalone",
    background_color: "#06110a",
    theme_color: "#06110a",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  });
  const SERVICE_WORKER = `const CACHE = "chill-v1";
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.add("/")).catch(() => {}));
});
self.addEventListener("activate", (e) => self.clients.claim());
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});`;
  const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#06110a"/><path d="M32 10c-10 9-10 24 0 32 10-8 10-23 0-32z" fill="none" stroke="#7cf03d" stroke-width="3"/><path d="M32 14v26" stroke="#7cf03d" stroke-width="3"/><path d="M32 24l-7-6M32 30l8-7M32 36l-8-7" stroke="#7cf03d" stroke-width="2.5" fill="none"/></svg>`;

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, "http://127.0.0.1");
      if (webToken) {
        const given = reqUrl.searchParams.get("token") || String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        const cookieMatch = /(?:^|;\s*)chill_token=([^;]+)/.exec(req.headers.cookie || "");
        const cookieOk = cookieMatch && decodeURIComponent(cookieMatch[1]) === webToken;
        if (given !== webToken && !cookieOk) {
          res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
          res.end("401 - token krävs (?token=...)");
          return;
        }
        if (reqUrl.searchParams.get("token")) {
          res.setHeader("set-cookie", "chill_token=" + encodeURIComponent(webToken) + "; Path=/; HttpOnly; SameSite=Lax");
        }
      }
      if (req.method === "GET" && req.url === "/manifest.webmanifest") {
        res.writeHead(200, { "content-type": "application/manifest+json; charset=utf-8" });
        res.end(MANIFEST);
        return;
      }
      if (req.method === "GET" && req.url === "/sw.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        res.end(SERVICE_WORKER);
        return;
      }
      if (req.method === "GET" && req.url === "/icon.svg") {
        res.writeHead(200, { "content-type": "image/svg+xml" });
        res.end(ICON_SVG);
        return;
      }
      if (req.method === "GET" && (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html")) {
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
          quota: await quotaSummary(),
        }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/health") {
        const jobs = await queue.list();
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            ok: true,
            name: "Chill AI",
            uptimeSec: Math.round(process.uptime()),
            cwd,
            jobs: {
              total: jobs.length,
              queued: jobs.filter((j) => j.status === "queued").length,
              running: jobs.filter((j) => j.status === "running").length,
            },
          })
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/online/cooldown/clear") {
        await clearCooldown();
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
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
      if (req.method === "GET" && req.url === "/api/config") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({
          models: config.models || {},
          maxSteps: config.maxSteps,
          maxContinuations: config.maxContinuations,
          autopilot: Boolean(config.autopilot),
          autoTrain: config.autoTrain !== false,
          autoLearn: config.autoLearn !== false,
          saveSessions: config.saveSessions !== false,
          autoSubagents: config.autoSubagents !== false,
          onlineFallback: config.onlineFallback !== false,
          oversight: Boolean(config.oversight),
          webPort: config.webPort || port,
          online: { enabled: Boolean(config.online?.enabled), provider: config.online?.provider || "", model: config.online?.model || "" },
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/config") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const p = JSON.parse(body);
          if (p.models) {
            for (const role of ["planner", "thinker", "coder", "overseer"]) {
              if (typeof p.models[role] === "string") config.models = { ...(config.models || {}), [role]: p.models[role] };
            }
          }
          if (typeof p.oversight === "boolean") config.oversight = p.oversight;
          if (Number.isFinite(Number(p.maxSteps)) && Number(p.maxSteps) >= 0) config.maxSteps = Number(p.maxSteps);
          if (Number.isFinite(Number(p.maxContinuations))) config.maxContinuations = Number(p.maxContinuations);
          for (const k of ["autopilot", "autoTrain", "autoLearn", "saveSessions", "autoSubagents", "onlineFallback"]) {
            if (typeof p[k] === "boolean") config[k] = p[k];
          }
          await saveConfig();
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/session?")) {
        const id = reqUrl.searchParams.get("id") || "";
        const s = await findSession(id);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(s ? { ok: true, session: s, context: sessionContext(s) } : { ok: false, error: "hittade ingen session" }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/training") {
        let sessions = 0;
        try { sessions = (await fs.readdir(path.join(os.homedir(), ".chill", "sessions"))).filter((f) => f.endsWith(".json")).length; } catch {}
        let datasetSamples = 0;
        try { datasetSamples = (await fs.readFile(path.join(os.homedir(), ".chill", "training", "dataset.jsonl"), "utf8")).split("\n").filter(Boolean).length; } catch {}
        const st = await readTrainingStatus();
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ sessions, datasetSamples, minSamples: Number(config.trainingMinSamples) || 100, running: Boolean(st.running), stale: st.stale?.started || null }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/training/export") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const stats = await exportDataset({ minSamples: Number(config.trainingMinSamples) || 100 });
          res.end(JSON.stringify({ ok: true, samples: stats.samples, outFile: stats.outFile }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/training/start") {
        const r = await maybeAutoTrain(config);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(r));
        return;
      }
      if (req.method === "GET" && req.url === "/api/scan") {
        const { text } = await writeEnvMap(config);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ text }));
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/file?")) {
        const rel = reqUrl.searchParams.get("path") || "";
        const base = path.resolve(cwd);
        const full = path.resolve(base, rel);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        if (!full.toLowerCase().startsWith(base.toLowerCase())) {
          res.end(JSON.stringify({ error: "utanfor arbetskatalogen" }));
          return;
        }
        try {
          const stat = await fs.stat(full);
          if (!stat.isFile()) throw new Error("inte en fil");
          if (stat.size > 300000) throw new Error("filen ar for stor (max 300 kB)");
          const buf = await fs.readFile(full);
          if (buf.includes(0)) throw new Error("binar fil");
          res.end(JSON.stringify({ path: rel, content: buf.toString("utf8") }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/lessons/delete") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const p = JSON.parse(body);
          const file = lessonsFile();
          if (p.all) {
            await fs.writeFile(file, "", "utf8");
          } else {
            const target = String(p.text || "").trim();
            const text = await fs.readFile(file, "utf8");
            const kept = text.split(/\r?\n/).filter((l) => l.trim() !== target);
            await fs.writeFile(file, kept.join("\n"), "utf8");
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"ok":true}');
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/mcp")) {
        try {
          await loadMcpTools(config);
        } catch {}
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ servers: await mcpStatus(config) }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/mcp/toggle") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const p = JSON.parse(body);
          const name = String(p.name || "");
          const disabled = new Set(Array.isArray(config.disabledMcpServers) ? config.disabledMcpServers : []);
          if (p.enabled) {
            disabled.delete(name);
            stopMcpServer(name);
          } else {
            disabled.add(name);
            stopMcpServer(name);
          }
          config.disabledMcpServers = [...disabled];
          await saveConfig();
          resetMcp();
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, enabled: Boolean(p.enabled) }));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "GET" && req.url === "/api/jobs") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ jobs: await queue.list() }));
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/jobs/log")) {
        const id = reqUrl.searchParams.get("id") || "";
        const job = await queue.get(id, true);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(job ? { ok: true, job } : { error: "hittade inget jobb" }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/jobs/enqueue") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const task = String(p.task || "").trim();
          if (!task) throw new Error("Uppgift krävs.");
          const job = await queue.enqueue({
            task,
            cwd,
            model: String(p.model || ""),
            onlineProvider: String(p.onlineProvider || ""),
            source: "manual",
          });
          res.end(JSON.stringify({ ok: true, job }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/jobs/clear") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, removed: await queue.clearFinished() }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/jobs/cancel") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const job = await queue.cancel(String(p.id || ""));
          res.end(JSON.stringify({ ok: true, job }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "GET" && req.url === "/api/schedules") {
        const state = await loadScheduleState();
        const schedules = (Array.isArray(config.schedules) ? config.schedules : []).map((s) => ({
          ...s,
          lastRun: state[s.id] || null,
        }));
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ schedules }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/schedules") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const task = String(p.task || "").trim();
          if (!task) throw new Error("Uppgift krävs.");
          const when = parseScheduleWhen(p.when);
          if (!when) throw new Error("Tid saknas: ange t.ex. 30m, 2h eller 08:00.");
          const schedule = { id: newScheduleId(), task, ...when, enabled: true };
          if (p.cwd) schedule.cwd = String(p.cwd);
          config.schedules = [...(Array.isArray(config.schedules) ? config.schedules : []), schedule];
          await saveConfig();
          res.end(JSON.stringify({ ok: true, schedule }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/schedules/toggle") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const id = String(p.id || "");
          const list = Array.isArray(config.schedules) ? config.schedules : [];
          const s = list.find((x) => x.id === id);
          if (!s) throw new Error("Hittade inget schema.");
          s.enabled = Boolean(p.enabled);
          await saveConfig();
          res.end(JSON.stringify({ ok: true, enabled: s.enabled }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/schedules/run") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const id = String(p.id || "");
          const list = Array.isArray(config.schedules) ? config.schedules : [];
          const s = list.find((x) => x.id === id);
          if (!s) throw new Error("Hittade inget schema.");
          const job = await queue.enqueue({
            task: s.task,
            cwd: s.cwd || cwd,
            source: "schedule-manual",
            scheduleId: s.id,
            onlineProvider: s.onlineProvider || "",
            model: s.model || "",
          });
          const state = await loadScheduleState();
          state[s.id] = new Date().toISOString();
          await saveScheduleState(state);
          res.end(JSON.stringify({ ok: true, job }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/schedules/remove") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          const id = String(p.id || "");
          config.schedules = (Array.isArray(config.schedules) ? config.schedules : []).filter((s) => s.id !== id);
          await saveConfig();
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "GET" && req.url === "/api/checkpoints") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ checkpoints: await listCheckpoints() }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/checkpoint/undo") {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const p = body ? JSON.parse(body) : {};
          let id = String(p.id || "");
          if (!id) {
            const list = await listCheckpoints(1);
            id = list[0]?.id || "";
          }
          if (!id) {
            res.end(JSON.stringify({ error: "Inga checkpoints att ångra." }));
            return;
          }
          const result = await undoCheckpoint(id);
          res.end(JSON.stringify(result));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
      if (req.method === "GET" && req.url === "/api/skills") {        const skills = await listSkills({ cwd, disabled: Array.isArray(config.disabledSkills) ? config.disabledSkills : [] });
        const plugins = [...(await loadExternalTools(cwd)).keys()];
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ skills, plugins }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/skills/toggle") {
        let body = "";
        for await (const chunk of req) body += chunk;
        try {
          const p = JSON.parse(body);
          const name = String(p.name || "");
          const disabled = new Set(Array.isArray(config.disabledSkills) ? config.disabledSkills : []);
          if (p.enabled) disabled.delete(name);
          else disabled.add(name);
          config.disabledSkills = [...disabled];
          await saveConfig();
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, enabled: Boolean(p.enabled) }));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"bad json"}');
        }
        return;
      }
      if (req.method === "POST" && req.url === "/api/security") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        try {
          const text = await executeTool(cwd, "security_scan", {}, config);
          res.end(JSON.stringify({ text }));
        } catch (err) {
          res.end(JSON.stringify({ error: err.message }));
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
        let resumeId = "";
        try {
          const parsed = JSON.parse(body);
          task = String(parsed.task ?? "").trim();
          mode = parsed.mode === "plan" ? "plan" : "build";
          model = String(parsed.model ?? "").trim();
          onlineProvider = String(parsed.onlineProvider ?? "").trim();
          resumeId = String(parsed.resume ?? "").trim();
        } catch {}
        if (resumeId) {
          const s = await findSession(resumeId);
          if (s) task = sessionContext(s) + task;
        }
        if (!task) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end('{"error":"task krävs"}');
          return;
        }
        const runConfig = await buildRunConfig({ model, onlineProvider });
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
            llm.onFallback = (info) => send({ type: "fallback", ...info });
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
          // Återställningspunkt före körningen så allt kan ångras.
          let checkpoint = null;
          try {
            checkpoint = await createCheckpoint({ cwd, label: task, exclude: config.checkpointExclude || [] });
            send({ type: "checkpoint", id: checkpoint.id, mode: checkpoint.mode });
          } catch (cpErr) {
            send({ type: "warn", message: "Kunde inte skapa checkpoint: " + cpErr.message });
          }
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

  server.on("close", () => {
    if (schedulerTimer) clearInterval(schedulerTimer);
    if (schedulerKick) clearTimeout(schedulerKick);
    schedulerTimer = null;
    schedulerKick = null;
    queue.stop();
  });
  server.queue = queue;
  server.listen(port, host, () => {
    armScheduler();
    process.once("exit", () => stopAllMcp());
    console.log("");
    console.log(`  ${bold(green("Chill AI web"))} ${dim("kör på")} ${cyan(`http://127.0.0.1:${port}`)}`);
    console.log(dim(`  Arbetskatalog: ${cwd}`));
    console.log(dim("  Stoppa med Ctrl+C."));
    console.log("");
  });
  return server;
}
