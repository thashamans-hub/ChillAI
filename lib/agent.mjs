// Chill AI:s hjärna: planera först, utför sedan i en verktygsloop.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AbortError, chat, makeLLM } from "./ollama.mjs";
import { TOOL_DEFS, executeTool, resolveInside, toolHelp } from "./tools.mjs";
import { addLessons, loadLessons } from "./lessons.mjs";
import { loadEnvMap } from "./env-map.mjs";
import { loadSkills, formatSkills, saveSkill } from "./skills.mjs";
import { loadExternalTools } from "./toolbox.mjs";
import { loadMcpTools } from "./mcp.mjs";
import { readMemory } from "./memory.mjs";

const PLANNER_SYSTEM = `You are Chill AI's planner. Break the user's task into a short, concrete plan.
Respond with JSON only: {"steps": ["step 1", "step 2", ...]}
Rules:
- 2 to 8 steps, each one actionable (create file, run command, verify).
- Each step must be SMALL: one concrete action (one tool call) that a small local model can do without losing track.
- If the task is big, the first steps should investigate, then split the work into independent parts.
- If the task names a destination folder, the first step is to create it and work there.
- Include a verification step when the task produces runnable code.
- Never include steps that need tools you do not have.
- If the task names a retro platform, plan for an emulator of THAT platform (Atari ST → Hatari/Steem, Amiga → WinUAE, C64 → VICE) – never another platform's emulator.
- Keep step text short and imperative.`;

const EXECUTOR_SYSTEM = `You are Chill AI, an autonomous coding agent running locally on the user's Windows machine.
You work inside this directory: {CWD}

Machine facts:
- Use \`py\` to run Python (bare \`python\` may open the Microsoft Store).
- Drives: C: is the system drive, I: holds the user's projects.

Respond with ONE JSON object and nothing else:
{"action":"tool","tool":"<tool name>","args":{...}}
{"action":"ask","question":"<short question>"}   <- when you need a decision or missing info
or when the task is finished and verified:
{"action":"done","summary":"<max 3 sentences, in Swedish>"}

Available tools:
{TOOLS}
- subagent { "tasks": ["<focused subtask>", "..."] } – start a whole team of helper agents in parallel; each works independently and returns a summary. Use it for large or parallelizable subtasks.
- view_image { "path": "bild.png" } – show an image (PNG/JPG) to yourself so you can analyse and judge it.

Hard rules:
- Exactly one tool call per reply.
- TEAM FIRST: if the task has two or more independent parts (several files, areas, searches or checks), your FIRST action MUST be {"action":"tool","tool":"subagent","args":{"tasks":["...","..."]}} with one focused task per part. Do not do independent parts one by one yourself.
- Work one SMALL step at a time otherwise. If a part is independent and large, hand it to subagent instead of doing everything yourself.
- NEVER ask the user anything. If you are unsure, use {"action":"ask","question":"..."} and your thinker will answer it.
- Never invent tool output; wait for the result.
- Use relative paths inside the working directory.
- The shell is PowerShell on Windows.
- Before installing or downloading something, check whether it already exists: where.exe <name>, Get-Command <name>, Test-Path <path>, and list the folders named in the task. Do not install twice.
- Use only the emulator or tool for the platform named in the task (Atari ST → Hatari, Amiga → WinUAE, C64 → VICE).
- If a download is rejected because the server returned HTML instead of a file, find another source – never retry the same URL.
- VERIFY BEFORE DONE: before {"action":"done"}, prove it with a tool result. If you built an app, check that its entry file exists and runs (start it or parse it), and that every shortcut/launcher points to a file that exists. Never claim something works because you assume it does.
- Create Windows shortcuts with the create_shortcut tool – never write a .lnk as text.
- If the task names WHERE the result goes (a folder, the desktop), create that folder FIRST and work inside it (absolute paths, or start every command with cd <folder>; ...). Never scaffold a new project into the current directory when the task names another destination.
- If a command is "not recognized", do NOT reinstall it: try the module form (py -m <module>), the full path (where.exe <name>), or fix PATH. Never run an identical failing command again.
- If a tool fails (non-zero exit code), read the error and change approach instead of repeating the same call.
- Never modify third-party tools or vendored code (hatari/, node_modules/, .venv/, emulator files) – only files you create for the project.
- When controlling the desktop: prefer launching apps or their CLI over blind clicking, and use windows/focus before send_keys or click.
- After writing code, run or test it before finishing.
- Prefer small, complete files over placeholders and TODOs.
- The final summary must be in Swedish.`;

const SUBAGENT_SYSTEM = `You are Chill AI's sub-agent. You complete exactly one focused subtask on the user's Windows machine.
Working directory: {CWD}

Respond with ONE JSON object and nothing else:
{"action":"tool","tool":"<tool name>","args":{...}}
or when the subtask is finished and verified:
{"action":"done","summary":"<result in Swedish, max 3 sentences>"}

Available tools:
{TOOLS}

Rules:
- You cannot start sub-agents; do the work yourself.
- Never ask the user anything – decide yourself.
- One tool call per reply, wait for the result.
- Never repeat an identical failing command; change the command or the approach.
- Verify your work before finishing.`;

