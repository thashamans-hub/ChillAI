#!/usr/bin/env node
// Chill AI – din egen lokala kodagent. CLI-startpunkt.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { listModels, makeLLM, ollamaBase, ONLINE_PROVIDERS, AbortError, OllamaError } from "./lib/ollama.mjs";
import { makePlan, runChunkedTask } from "./lib/agent.mjs";
import { startWeb } from "./lib/web.mjs";
import { exportDataset } from "./lib/training.mjs";
import { maybeAutoTrain, readTrainingStatus } from "./lib/autotrain.mjs";
import { writeEnvMap } from "./lib/env-map.mjs";
import { lessonsFile, loadLessons } from "./lib/lessons.mjs";
import * as ui from "./lib/ui.mjs";
import { loadSessions, findSession } from "./lib/sessions.mjs";
import { TOOL_DEFS } from "./lib/tools.mjs";
import { loadExternalTools, bundledToolsDir, toolDirs } from "./lib/toolbox.mjs";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));

const HELP = `Chill AI – din egen kodagent på lokal Ollama

Användning:
  chill "uppgift"              kör en uppgift i full autopilot
  chill                        interaktivt läge (REPL)
  chill web                    chatta i webbläsaren (http://127.0.0.1:4646)
  chill sessions               lista sparade sessioner
  chill training               exportera träningsdata och visa status
  chill lessons                visa vad Chill AI lärt sig av misstag
  chill plugins                lista alla verktyg och plugins som agenten kan använda
  chill skills [install <url>] lista skills eller installera en SKILL.md från en URL
  chill memory                 visa persistent minne (globalt + projekt)
  chill gateway                starta plattforms-gatewayen (Telegram, Discord, Slack, WhatsApp, Signal)
  chill scan                   kartlägg maskinen (diskar, verktyg, modeller)
  chill --resume <id> "..."    fortsätt ett tidigare arbete
  chill --check                kontrollera Ollama och modeller
  chill --plan-only "uppgift"  visa bara planen
  chill --safe "uppgift"       fråga före varje verktygssteg
  chill --online "uppgift"     kör mot online-API i stället (gratisnivåer, se README)
  chill --provider <namn>      välj online-leverantör (openrouter, huggingface, gemini …)
  chill providers              lista alla inbyggda online-leverantörer
  chill keys                   visa dina online-nycklar (maskerade)
  chill --local "uppgift"      tvinga lokal Ollama
  chill --dir <mapp> "uppgift" arbeta i en annan mapp
  chill --max-steps 40 "..."   tillåt fler steg
`;