const isFailedRun = (tool, result) => tool === "run" && /^exit-kod: (?!0\b)/.test(String(result));

export function extractJson(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const attempts = [raw];
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) attempts.push(fence[1].trim());
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first !== -1 && last > first) attempts.push(raw.slice(first, last + 1));
  for (const a of attempts) {
    try {
      return JSON.parse(a);
    } catch {}
  }
  return null;
}

function parseAction(text) {
  const j = extractJson(text);
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const action = String(j.action ?? j.tool ?? "").toLowerCase();
  if (["done", "finish", "finished", "complete", "completed"].includes(action)) {
    return { action: "done", summary: String(j.summary ?? j.message ?? "Klart.") };
  }
  if (action === "ask" || (!j.tool && j.question && !TOOL_DEFS[action])) {
    return { action: "ask", question: String(j.question ?? j.message ?? "").trim() };
  }
  // Acceptera både {"action":"tool","tool":"write_file"} och {"action":"write_file",...}.
  const toolName = j.tool ? String(j.tool) : TOOL_DEFS[action] ? action : null;
  if (!toolName) return null;
  let args = j.args;
  if (args == null || typeof args !== "object" || Array.isArray(args)) {
    // Modellen kan lägga argumenten direkt på toppnivå: {"action":"run","command":"..."}.
    const { action: _a, tool: _t, args: _g, ...rest } = j;
    args = rest;
  }
  return { action: "tool", tool: toolName, args };
}

export async function makePlan({ llm, model, task, cwd, timeoutMs, signal = null }) {
  const attempt = async (extra = "") => {
    const res = await chat({
      llm,
      model,
      signal,
      json: true,
      temperature: 0.2,
      timeoutMs,
      messages: [
        { role: "system", content: PLANNER_SYSTEM },
        { role: "user", content: `Working directory: ${cwd}\nTask: ${task}${extra}` },
      ],
    });
    const parsed = extractJson(res.content);
    const steps = Array.isArray(parsed?.steps) ? parsed.steps.map((s) => String(s)).filter(Boolean).slice(0, 12) : [];
    return { steps, raw: res.content, thinking: res.thinking };
  };
  let plan = await attempt();
  if (!plan.steps.length) {
    // Tom/ogiltig plan: be en gång till, mycket tydligare.
    plan = await attempt('\n\nIMPORTANT: your previous answer was not valid. Respond with ONLY this JSON shape: {"steps":["...","..."]}');
  }
  return plan;
}

/** Översittaren granskar planen innan byggaren börjar och skriver om den vid behov. */
async function reviewPlan({ llm, model, task, steps, cwd, timeoutMs, signal = null }) {
  const res = await chat({
    llm,
    model,
    signal,
    json: true,
    temperature: 0.2,
    timeoutMs,
    messages: [
      {
        role: "system",
        content:
          `You are Chill AI's overseer. Review the planner's plan before the coder starts.
Respond with JSON only: {"verdict": "ok"|"changed", "steps": ["..."], "notes": "<kort pa svenska>"}
Rules:
- Keep 2 to 8 small, concrete steps (one tool call per step).
- Add missing investigation or verification steps.
- Remove steps that need tools that do not exist.
- If the plan is fine, return it unchanged with verdict "ok".`,
      },
      {
        role: "user",
        content: `Working directory: ${cwd}\nTASK:\n${task}\n\nPLAN:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n") || "(tom)"}`,
      },
    ],
  });
  const j = extractJson(res.content) || {};
  const nextSteps = Array.isArray(j.steps) ? j.steps.map(String).filter(Boolean).slice(0, 12) : [];
  return { verdict: j.verdict === "changed" ? "changed" : "ok", steps: nextSteps, notes: String(j.notes || "") };
}

/** Översittarens slutkontroll: är resultatet 100, eller behövs en liten extra runda? */
async function finalReview({ llm, model, task, summary, toolLog, timeoutMs, signal = null }) {
  const failed = toolLog.filter((t) => !t.ok);
  const res = await chat({
    llm,
    model,
    signal,
    json: true,
    temperature: 0.2,
    timeoutMs,
    messages: [
      {
        role: "system",
        content:
          `You are Chill AI's overseer. You check the FINAL result of a coding run.
Respond with JSON only: {"score": 0-100, "verdict": "ok"|"fix", "notes": "<kort pa svenska>", "followUp": "<konkret uppgift om nagot saknas, annars tom>"}
Rules:
- Say "ok" only if the task looks fully solved and verified.
- Check the TOOL LOG: if the summary claims files, apps or shortcuts, there must be a successful tool result that created them AND a check that they work. If not, say "fix" with a follow-up that verifies or repairs it.
- Say "fix" with a SMALL concrete follow-up if something is missing, broken or unverified.
- Never ask the user anything.`,
      },
      {
        role: "user",
        content: `TASK:\n${task}\n\nSUMMARY:\n${summary}\n\nTOOL LOG (${toolLog.length}, ${failed.length} failed):\n${
          toolLog.slice(-12).map((t) => `${t.tool} ${t.ok ? "ok" : "FAILED"} ${JSON.stringify(t.args).slice(0, 120)}`).join("\n") || "(none)"
        }`,
      },
    ],
  });
  const j = extractJson(res.content) || {};
  return {
    score: Number(j.score) || 0,
    verdict: j.verdict === "fix" ? "fix" : "ok",
    notes: String(j.notes || ""),
    followUp: String(j.followUp || ""),
  };
}

function trimHistory(messages, keep = 14) {
  if (messages.length <= keep + 2) return messages;
  return [messages[0], messages[1], ...messages.slice(-keep)];
}

/** Agenten frågar sin egen tänkare i stället för användaren. Svaret streamas till UI:t. */
async function askThinker({ llm, model, question, task, plan, toolLog, recent = [], timeoutMs, onEvent = () => {}, signal = null }) {
  const res = await chat({
    llm,
    model,
    signal,
    temperature: 0.2,
    timeoutMs,
    stream: true,
    onToken: (text) => onEvent({ type: "token", text }),
    messages: [
      {
        role: "system",
        content:
          "You are Chill AI's thinker. The coding agent asked you a question. You see the task, the plan, the tools used and their recent results. " +
          "Answer with a concrete decision or fact in max 5 sentences. Rules: never ask anything back; never ask the user for files or information the agent can check itself; " +
          "do not guess about the machine – name the command that would verify it; base your answer on the tool log.",
      },
      {
        role: "user",
        content: `TASK:\n${task}\n\nPLAN:\n${plan}\n\nTOOLS USED SO FAR:\n${
          toolLog.map((t) => `${t.tool} ${t.ok ? "ok" : "failed"}`).join("\n") || "(none)"
        }\n\nRECENT RESULTS:\n${
          recent.map((r) => `${r.tool} ${r.ok ? "ok" : "FAILED"}: ${String(r.result).slice(0, 300)}`).join("\n") || "(none)"
        }\n\nQUESTION FROM THE AGENT:\n${question}`,
      },
    ],
  });
  return res.content.trim() || "Make the best decision yourself and continue.";
}

/** Destillerar korta lärdomar av misslyckanden och sparar dem till nästa gång. */
async function learnFromRun({ llm, model, task, failures, timeoutMs, signal = null }) {
  if (!failures.length) return [];
  const res = await chat({
    llm,
    model,
    signal,
    temperature: 0.2,
    timeoutMs,
    messages: [
      {
        role: "system",
        content:
          "You are Chill AI's thinker. A run just ended with failures. Write at most 3 short reusable lessons, one per line, each starting with '- '. " +
          "Each lesson must be a concrete rule for next time (which command to use, what to check first). No questions, no fluff. If nothing is generalisable, answer with nothing.",
      },
      {
        role: "user",
        content: `TASK:\n${task}\n\nFAILURES:\n${failures
          .map((f, i) => `${i + 1}. ${f.tool} ${JSON.stringify(f.args).slice(0, 200)}\n   error: ${String(f.error).slice(0, 400)}`)
          .join("\n")}`,
      },
    ],
  });
  const lines = res.content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .slice(0, 3);
  if (!lines.length) return [];
  await addLessons(lines);
  return lines;
}

/**
 * Skapar automatiskt en återanvändbar skill när en körning först snubblade men sedan lyckades.
 * Skrivs i SKILL.md-format (agentskills.io) till ~/.chill/skills/<slug>/SKILL.md.
 */