async function loadConfig() {
  // Ordning: CHILL_CONFIG → ~/.chill/config.json → appens standardconfig.
  const candidates = [
    process.env.CHILL_CONFIG,
    path.join(os.homedir(), ".chill", "config.json"),
    path.join(APP_DIR, "chill.config.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch {}
  }
  return {};
}

function parseArgs(argv) {
  const opts = { task: [], dir: null, planOnly: false, safe: false, check: false, maxSteps: null, planner: null, coder: null, resume: null, port: null, minSamples: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--check") opts.check = true;
    else if (a === "--plan-only" || a === "--plan") opts.planOnly = true;
    else if (a === "--safe") opts.safe = true;
    else if (a === "--dir" || a === "-d") opts.dir = argv[++i];
    else if (a === "--max-steps") opts.maxSteps = Number(argv[++i]);
    else if (a === "--planner") opts.planner = argv[++i];
    else if (a === "--coder" || a === "--model") opts.coder = argv[++i];
    else if (a === "--resume") opts.resume = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--min") opts.minSamples = Number(argv[++i]);
    else if (a === "--online") opts.online = true;
    else if (a === "--local") opts.local = true;
    else if (a === "--online-model") opts.onlineModel = argv[++i];
    else if (a === "--provider") opts.provider = argv[++i];
    else opts.task.push(a);
  }
  return opts;
}

function sessionContext(s) {
  return `Tidigare arbete i session ${s.id} (${s.ts}), katalog ${s.cwd}:\nUppgift: ${s.task}\nPlan: ${(s.plan || []).join(" | ")}\nResultat: ${s.summary}\n\nFortsätt därifrån. Ny uppgift: `;
}

async function printSessions() {
  const sessions = await loadSessions(15);
  if (!sessions.length) {
    console.log(ui.dim("  Inga sparade sessioner än."));
    return;
  }
  for (const s of sessions) {
    const when = (s.ts || "").replace("T", " ").slice(0, 16);
    const task = (s.task || "").replace(/\s+/g, " ").slice(0, 60);
    console.log(`  ${ui.bold(s.id)} ${ui.dim(when)} ${s.incomplete ? ui.yellow("[ofullständig]") : ui.green("✓")}`);
    console.log(ui.dim(`    ${task}${(s.task || "").length > 60 ? "…" : ""}`));
  }
}

async function checkOllama(config) {
  if (config.online?.enabled) {
    const llm = makeLLM(config);
    console.log(ui.dim(`  Online: ${llm.providerName ? llm.providerName + " – " : ""}${llm.baseURL || "(baseURL saknas)"}`));
    const hasKey = Boolean(llm.apiKey);
    console.log(`  ${hasKey ? ui.green("✓") : ui.red("✗")} API-nyckel (${llm.apiKeyEnv})${hasKey ? "" : " saknas"}`);
    const models = [...new Set([llm.models.planner, llm.models.coder].filter(Boolean))];
    if (!models.length) {
      console.log(ui.yellow("  Ingen modell vald – sätt online.model i ~/.chill/config.json"));
      return false;
    }
    console.log(ui.dim(`  Modeller: ${models.join(", ")}`));
    return hasKey;
  }
  const base = ollamaBase(config);
  console.log(ui.dim(`  Ollama: ${base}`));
  const models = await listModels(base);
  if (!models.length) {
    console.log(ui.yellow("  Inga modeller installerade. Kör t.ex.: ollama pull qwen2.5-coder:14b"));
    return false;
  }
  console.log(ui.bold("  Modeller:"));
  for (const m of models) console.log(`    ${m.name}`);
  let ok = true;
  for (const [role, name] of [
    ["planner", config.models?.planner],
    ["coder", config.models?.coder],
  ]) {
    if (!name) continue;
    const found = models.some((m) => m.name === name || m.name.split(":")[0] === name.split(":")[0]);
    console.log(`    ${found ? ui.green("✓") : ui.red("✗")} ${role}: ${name}${found ? "" : `  (saknas – kör: ollama pull ${name})`}`);
    if (!found) ok = false;
  }
  return ok;
}

function eventsHandler() {
  return (e) => {
    if (e.type === "status") ui.status(e.message);
    else if (e.type === "plan") ui.planBox(e.steps);
    else if (e.type === "tool") ui.toolCall(e.tool, e.args);
    else if (e.type === "ask") ui.ask(e.question);
    else if (e.type === "token") ui.token(e.text);
    else if (e.type === "ask_answer") ui.askAnswer(e.answer);
    else if (e.type === "subagent") ui.subagent(e.tasks, e.skipped);
    else if (e.type === "sub_tool") ui.subTool(e.tool, e.args, e.subIndex);
    else if (e.type === "sub_tool_result") ui.subToolResult(e.tool, e.ok, e.result, e.subIndex);
    else if (e.type === "subagent_result") ui.subagentResult(e.summary, e.ok);
    else if (e.type === "tool_result") ui.toolResult(e.tool, e.ok, e.result);
    else if (e.type === "warn") ui.warn(e.message);
    else if (e.type === "lesson") ui.lesson(e.text);
    else if (e.type === "skill") ui.lesson(`🧩 Ny skill sparad: ${e.name}`);
    else if (e.type === "image") ui.image(e.path);
    else if (e.type === "done") ui.done(e.summary);
  };
}

async function runTask(task, config, cwd, approve, signal = null) {
  if (!task.trim()) {
    ui.error("Ingen uppgift angiven.");
    return null;
  }
  const started = Date.now();
  let result;
  try {
    result = await runChunkedTask({ config, task, cwd, onEvent: eventsHandler(), approve, signal });
  } catch (err) {
    if (err instanceof AbortError) {
      ui.warn("Avbruten – tillbaka till prompten.");
      return null;
    }
    throw err;
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(ui.dim(`  ${result.steps} steg · ${secs}s · ${result.toolLog.length} verktygsanrop · session ${result.id}`));
  // Starta finjustering automatiskt om datasetet är stort nog (och inget redan körs).
  const auto = await maybeAutoTrain(config).catch(() => null);
  if (auto?.started) console.log(ui.dim(`  Auto-träning startad i bakgrunden (logg: ${auto.logFile})`));
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = await loadConfig();
  if (opts.maxSteps) config.maxSteps = opts.maxSteps;
  if (opts.minSamples) config.trainingMinSamples = opts.minSamples;
  if (opts.online || opts.onlineModel || opts.provider) {
    config.online = {
      ...(config.online || {}),
      enabled: true,
      ...(opts.onlineModel ? { model: opts.onlineModel } : {}),
      ...(opts.provider ? { provider: opts.provider } : {}),
    };
  }
  if (opts.local) config.online = { ...(config.online || {}), enabled: false };
  if (opts.planner) config.models = { ...config.models, planner: opts.planner };
  if (opts.coder) config.models = { ...config.models, coder: opts.coder };
  if (opts.safe) config.autopilot = false;

  if (opts.help) {
    console.log(HELP);
    return;
  }

  const cwd = opts.dir ? path.resolve(opts.dir) : process.cwd();
  try {
    await fs.access(cwd);
  } catch {
    ui.error(`Mappen finns inte: ${cwd}`);
    process.exitCode = 1;
    return;
  }

  if (opts.check) {
    await checkOllama(config);
    return;
  }

  let task = opts.task.join(" ").trim();

  if (opts.task[0] === "web") {
    startWeb({ config, cwd, port: opts.port || Number(config.webPort) || 4646 });
    return;
  }
  if (opts.task[0] === "scan" || opts.task[0] === "environment") {
    const { file, text } = await writeEnvMap(config);
    console.log(ui.bold("  Maskinkarta uppdaterad"));
    console.log(ui.dim(`  ${file}`));
    console.log(text.split("\n").map((l) => `  ${l}`).join("\n"));
    return;
  }
  if (opts.task[0] === "keys") {
    const llm = makeLLM({ online: { ...(config.online || {}), enabled: true } });
    const keys = llm.apiKeys || [];
    const mask = (k) => (k.length <= 8 ? "••••••" : `${k.slice(0, 4)}…${k.slice(-4)}`);
    console.log(ui.bold("  API-nycklar (online)"));
    if (!keys.length) {
      console.log(ui.yellow(`  Inga nycklar hittade – sätt online.apiKeys eller miljövariabeln ${llm.apiKeyEnv}.`));
    } else {
      keys.forEach((k, i) => console.log(`  ${i + 1}. ${mask(k)}`));
      console.log(ui.dim("  Nycklarna roteras automatiskt vid kvot (429), betalningskrav (402) eller ogiltig nyckel (401)."));
    }
    return;
  }
  if (opts.task[0] === "providers") {
    console.log(ui.bold("  Online-leverantörer (OpenAI-kompatibla)"));
    for (const [id, p] of Object.entries(ONLINE_PROVIDERS)) {
      console.log(`  ${ui.bold(id.padEnd(12))} ${ui.dim(p.baseURL)}`);
      console.log(ui.dim(`               nyckel: ${p.apiKeyEnv}`));
    }
    console.log(ui.dim('\n  Exempel: chill --provider huggingface --online-model "Qwen/Qwen2.5-Coder-32B-Instruct" "uppgift"'));
    return;
  }
  if (opts.task[0] === "sessions") {
    await printSessions();
    return;
  }
  if (opts.task[0] === "training") {
    const minSamples = Number(config.trainingMinSamples) || 100;
    const stats = await exportDataset({ minSamples });
    console.log(ui.bold("  Träningsdata"));
    console.log(ui.dim(`  Sessioner: ${stats.total} · användbara exempel: ${stats.samples} · överhoppade: ${stats.skipped}`));
    console.log(ui.dim(`  Dataset: ${stats.outFile}`));
    const st = await readTrainingStatus();
    if (st.running) console.log(ui.yellow(`  Träning körs just nu (pid ${st.pid}) – logg: ${st.logFile}`));
    else if (st.stale) console.log(ui.dim(`  Senaste träning: ${st.stale.started} (avslutad) – logg: ${st.stale.logFile}`));
    if (opts.task.includes("--auto")) {
      const auto = await maybeAutoTrain(config);
      console.log(
        auto.started
          ? ui.green(`  ✓ Auto-träning startad (pid ${auto.pid}) – logg: ${auto.logFile}`)
          : ui.yellow(`  Auto-träning startades inte: ${auto.reason}`)
      );
    } else {
      console.log(
        stats.ready
          ? ui.green("  ✓ Redo – träningen startar automatiskt efter nästa körning (autoTrain).")
          : ui.yellow(`  ⏳ Behöver minst ${minSamples} exempel (har ${stats.samples}).`)
      );
    }
    return;
  }

  if (opts.task[0] === "plugins" || opts.task[0] === "tools") {
    const ext = await loadExternalTools(cwd);
    const bundled = path.resolve(bundledToolsDir());
    console.log(ui.bold("  Inbyggda verktyg"));
    for (const [name, t] of Object.entries(TOOL_DEFS)) {
      const desc = t.help.includes("–") ? t.help.split("–").slice(1).join("–").trim() : t.help;
      console.log(`  ${ui.bold(name.padEnd(15))} ${ui.dim(desc.slice(0, 96))}`);
    }
    console.log(ui.bold("\n  Plugins"));
    if (!ext.size) console.log(ui.dim("  Inga plugins hittades."));
    for (const [name, t] of ext) {
      const file = t.file ? path.resolve(t.file) : "";
      const source = file.startsWith(bundled + path.sep) ? "inbyggd" : file.startsWith(path.resolve(cwd) + path.sep) ? "projekt" : "global";
      console.log(`  ${ui.bold(name.padEnd(15))} ${ui.dim("[" + source + "]")} ${(t.description || "eget verktyg").slice(0, 90)}`);
    }
    console.log(ui.dim("\n  Egna plugins: lägg .mjs-filer i ~/.chill/tools eller projektets .chill/tools (se README)."));
    console.log(ui.dim(`  Genomsökta kataloger: ${toolDirs(cwd).join(", ")}`));
    return;
  }

  if (opts.task[0] === "skills") {
    const { listSkills, installSkillFromUrl, skillDirs } = await import("./lib/skills.mjs");
    if (opts.task[1] === "install" && opts.task[2]) {
      try {
        const r = await installSkillFromUrl(opts.task[2], { cwd });
        console.log(ui.green(`  ✓ Installerad: ${r.name} → ${r.file}`));
      } catch (err) {
        ui.error("Kunde inte installera skillen: " + err.message);
        process.exitCode = 1;
      }
      return;
    }
    const list = await listSkills({ cwd });
    if (!list.length) {
      console.log(ui.dim(`  Inga skills än – lägg en SKILL.md i ${skillDirs(cwd)[0]} eller kör: chill skills install <url>`));
    }
    for (const s of list) {
      console.log(`  ${ui.bold(s.name.padEnd(26))} ${ui.dim("[" + s.source + "]")} ${(s.description || "").slice(0, 70)}`);
    }
    return;
  }

  if (opts.task[0] === "memory") {
    const { memoryStats, globalMemoryFile, projectMemoryFile } = await import("./lib/memory.mjs");
    const rows = await memoryStats(cwd);
    console.log(ui.bold("  Persistent minne"));
    for (const r of rows) {
      console.log(`  ${ui.bold(r.scope.padEnd(8))} ${String(r.lines).padStart(4)} rader  ${r.file}`);
    }
    console.log(ui.dim(`  Globalt: ${globalMemoryFile()} · Projekt: ${projectMemoryFile(cwd)} (CHILL.md)`));
    console.log(ui.dim("  Agenten fyller på via verktyget remember – scope 'global' eller 'project'."));
    return;
  }

  if (opts.task[0] === "gateway") {
    const { startGateway, configuredAdapters, gatewayConfig } = await import("./lib/gateway.mjs");
    const g = gatewayConfig(config);
    const adapters = configuredAdapters(g);
    if (adapters.length <= 1 && !g.telegram.token) {
      console.log(ui.yellow("  Inga plattformar konfigurerade än."));
      console.log(ui.dim("  Lägg in t.ex. gateway.telegram.token i ~/.chill/config.json – se README."));
      return;
    }
    const gw = await startGateway({ config, cwd, onLog: (l) => console.log(ui.dim("  " + l)) });
    console.log(ui.green(`  Gateway kör på ${gw.port ? "http://127.0.0.1:" + gw.port : "(bara telegram)"} – adaptrar: ${gw.adapters.join(", ")}`));
    console.log(ui.dim("  Ctrl+C avslutar."));
    await new Promise((resolve) => {
      const stop = async () => {
        await gw.stop();
        resolve();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return;
  }

  if (opts.task[0] === "lessons") {
    const all = await loadLessons(200);
    if (!all.length) {
      console.log(ui.dim("  Inga lärdomar sparade än – de skapas automatiskt när en körning misslyckas."));
    } else {
      console.log(ui.bold("  Lärdomar"));
      for (const l of all) console.log(`  ${l}`);
      console.log(ui.dim(`  Fil: ${lessonsFile()}`));
    }
    return;
  }

  // Återuppta tidigare arbete: kontexten läggs före nästa uppgift.
  let resumePrefix = "";
  if (opts.resume) {
    const s = await findSession(opts.resume);
    if (!s) {
      ui.error(`Hittade ingen session med id "${opts.resume}". Kör "chill sessions" för att se sparade.`);
      process.exitCode = 1;
      return;
    }
    resumePrefix = sessionContext(s);
    ui.status(`Återupptar ${s.id}: ${(s.task || "").slice(0, 70)}`);
  }

  if (opts.planOnly) {
    if (!task) {
      ui.error("Ange en uppgift, t.ex.: chill --plan-only \"bygg en todo-app\"");
      process.exitCode = 1;
      return;
    }
    const llm = makeLLM(config);
    const plannerModel = llm.models.planner || llm.models.coder || "qwen3.5:9b";
    ui.status(`Planerar med ${plannerModel}…`);
    const plan = await makePlan({
      llm,
      model: plannerModel,
      task: resumePrefix + task,
      cwd,
      timeoutMs: config.modelTimeoutMs,
    });
    ui.planBox(plan.steps);
    return;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

  // Stoppknapp: Ctrl+C avbryter pågående körning i stället för att stänga appen.
  let currentRun = null;
  const onInterrupt = () => {
    if (currentRun) {
      currentRun.abort();
      process.stdout.write("\n");
      ui.warn("Stoppar körningen…");
    } else {
      rl.close();
      process.exit(0);
    }
  };
  rl.on("SIGINT", onInterrupt);
  process.on("SIGINT", onInterrupt);
  const approve = config.autopilot === false
    ? async ({ tool, args }) => {
        const answer = await ask(`  Kör ${tool} ${JSON.stringify(args).slice(0, 120)}? [j/N] `);
        return /^(j|y)/i.test(answer.trim());
      }
    : null;

  ui.banner();

  let threadContext = "";
  const threadFrom = (taskText, result) => {
    const tools = (result.toolLog || []).map((t) => `${t.tool}${t.ok ? "" : " (misslyckades)"}`).join(", ");
    return `Tidigare arbete i denna tråd (session ${result.id}):\nUppgift: ${String(taskText).slice(0, 500)}\nResultat: ${result.summary}\nVerktyg: ${tools || "(inga)"}`;
  };

  const finalTask = resumePrefix ? resumePrefix + (task || "fortsätt") : task;
  if (finalTask) {
    currentRun = new AbortController();
    let result = null;
    try {
      result = await runTask(finalTask, config, cwd, approve, currentRun.signal);
    } finally {
      currentRun = null;
    }
    if (result) threadContext = threadFrom(finalTask, result);
    if (!process.stdin.isTTY) {
      rl.close();
      return;
    }
    // Behåll tråden öppen: fortsätt interaktivt i stället för att avsluta.
    console.log(ui.dim("\n  Tråden hålls öppen – /fortsätt <uppgift> bygger vidare, /exit avslutar."));
  }

  // Interaktivt läge
  console.log(ui.dim(`  Arbetskatalog: ${cwd}`));
  console.log(ui.dim(`  Autopilot: ${config.autopilot === false ? "av (frågar före varje steg)" : "på"} · /help för kommandon\n`));
  const llm = makeLLM(config);
  let nextPrefix = "";

  for (;;) {
    let line = (await ask(ui.bold(ui.green("chill> ")))).trim();
    if (!line) continue;
    if (line === "/exit" || line === "/quit" || line === "exit") break;
    if (line === "/help") {
      console.log(ui.dim("  /plan <uppgift>  ·  /fortsätt [uppgift]  ·  /sessions  ·  /resume <id>  ·  /lessons  ·  /auto  ·  /safe  ·  /check  ·  /exit"));
      console.log(ui.dim("  Ctrl+C avbryter en pågående körning (stoppknapp) – tråden är kvar efteråt."));
      continue;
    }
    const forts = line.match(/^\/forts(ä|a)tt\b\s*(.*)$/i);
    if (forts) {
      if (!threadContext) {
        ui.warn("Inget att fortsätta på än – kör en uppgift först.");
        continue;
      }
      nextPrefix = `${threadContext}\n\nNy uppgift: `;
      const rest = forts[2].trim();
      if (!rest) {
        ui.status("Tråden är laddad – skriv nästa uppgift.");
        continue;
      }
      line = rest;
    }
    if (line === "/sessions") {
      await printSessions();
      continue;
    }
    if (line === "/lessons") {
      const all = await loadLessons(200);
      if (!all.length) ui.status("Inga lärdomar sparade än.");
      else all.forEach((l) => console.log(`  ${l}`));
      continue;
    }
    if (line.startsWith("/resume")) {
      const id = line.slice(7).trim();
      const s = await findSession(id);
      if (!s) {
        ui.warn("Ingen sådan session – kör /sessions för att se id:n.");
        continue;
      }
      nextPrefix = sessionContext(s);
      console.log(ui.dim(`  Återupptar ${s.id}: ${(s.task || "").slice(0, 70)}`));
      continue;
    }
    if (line === "/check") {
      await checkOllama(config);
      continue;
    }
    if (line === "/auto") {
      config.autopilot = true;
      console.log(ui.dim("  Autopilot på."));
      continue;
    }
    if (line === "/safe") {
      config.autopilot = false;
      console.log(ui.dim("  Autopilot av – frågar före varje verktygssteg."));
      continue;
    }
    if (line.startsWith("/plan")) {
      const t = line.slice(5).trim();
      if (!t) continue;
      const plan = await makePlan({ llm, model: llm.models.planner || llm.models.coder || "qwen3.5:9b", task: nextPrefix + t, cwd, timeoutMs: config.modelTimeoutMs });
      ui.planBox(plan.steps);
      nextPrefix = "";
      continue;
    }
    try {
      const approveNow = config.autopilot === false ? approve : null;
      currentRun = new AbortController();
      const result = await runTask(nextPrefix + line, config, cwd, approveNow, currentRun.signal);
      nextPrefix = "";
      if (result) {
        threadContext = threadFrom(line, result);
        console.log(ui.dim("  Tråden är kvar – /fortsätt <uppgift> bygger vidare på resultatet."));
      }
    } catch (err) {
      ui.error(err.message);
    } finally {
      currentRun = null;
    }
  }
  rl.close();
}

main().catch((err) => {
  ui.error(err instanceof OllamaError ? err.message : err.stack || String(err));
  process.exitCode = 1;
});