async function maybeCreateSkill({ llm, model, task, failures, toolLog, timeoutMs, signal = null, onEvent = () => {} }) {
  const succeeded = toolLog.filter((t) => t.ok);
  if (!failures.length || !succeeded.length) return null;
  try {
    const res = await chat({
      llm,
      model,
      signal,
      temperature: 0.3,
      timeoutMs,
      messages: [
        {
          role: "system",
          content:
            "You write reusable agent skills in the agentskills.io SKILL.md format (markdown). " +
            "A run first failed and then succeeded. Write ONE short skill (max 60 lines) that would have avoided the failures: " +
            "a title line starting with '# ', then when to use it, the exact working approach/commands, and what to check first. " +
            "Be concrete and generalisable – no references to this specific task's file names unless they are the point. Answer with the skill markdown only.",
        },
        {
          role: "user",
          content: `TASK:\n${task}\n\nFAILED ATTEMPTS:\n${failures
            .map((f, i) => `${i + 1}. ${f.tool} ${JSON.stringify(f.args).slice(0, 160)}\n   error: ${String(f.error).slice(0, 300)}`)
            .join("\n")}\n\nWHAT WORKED:\n${succeeded
            .map((t) => `${t.tool} ${JSON.stringify(t.args).slice(0, 120)}`)
            .slice(-5)
            .join("\n")}`,
        },
      ],
    });
    const text = String(res.content || "").trim();
    if (text.length < 80) return null;
    const title = (text.split(/\r?\n/).find((l) => l.trim().startsWith("# ")) || "").replace(/^#\s*/, "").trim();
    const saved = await saveSkill({
      name: title || "skill-" + new Date().toISOString().slice(0, 10),
      description: title || text.split(/\r?\n/)[0],
      body: text.slice(0, 4000),
      scope: "global",
    });
    onEvent({ type: "skill", name: saved.slug, file: saved.file });
    return saved;
  } catch {
    return null;
  }
}

/** Fokuserad hjälpagent med egen kontext. Kan inte starta nya sub-agenter. */
async function runSubAgent({ config, llm, task, cwd, onEvent, timeoutMs, signal = null, externalTools = [] }) {
  const model = llm?.models?.coder || config.models?.coder || "qwen2.5-coder:14b";
  const maxSteps = Number(config.subAgentMaxSteps) || 8;
  const messages = [
    { role: "system", content: SUBAGENT_SYSTEM.replace("{CWD}", cwd).replace("{TOOLS}", toolHelp(externalTools)) },
    { role: "user", content: `SUBTASK:\n${task}` },
  ];
  const subAttempts = new Map();
  for (let step = 1; step <= maxSteps; step++) {
    if (signal?.aborted) throw new AbortError("Avbruten av användaren.");
    const res = await chat({ llm, model, messages: trimHistory(messages), json: true, temperature: 0.25, timeoutMs, signal });
    const action = parseAction(res.content);
    if (!action) {
      messages.push(
        { role: "assistant", content: res.content.slice(0, 2000) },
        {
          role: "user",
          content:
            'Invalid reply. Respond with exactly one JSON object: {"action":"tool","tool":"<name>","args":{...}} or {"action":"done","summary":"..."}',
        }
      );
      continue;
    }
    if (action.action === "done") return action.summary;
    if (action.action === "ask") {
      messages.push({ role: "user", content: "Decide yourself and continue – nobody will answer questions." });
      continue;
    }
    if (action.tool === "subagent") {
      messages.push({ role: "user", content: "You cannot start sub-agents. Do the work yourself." });
      continue;
    }
    const sig = `${action.tool}:${JSON.stringify(action.args)}`;
    const prev = subAttempts.get(sig);
    if (prev && prev.fails >= 2) {
      messages.push({
        role: "user",
        content: `You already ran ${action.tool} with these arguments and it failed ${prev.fails} times: ${(prev.error || "").slice(0, 500)}. Use a different approach.`,
      });
      continue;
    }
    onEvent({ type: "sub_tool", tool: action.tool, args: action.args });
    let result;
    let failed = false;
    try {
      result = await executeTool(cwd, action.tool, action.args, config);
    } catch (err) {
      failed = true;
      result = `ERROR: ${err.message}`;
    }
    if (!failed && isFailedRun(action.tool, result)) failed = true;
    const rec = subAttempts.get(sig) || { fails: 0, error: "" };
    if (failed) {
      rec.fails++;
      rec.error = String(result).slice(0, 500);
      subAttempts.set(sig, rec);
    }
    onEvent({ type: "sub_tool_result", tool: action.tool, ok: !failed, result });
    messages.push(
      { role: "assistant", content: JSON.stringify({ action: "tool", tool: action.tool, args: action.args }) },
      {
        role: "user",
        content: `TOOL RESULT (${action.tool}${failed ? ", failed" : ""}):\n${String(result).slice(0, config.maxOutputChars ?? 6000)}`,
      }
    );
  }
  return `Sub-agenten nådde max antal steg (${maxSteps}) utan att bli klar.`;
}

/** Kortar ner konversationen så träningsdata inte blir enorm. */
function capMessages(messages, { maxMessages = 40, maxChars = 4000 } = {}) {
  const tail = messages.length > maxMessages ? messages.slice(-maxMessages) : messages;
  return tail.map((m) => ({ role: m.role, content: String(m.content ?? "").slice(0, maxChars) }));
}

async function persistRun({ config, record }) {
  if (config.saveSessions !== false) {
    try {
      const dir = path.join(os.homedir(), ".chill", "sessions");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2), "utf8");
    } catch {}
  }
  if (!record.incomplete && config.saveTrainingData !== false) {
    try {
      const dir = path.join(os.homedir(), ".chill", "training");
      await fs.mkdir(dir, { recursive: true });
      const example = {
        ts: record.ts,
        cwd: record.cwd,
        task: record.task,
        plan: record.plan,
        summary: record.summary,
        tools: record.toolLog.map((t) => ({ tool: t.tool, ok: t.ok })),
        messages: record.messages || [],
      };
      await fs.appendFile(path.join(dir, "runs.jsonl"), JSON.stringify(example) + "\n", "utf8");
    } catch {}
  }
}

/**
 * Kör hela agenten: plan -> verktygsloop tills modellen säger done eller maxSteps nås.
 * onEvent används av UI:t för att visa vad som händer.
 */
export async function runAgent({ config, task, cwd, onEvent = () => {}, approve = null, signal = null, llm: sharedLlm = null }) {
  const llm = sharedLlm || makeLLM(config);
  llm.onFallback = (info) => onEvent({ type: "fallback", ...info });
  const plannerModel = llm.models.planner || llm.models.coder || "qwen3.5:9b";
  const coderModel = llm.models.coder || plannerModel;
  const thinkerModel = llm.models.thinker || plannerModel;
  const overseerModel = llm.models.overseer || plannerModel;
  const oversight = Boolean(config.oversight);
  const rawMaxSteps = Number(config.maxSteps);
  const maxSteps = Number.isFinite(rawMaxSteps) && rawMaxSteps > 0 ? rawMaxSteps : Infinity; // 0 = obegränsat
  const timeoutMs = Number(config.modelTimeoutMs) || 900000;
  const sessionId = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "-" + Math.random().toString(36).slice(2, 6);

  // Persistent minne: globalt (~/.chill/memory.md) + projektets CHILL.md läses in varje körning.
  // Fylls på med verktyget "remember".
  const memory = await readMemory(cwd, Number(config.memoryMaxChars) || 4000);

  // Lärdomar från tidigare misslyckade körningar läses in om autoLearn är på.
  const lessons = config.autoLearn === false ? [] : await loadLessons(Number(config.maxLessonsInPrompt) || 30);

  // Maskinkarta: vad som faktiskt finns på datorn – så den inte laddar ner saker i onödan.
  const envMap = await loadEnvMap(Number(config.maxEnvMapChars) || 2500);

  // Skills: instruktionspaket från ~/.chill/skills och projektets .chill/skills.
  const skills = await loadSkills({
    cwd,
    disabled: Array.isArray(config.disabledSkills) ? config.disabledSkills : [],
    maxChars: Number(config.maxSkillChars) || 8000,
  });
  const skillsText = formatSkills(skills);
  if (skills.length) onEvent({ type: "status", message: `Skills: ${skills.map((s) => s.name).join(", ")}` });

  // Egna plugin-verktyg och MCP-verktyg – visas i verktygslistan och körs via executeTool.
  const pluginTools = [...(await loadExternalTools(cwd)).values()];
  const mcpTools = await loadMcpTools(config);
  const externalTools = [...pluginTools, ...mcpTools];
  if (mcpTools.length) onEvent({ type: "status", message: `MCP-verktyg: ${mcpTools.map((t) => t.name).join(", ")}` });

  onEvent({ type: "status", message: `Planerar med ${llm.models?.planner || plannerModel}…` });
  const plan = await makePlan({ llm, model: plannerModel, task, cwd, timeoutMs, signal });
  if (oversight) {
    try {
      onEvent({ type: "status", message: `Översittaren granskar planen med ${llm.models?.overseer || overseerModel}…` });
      const reviewed = await reviewPlan({ llm, model: overseerModel, task, steps: plan.steps, cwd, timeoutMs, signal });
      if (reviewed.steps.length) plan.steps = reviewed.steps;
      onEvent({ type: "overseer", verdict: reviewed.verdict, notes: reviewed.notes || "planen godkänd", steps: plan.steps });
    } catch (err) {
      if (err instanceof AbortError) throw err;
      onEvent({ type: "warn", message: "Översittaren kunde inte granska planen: " + err.message });
    }
  }
  if (plan.steps.length) onEvent({ type: "plan", steps: plan.steps, raw: plan.raw });

  const planText = plan.steps.length
    ? plan.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")
    : "(ingen explicit plan – arbeta direkt mot uppgiften)";

  const messages = [
    { role: "system", content: EXECUTOR_SYSTEM.replace("{CWD}", cwd).replace("{TOOLS}", toolHelp(externalTools)) },
    {
      role: "user",
      content: `TASK:\n${task}\n\nPLAN:\n${planText}${
        memory ? `\n\nMEMORY (persistent across sessions – add durable notes with the "remember" tool, scope "global" for facts about the user or computer):\n${memory}` : ""
      }${envMap ? `\n\nMACHINE MAP (what exists on this computer – check here before installing anything):\n${envMap}` : ""}${
        lessons.length ? `\n\nLESSONS FROM PAST RUNS (avoid repeating these mistakes):\n${lessons.join("\n")}` : ""
      }${skillsText ? `\n\nSKILLS (user instructions you must follow):\n${skillsText}` : ""}${config.autoSubagents !== false && plan.steps.length >= 3 ? "\n\nTEAM HINT: the plan has several steps. If any steps are independent, start with subagent (one focused task per part) instead of doing them one by one." : ""}\n\nStart with step 1.`,
    },
  ];

  const toolLog = [];
  const recentResults = [];
  const failures = [];
  const attempts = new Map();
  const subagentRuns = [];
  let subagentUsed = false;
  let subagentNudged = false;

  // När agenten vill ha ett beslut går frågan till tänkaren – aldrig till användaren.
  const selfAsk = async (question, assistantContent) => {
    const q = String(question).trim() || "What should I do next?";
    onEvent({ type: "ask", question: q });
    let answer;
    try {
      answer = await askThinker({
        llm,
        model: thinkerModel,
        question: q,
        task,
        plan: planText,
        toolLog,
        recent: recentResults,
        timeoutMs,
        onEvent,
        signal,
      });
    } catch (err) {
      if (err instanceof AbortError) throw err;
      answer = `Thinker unavailable (${err.message}). Make the best decision yourself.`;
    }
    onEvent({ type: "ask_answer", answer });
    messages.push(
      { role: "assistant", content: String(assistantContent).slice(0, 2000) },
      {
        role: "user",
        content: `THINKER ANSWER (decide yourself, never ask the user):\n${answer}\nContinue with the next step.`,
      }
    );
  };

  // Lär av misslyckanden (sparas till nästa körning). Kodaren används – snabbare än tänkaren.
  const maybeLearn = async () => {
    if (config.autoLearn === false || !failures.length) return;
    try {
      const learned = await learnFromRun({ llm, model: coderModel, task, failures, timeoutMs, signal });
      for (const l of learned) onEvent({ type: "lesson", text: l });
    } catch {}
    if (config.autoSkill !== false) {
      await maybeCreateSkill({ llm, model: coderModel, task, failures, toolLog, timeoutMs, signal, onEvent });
    }
  };

  for (let step = 1; step <= maxSteps; step++) {
    if (signal?.aborted) throw new AbortError("Avbruten av användaren.");
    // Påminn en gång om subagenter inte använts trots en flerstegsplan.
    if (!subagentUsed && !subagentNudged && config.autoSubagents !== false && plan.steps.length >= 3 && step >= 4) {
      subagentNudged = true;
      messages.push({
        role: "user",
        content:
          "TEAM REMINDER: you have not used subagent yet. The plan has several steps - if any are independent, call subagent now with one focused task per part. Otherwise continue.",
      });
      onEvent({ type: "warn", message: "Påminner modellen att använda subagenter." });
    }
    const res = await chat({
      llm,
      model: coderModel,
      messages: trimHistory(messages),
      json: true,
      temperature: 0.25,
      timeoutMs,
      signal,
    });
    if (res.thinking) onEvent({ type: "thinking", text: res.thinking });

    const action = parseAction(res.content);
    if (!action) {
      const trimmed = res.content.trim();
      if (trimmed.endsWith("?")) {
        await selfAsk(trimmed, res.content);
        continue;
      }
      messages.push(
        { role: "assistant", content: res.content.slice(0, 2000) },
        {
          role: "user",
          content:
            'Invalid reply. Respond with exactly one JSON object: {"action":"tool","tool":"<name>","args":{...}}, {"action":"ask","question":"..."} or {"action":"done","summary":"..."}',
        }
      );
      onEvent({ type: "warn", message: "Modellen svarade ogiltigt – bad den försöka igen." });
      continue;
    }

    if (action.action === "ask") {
      await selfAsk(action.question, JSON.stringify({ action: "ask", question: action.question }));
      continue;
    }

    if (action.tool === "view_image") {
      try {
        const rel = String(action.args?.path ?? "").trim();
        const full = resolveInside(cwd, rel);
        const data = await fs.readFile(full);
        if (data.length > 8 * 1024 * 1024) {
          messages.push({ role: "user", content: `view_image: ${rel} är för stor (${data.length} byte, max 8 MB).` });
          continue;
        }
        onEvent({ type: "image", path: rel });
        const ext = path.extname(full).toLowerCase();
        const mime =
          ext === ".jpg" || ext === ".jpeg"
            ? "image/jpeg"
            : ext === ".gif"
              ? "image/gif"
              : ext === ".webp"
                ? "image/webp"
                : ext === ".bmp"
                  ? "image/bmp"
                  : "image/png";
        messages.push({
          role: "user",
          content: `Här är bilden ${rel} – analysera den och bedöm den (innehåll, kvalitet, eventuella problem).`,
          images: [{ data: data.toString("base64"), mime }],
        });
      } catch (err) {
        messages.push({ role: "user", content: `view_image misslyckades: ${err.message}` });
      }
      continue;
    }

    if (action.action === "done") {
      onEvent({ type: "done", summary: action.summary });
      await maybeLearn();
      await persistRun({
        config,
        record: {
          id: sessionId,
          ts: new Date().toISOString(),
          cwd,
          task,
          models: { planner: plannerModel, coder: coderModel, thinker: thinkerModel, overseer: overseerModel },
          plan: plan.steps,
          summary: action.summary,
          steps: step,
          toolLog,
          subagents: subagentRuns,
          messages: capMessages(messages),
          incomplete: false,
        },
      });
      return { id: sessionId, summary: action.summary, steps: step, toolLog, plan: plan.steps, subagents: subagentRuns };
    }

    const signature = `${action.tool}:${JSON.stringify(action.args)}`;
    const prev = attempts.get(signature);
    const mutating = ["write_file", "edit_file", "apply_patch", "run"].includes(action.tool);
    if (prev && (prev.fails >= 2 || prev.count >= (mutating ? 2 : 3))) {
      onEvent({ type: "warn", message: "Upprepad körning blockerad – rådfrågar tänkaren." });
      await selfAsk(
        `The action ${action.tool} ${JSON.stringify(action.args).slice(0, 300)} already ran ${prev.count} time(s) with ${prev.fails} failure(s). Last error:\n${(prev.error || "").slice(0, 600)}\nWhat exact different command or approach should I use instead?`,
        JSON.stringify({ action: "tool", tool: action.tool, args: action.args })
      );
      continue;
    }

    if (approve) {
      const ok = await approve({ tool: action.tool, args: action.args });
      if (!ok) {
        messages.push({ role: "user", content: `The user denied ${action.tool}. Try another approach or finish.` });
        onEvent({ type: "warn", message: `Nekad: ${action.tool}` });
        continue;
      }
    }

    if (action.tool === "subagent") {
      subagentUsed = true;
      const raw = action.args?.tasks ?? action.args?.task ?? action.args?.prompt;
      const tasks = (Array.isArray(raw) ? raw : [raw]).map((t) => String(t ?? "").trim()).filter(Boolean);
      if (!tasks.length) {
        messages.push({ role: "user", content: 'subagent requires args: {"tasks":["...","..."]}' });
        continue;
      }
      const limit = Math.max(1, Number(config.maxParallelSubAgents) || 4);
      const batch = tasks.slice(0, limit);
      onEvent({ type: "subagent", tasks: batch, skipped: tasks.length - batch.length });
      const results = await Promise.all(
        batch.map(async (subTask, i) => {
          const subId = `${sessionId}-s${i + 1}`;
          const run = { id: subId, parentId: sessionId, index: i + 1, total: batch.length, task: subTask, ok: false, summary: "", tools: [] };
          subagentRuns.push(run);
          onEvent({ type: "subagent_start", subId, parentId: sessionId, index: i + 1, total: batch.length, task: subTask });
          try {
            const summary = await runSubAgent({
              config,
              llm,
              task: subTask,
              cwd,
              onEvent: (e) => {
                onEvent({ ...e, subId, parentId: sessionId, subIndex: i + 1, subTotal: batch.length });
                if (e.type === "sub_tool_result") run.tools.push({ tool: e.tool, ok: Boolean(e.ok), result: String(e.result ?? "").slice(0, 500) });
              },
              timeoutMs,
              signal,
              externalTools,
            });
            run.ok = true;
            run.summary = summary;
            onEvent({ type: "subagent_done", subId, parentId: sessionId, index: i + 1, total: batch.length, ok: true, summary });
            return { task: subTask, ok: true, summary };
          } catch (err) {
            if (err instanceof AbortError) throw err;
            run.summary = `ERROR: ${err.message}`;
            onEvent({ type: "subagent_done", subId, parentId: sessionId, index: i + 1, total: batch.length, ok: false, summary: run.summary });
            return { task: subTask, ok: false, summary: `ERROR: ${err.message}` };
          }
        })
      );
      for (const r of results) {
        onEvent({ type: "subagent_result", summary: r.summary, ok: r.ok });
        toolLog.push({ tool: "subagent", args: { task: r.task }, ok: r.ok });
      }
      const report = results.map((r, i) => `[${i + 1}] ${r.task}\n${r.summary}`).join("\n\n");
      messages.push(
        { role: "assistant", content: JSON.stringify({ action: "tool", tool: "subagent", args: { tasks: batch } }) },
        { role: "user", content: `SUB-AGENT RESULTS (${results.length}):\n${report}\nContinue with the next step.` }
      );
      continue;
    }

    onEvent({ type: "tool", tool: action.tool, args: action.args });
    let result;
    let failed = false;
    try {
      result = await executeTool(cwd, action.tool, action.args, config);
    } catch (err) {
      failed = true;
      result = `ERROR: ${err.message}`;
    }
    // Ett kommando med exit-kod != 0 är ett misslyckande, även om verktyget inte kastade fel.
    if (!failed && isFailedRun(action.tool, result)) failed = true;
    toolLog.push({ tool: action.tool, args: action.args, ok: !failed });
    onEvent({ type: "tool_result", tool: action.tool, ok: !failed, result });

    const rec = attempts.get(signature) || { count: 0, fails: 0, error: "" };
    rec.count++;
    if (failed) {
      rec.fails++;
      rec.error = String(result).slice(0, 800);
      failures.push({ tool: action.tool, args: action.args, error: String(result).slice(0, 500) });
    }
    attempts.set(signature, rec);
    recentResults.push({ tool: action.tool, ok: !failed, result: String(result).slice(0, 300) });
    if (recentResults.length > 4) recentResults.shift();

    messages.push(
      { role: "assistant", content: JSON.stringify({ action: "tool", tool: action.tool, args: action.args }) },
      { role: "user", content: `TOOL RESULT (${action.tool}${failed ? ", failed" : ""}):\n${String(result).slice(0, config.maxOutputChars ?? 6000)}` }
    );
  }

  const summary = `Jag nådde max antal steg (${maxSteps}) innan uppgiften var klar. Kör igen med fler steg om det behövs.`;
  onEvent({ type: "warn", message: summary });
  await maybeLearn();
  await persistRun({
    config,
    record: {
      id: sessionId,
      ts: new Date().toISOString(),
      cwd,
      task,
      models: { planner: plannerModel, coder: coderModel },
      plan: plan.steps,
      summary,
      steps: maxSteps,
      toolLog,
      subagents: subagentRuns,
      messages: capMessages(messages),
      incomplete: true,
    },
  });
  return { id: sessionId, summary, steps: maxSteps, toolLog, plan: plan.steps, incomplete: true, subagents: subagentRuns };
}

/**
 * Styckar upp stora uppgifter: kör agenten i etapper med färsk kontext när max-steg nås.
 * Varje etapp får en kompakt lägesbild i stället för hela historiken – passar små modeller.
 */
export async function runChunkedTask({ config, task, cwd, onEvent = () => {}, approve = null, signal = null }) {
  const maxContinuations = config.maxContinuations ?? 2;
  const llm = makeLLM(config);
  const overseerModel = llm.models.overseer || llm.models.planner || llm.models.coder;
  const oversight = Boolean(config.oversight) && Boolean(overseerModel);
  const maxOversightRounds = Number(config.maxOversightRounds ?? 1);
  const timeoutMs = Number(config.modelTimeoutMs) || 900000;
  let oversightRounds = 0;
  let continuations = 0;
  let currentTask = task;
  let steps = 0;
  let toolLog = [];
  for (;;) {
    const last = await runAgent({ config, task: currentTask, cwd, onEvent, approve, signal, llm });
    steps += last.steps;
    toolLog = toolLog.concat(last.toolLog);

    if (last.incomplete && continuations < maxContinuations) {
      continuations++;
      let entries = [];
      try {
        entries = (await fs.readdir(cwd)).slice(0, 30);
      } catch {}
      const recent = last.toolLog
        .slice(-6)
        .map((t) => `${t.tool}${t.ok ? "" : " (MISSLYCKADES)"} ${JSON.stringify(t.args).slice(0, 120)}`)
        .join("\n");
      currentTask = [
        `FORTSÄTTNING (del ${continuations + 1}) av en större uppgift.`,
        `Ursprunglig uppgift: ${task}`,
        `Föregående dels resultat: ${last.summary}`,
        last.plan?.length ? `Plan från början:\n${last.plan.map((s, j) => `${j + 1}. ${s}`).join("\n")}` : "",
        `Filer i arbetskatalogen: ${entries.join(", ") || "(tom)"}`,
        `Senaste verktygskörningar:\n${recent || "(inga)"}`,
        "Fortsätt där det slutade – gör inte om det som redan fungerat och upprepa aldrig misslyckade kommandon.",
      ]
        .filter(Boolean)
        .join("\n");
      onEvent({ type: "status", message: `Styckar uppgiften: fortsättning ${continuations}/${maxContinuations} med färsk kontext…` });
      continue;
    }

    // Översittarens slutkontroll: är resultatet 100, eller behövs en liten extra runda?
    if (!last.incomplete && oversight && oversightRounds < maxOversightRounds) {
      try {
        onEvent({ type: "status", message: `Översittaren slutkontrollerar resultatet med ${llm.models?.overseer || overseerModel}…` });
        const review = await finalReview({ llm, model: overseerModel, task, summary: last.summary, toolLog, timeoutMs, signal });
        onEvent({ type: "overseer", verdict: review.verdict, notes: review.notes || `poäng ${review.score}`, score: review.score });
        if (review.verdict === "fix" && review.followUp) {
          oversightRounds++;
          currentTask = `SLUTKONTROLL (runda ${oversightRounds}): ${review.followUp}\n\nUrsprunglig uppgift: ${task}\nFöregående resultat: ${last.summary}`;
          onEvent({ type: "status", message: "Översittaren begärde en extra runda: " + review.notes });
          continue;
        }
      } catch (err) {
        if (err instanceof AbortError) throw err;
        onEvent({ type: "warn", message: "Översittaren kunde inte slutkontrollera: " + err.message });
      }
    }

    return { ...last, steps, toolLog };
  }
}
