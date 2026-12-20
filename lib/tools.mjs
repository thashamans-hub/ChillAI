// Verktyg som Chill AI får använda i sin arbetskatalog.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getExternalTool } from "./toolbox.mjs";
import { getMcpTool } from "./mcp.mjs";
import { appendMemory } from "./memory.mjs";
import {
  navigate,
  pageText,
  clickElement,
  typeInto,
  screenshot,
  evaluateScript,
  goBack,
  closeBrowser,
  htmlToText,
} from "./browser.mjs";

const isWin = process.platform === "win32";

export class ToolError extends Error {}

/** Löser en sökväg och vägrar lämna arbetskatalogen. */
export function resolveInside(root, p) {
  const target = path.resolve(root, p && String(p).trim() ? String(p) : ".");
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new ToolError(`Sökvägen "${p}" ligger utanför arbetskatalogen (${root}).`);
  }
  return target;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", ".next", "__pycache__", ".cache"]);

/** Säker citering för PowerShell-strängar. */
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function fmtSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} kB`;
  return `${bytes} B`;
}

/** Kör ett program utan skal (säkert för argument med mellanslag) och samlar utdata. */
export function spawnCollect(exe, args, { cwd, timeoutMs = 60000, maxOutputChars = 6000 }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { cwd, windowsHide: true });
    } catch (err) {
      resolve({ code: null, out: "", err: String(err), timedOut: false });
      return;
    }
    let out = "";
    let err = "";
    let done = false;
    const finish = (code, timedOut = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({
        code,
        out: out.slice(0, maxOutputChars),
        err: err.slice(0, maxOutputChars),
        timedOut,
        truncated: out.length > maxOutputChars || err.length > maxOutputChars,
      });
    };
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      err += String(e);
      finish(null);
    });
    child.on("close", (code) => finish(code));
    const timer = setTimeout(() => {
      try {
        child.kill();
        if (isWin && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } catch {}
      finish(null, true);
    }, timeoutMs);
  });
}

export function runCommand(command, { cwd, timeoutMs = 120000, maxOutputChars = 6000 }) {
  const shell = isWin ? "powershell.exe" : "/bin/sh";
  // Stop = även "mjuka" PowerShell-fel blir misslyckanden (exit-kod != 0).
  // UTF-8 så att svenska tecken (å ä ö) inte blir mojibake.
  const wrapped = isWin
    ? `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${command}`
    : command;
  const args = isWin ? ["-NoProfile", "-NonInteractive", "-Command", wrapped] : ["-c", wrapped];
  return spawnCollect(shell, args, { cwd, timeoutMs, maxOutputChars });
}

// Säkerhetsspärr: mönster som aldrig ska köras i autopilot.
const DANGEROUS_RULES = [
  [/\bformat\s+[a-z]:/i, "formaterar en disk"],
  [/\b(diskpart|clear-disk|initialize-disk|mkfs(\.\w+)?)\b/i, "ändrar diskar eller partitioner"],
  [/\b(shutdown|restart-computer|stop-computer)\b/i, "stänger av eller startar om datorn"],
  [/(remove-item|rmdir|\brd\b|\bdel\b)[^\n]*(c:\\windows|c:\\program files|c:\\users\\genc(?!\\))/i, "raderar systemmappar"],
  [/remove-item[^\n]*-recurse[^\n]*\b[a-z]:\\(\s|$|"|')/i, "raderar en hel disk"],
  [/\breg\s+delete\b/i, "raderar registerposter"],
];

export function findDangerousCommand(command) {
  for (const [re, why] of DANGEROUS_RULES) if (re.test(command)) return why;
  return null;
}

const DOWNLOAD_RE = /\b(invoke-webrequest|start-bitstransfer|curl|wget)\b/i;

export function extractDownloadUrls(command) {
  if (!DOWNLOAD_RE.test(command)) return [];
  const urls = command.match(/https?:\/\/[^\s'")]+/gi) || [];
  const outFile = command.match(/(?:-outfile|-o)\s+['"]?([^'"\s]+)/i)?.[1] || "";
  return [...new Set(urls)].map((url) => ({ url, outFile }));
}

/** Kollar att en URL faktiskt svarar (och ger rätt sorts fil) innan agenten laddar ner den. */
export async function checkUrl(url, outFile = "") {
  const timeout = AbortSignal.timeout(8000);
  try {
    let res = await fetch(url, { method: "HEAD", redirect: "follow", signal: timeout });
    if ([403, 405, 501].includes(res.status)) {
      res = await fetch(url, { method: "GET", headers: { Range: "bytes=0-0" }, redirect: "follow", signal: timeout });
    }
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    const binaryExt = /\.(zip|exe|7z|rar|msi|gz|bz2|xz|iso|img|bin|tar)$/i;
    const wantsBinary = binaryExt.test(new URL(url).pathname) || binaryExt.test(outFile);
    if (res.status < 400 && wantsBinary && ct.includes("text/html")) {
      return { ok: false, detail: "fick en webbsida (HTML) i stället för filen – länken är troligen fel" };
    }
    return { ok: res.status < 400, detail: `HTTP ${res.status}${ct ? ` (${ct.split(";")[0]})` : ""}` };
  } catch (err) {
    return { ok: false, detail: err.message };
  }
}

function applyUnifiedDiff(original, patch) {
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const orig = original.split(/\r?\n/);
  const lines = patch.split(/\r?\n/);
  const result = [];
  let oi = 0;
  let i = 0;
  while (i < lines.length && !lines[i].startsWith("@@")) i++;
  let hunks = 0;
  while (i < lines.length) {
    const h = lines[i].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (!h) {
      i++;
      continue;
    }
    hunks++;
    const oldStart = Number(h[1]) - 1;
    if (oldStart < oi) throw new ToolError("Patch-hunken överlappar redan applicerad text.");
    while (oi < oldStart) result.push(orig[oi++]);
    i++;
    while (i < lines.length && !lines[i].startsWith("@@")) {
      const line = lines[i];
      if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff ")) {
        i++;
        continue;
      }
      const tag = line[0] ?? "";
      const text = line.slice(1);
      if (tag === "+") {
        result.push(text);
      } else if (tag === "-") {
        if (orig[oi] !== text) throw new ToolError(`Patch raderar rad ${oi + 1} men filen har: "${orig[oi] ?? ""}"`);
        oi++;
      } else if (tag === " " || line === "") {
        const expected = tag === " " ? text : "";
        if (orig[oi] !== expected) throw new ToolError(`Patch-kontexten matchar inte på rad ${oi + 1}: väntade "${expected}", hittade "${orig[oi] ?? ""}"`);
        result.push(orig[oi++]);
      } else if (line.startsWith("\\")) {
        // "\ No newline at end of file" – ignoreras.
      } else {
        throw new ToolError(`Okänd rad i patchen: ${line.slice(0, 80)}`);
      }
      i++;
    }
  }
  if (!hunks) throw new ToolError("Patchen innehöll inga @@-hunkar.");
  while (oi < orig.length) result.push(orig[oi++]);
  return result.join(eol);
}

/** Enkel glob -> RegExp: ** (alla mappar), * (inom namnet), ? och {a,b}. */
function globToRegExp(pattern) {
  const p = String(pattern || "").replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "{") {
      const end = p.indexOf("}", i);
      if (end > i) {
        const opts = p
          .slice(i + 1, end)
          .split(",")
          .map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"));
        re += "(?:" + opts.join("|") + ")";
        i = end;
      } else {
        re += "\\{";
      }
    } else if ("\\^$+.()|[]".includes(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  return new RegExp("^" + re + "$", isWin ? "i" : "");
}

async function walkFiles(startDir, { maxFiles = 5000, maxDepth = 12 } = {}) {
  const out = [];
  const walk = async (dir, depth) => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full, depth + 1);
      } else if (e.isFile()) {
        out.push(full);
      }
    }
  };
  await walk(startDir, 0);
  return out;
}

// ---------- diff ----------
function simpleDiff(aText, bText) {
  const a = aText.split(/\r?\n/);
  const b = bText.split(/\r?\n/);
  const n = a.length;
  const m = b.length;
  if (n > 3000 || m > 3000) return null;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  let changed = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push("  " + a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push("- " + a[i++]);
      changed++;
    } else {
      out.push("+ " + b[j++]);
      changed++;
    }
  }
  while (i < n) {
    out.push("- " + a[i++]);
    changed++;
  }
  while (j < m) {
    out.push("+ " + b[j++]);
    changed++;
  }
  return { changed, lines: out };
}

function collapseDiff(lines, ctx = 2) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l[0] !== " ") {
      for (let k = Math.max(0, i - ctx); k <= Math.min(lines.length - 1, i + ctx); k++) keep[k] = true;
    }
  });
  const out = [];
  let gap = false;
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) {
      if (gap && out.length) out.push("...");
      gap = false;
      out.push(lines[i]);
    } else {
      gap = true;
    }
  }
  return out;
}

// ---------- kalkyl ----------
const CALC_FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  min: Math.min, max: Math.max, pow: Math.pow, sin: Math.sin, cos: Math.cos, tan: Math.tan,
  log: Math.log, ln: Math.log, log10: Math.log10, exp: Math.exp, pi: Math.PI, e: Math.E,
};

function calcExpression(expr) {
  const src = String(expr ?? "").trim();
  if (!src) throw new ToolError("calc kräver fältet 'expression'.");
  if (!/^[0-9a-zA-Z_+\-*/().,\s^]+$/.test(src)) {
    throw new ToolError("calc tillåter bara tal, + - * / ^ ( ) och funktioner som sqrt, min, max.");
  }
  for (const id of src.match(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g) || []) {
    if (!(id in CALC_FUNCS)) {
      throw new ToolError(`Okänd funktion i calc: ${id}. Tillåtna: ${Object.keys(CALC_FUNCS).join(", ")}`);
    }
  }
  const js = src.replace(/\^/g, "**").replace(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g, (id) => "f." + id);
  let val;
  try {
    val = new Function("f", "return (" + js + ");")(CALC_FUNCS);
  } catch (err) {
    throw new ToolError("Kunde inte räkna ut uttrycket: " + err.message);
  }
  if (typeof val !== "number" || !Number.isFinite(val)) throw new ToolError("Uttrycket gav inget giltigt tal.");
  return val;
}

// ---------- webbsökning ----------
function stripHtml(s) {
  return String(s)
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeDdgUrl(href) {
  let h = String(href || "").replace(/&amp;/g, "&");
  if (h.startsWith("//")) h = "https:" + h;
  try {
    const u = new URL(h, "https://duckduckgo.com");
    const uddg = u.searchParams.get("uddg");
    if (uddg) return decodeURIComponent(uddg);
  } catch {}
  return h;
}

function parseSearchResults(html, limit = 6) {
  const links = [];
  const are = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = are.exec(html)) && links.length < limit * 2) {
    if (!/class="[^"]*result__a/i.test(m[1])) continue;
    const href = (m[1].match(/href="([^"]*)"/i) || [])[1] || "";
    const title = stripHtml(m[2]);
    if (href && title) links.push({ url: decodeDdgUrl(href), title });
  }
  const snippets = [];
  const sre = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;
  while ((m = sre.exec(html)) && snippets.length < limit * 2) snippets.push(stripHtml(m[1]));
  const out = [];
  for (let i = 0; i < Math.min(links.length, limit); i++) {
    out.push(`${i + 1}. ${links[i].title}\n   ${links[i].url}${snippets[i] ? `\n   ${snippets[i].slice(0, 260)}` : ""}`);
  }
  return out.join("\n");
}

// ---------- systeminfo ----------
let toolsCache = null;
async function installedTools() {
  if (toolsCache && Date.now() - toolsCache.at < 60000) return toolsCache.list;
  const probe = isWin ? "where.exe" : "which";
  const names = ["git", "node", "npm", "npx", "py", "python", "pip", "ollama", "docker", "curl", "trivy", "code", "ffmpeg"];
  const found = await Promise.all(
    names.map(async (name) => {
      const r = await spawnCollect(probe, [name], { cwd: process.cwd(), timeoutMs: 3000 });
      if (r.code !== 0) return null;
      const first = (r.out || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
      return name + (first ? ` (${first})` : "");
    })
  );
  const list = found.filter(Boolean);
  toolsCache = { at: Date.now(), list };
  return list;
}

export const TOOL_DEFS = {
  list_dir: {
    help: 'list_dir { "path": "." } – visa filer och mappar (med storlek) i en katalog.',
    run: async (root, args) => {
      const dir = resolveInside(root, args.path);
      const entries = await fs.readdir(dir, { withFileTypes: true });
      if (!entries.length) return "(tom katalog)";
      return entries
        .map((e) => (e.isDirectory() ? `[mapp] ${e.name}/` : `[fil]  ${e.name}`))
        .sort()
        .join("\n");
    },
  },
  read_file: {
    help: 'read_file { "path": "src/app.js", "offset": 1, "limit": 200 } – läs en textfil (radnummer 1-baserat).',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      const text = await fs.readFile(file, "utf8");
      if (text.includes("\u0000")) {
        throw new ToolError("Filen ser ut att vara binär – använd file_info för metadata eller view_image för bilder.");
      }
      const lines = text.split(/\r?\n/);
      const offset = Math.max(1, Number(args.offset) || 1);
      const limit = Math.min(2000, Math.max(1, Number(args.limit) || 400));
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((l, i) => `${offset + i}: ${l}`).join("\n");
      const rest = lines.length - (offset - 1 + slice.length);
      return numbered + (rest > 0 ? `\n... (${rest} rader kvar – använd offset för att läsa mer)` : "");
    },
  },
  write_file: {
    help: 'write_file { "path": "src/app.js", "content": "..." } – skapa eller skriv över en fil (skapar mappar). Kräver innehåll som text.',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      // Ett trasigt modellsvar kan tappa bort "content" – skriv aldrig en tom fil
      // av misstag (det ser ut som att det lyckades men förstör filen).
      if (typeof args.content !== "string") {
        throw new ToolError("write_file kräver fältet 'content' som text (JSON-sträng med \\n för radbrytningar).");
      }
      const content = args.content;
      if (!content.length && args.allowEmpty !== true) {
        throw new ToolError('write_file vägrar skriva en tom fil. Skicka innehållet i "content" – eller sätt "allowEmpty": true om filen verkligen ska tömmas.');
      }
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content, "utf8");
      return `Skrev ${content.length} tecken till ${path.relative(root, file) || "."}`;
    },
  },
  edit_file: {
    help: 'edit_file { "path": "src/app.js", "old": "...", "new": "...", "all": false } – ersätt text i en fil.',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      const text = await fs.readFile(file, "utf8");
      const oldText = String(args.old ?? "");
      const newText = String(args.new ?? "");
      if (!oldText) throw new ToolError("edit_file kräver fältet 'old'.");
      const count = text.split(oldText).length - 1;
      if (!count) throw new ToolError("Hittade inte texten i filen. Läs filen och försök igen med exakt text.");
      const next = args.all ? text.split(oldText).join(newText) : text.replace(oldText, newText);
      await fs.writeFile(file, next, "utf8");
      return `Ersatte ${args.all ? count : 1} av ${count} förekomst(er).`;
    },
  },
  run: {
    help: 'run { "command": "npm test" } – kör ett kommando i PowerShell (arbetskatalogen). Ger utdata och exit-kod.',
    run: async (root, args, config) => {
      const command = String(args.command ?? "").trim();
      if (!command) throw new ToolError("run kräver fältet 'command'.");
      if (!config.allowDangerousCommands && !config.allowDestructive) {
        const danger = findDangerousCommand(command);
        if (danger) throw new ToolError(`Säkerhetsspärren blockerade kommandot (${danger}). Välj ett mindre farligt sätt.`);
      }
      // Kolla att nedladdningslänkar svarar (och ger rätt filtyp) innan vi kör dem.
      for (const { url, outFile } of extractDownloadUrls(command)) {
        const check = await checkUrl(url, outFile);
        if (!check.ok) {
          throw new ToolError(`Nedladdningen avbröts: ${url} svarar inte (${check.detail}). Kontrollera länken eller använd en annan källa.`);
        }
      }
      const r = await runCommand(command, {
        cwd: root,
        timeoutMs: config.commandTimeoutMs ?? 120000,
        maxOutputChars: config.maxOutputChars ?? 6000,
      });
      const parts = [`exit-kod: ${r.code ?? "?"}${r.timedOut ? " (TIMEOUT – kommandot stoppades)" : ""}`];
      if (r.out.trim()) parts.push(`stdout:\n${r.out.trimEnd()}`);
      if (r.err.trim()) parts.push(`stderr:\n${r.err.trimEnd()}`);
      if (!r.out.trim() && !r.err.trim()) parts.push("(inget utdata)");
      if (/is not recognized|kommandot hittades inte|CommandNotFoundException/i.test(r.err + r.out)) {
        parts.push(
          "Tips: kommandot finns inte i PATH. Prova modulformen (t.ex. 'py -m PyInstaller'), hitta rätt sökväg med where.exe, eller installera det först."
        );
      }
      return parts.join("\n");
    },
  },
  search: {
    help: 'search { "query": "text", "path": ".", "regex": false, "include": "*.js" } – sök text eller regex i filer (hoppar över node_modules m.m.).',
    run: async (root, args) => {
      const start = resolveInside(root, args.path);
      const query = String(args.query ?? "");
      if (!query) throw new ToolError("search kräver fältet 'query'.");
      let re = null;
      if (args.regex) {
        try {
          re = new RegExp(query, "i");
        } catch (err) {
          throw new ToolError("Ogiltigt regex: " + err.message);
        }
      }
      const include = String(args.include ?? "").trim();
      const includeRe = include ? globToRegExp(include.includes("/") || include.includes("\\") ? include : "**/" + include) : null;
      const maxFiles = 800;
      const maxResults = 60;
      const results = [];
      let scanned = 0;
      const walk = async (dir, depth) => {
        if (depth > 10 || scanned >= maxFiles || results.length >= maxResults) return;
        let entries;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (results.length >= maxResults || scanned >= maxFiles) return;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name)) await walk(full, depth + 1);
          } else if (e.isFile()) {
            const rel = path.relative(start, full).split(path.sep).join("/");
            if (includeRe && !includeRe.test(rel)) continue;
            scanned++;
            let stat;
            try {
              stat = await fs.stat(full);
            } catch {
              continue;
            }
            if (stat.size > 300000) continue;
            let text;
            try {
              text = await fs.readFile(full, "utf8");
            } catch {
              continue;
            }
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              const hit = re ? re.test(lines[i]) : lines[i].toLowerCase().includes(query.toLowerCase());
              if (hit) {
                results.push(`${path.relative(root, full)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
                if (results.length >= maxResults) return;
              }
            }
          }
        }
      };
      await walk(start, 0);
      if (!results.length) return `Inga träffar på "${query}" (skannade ${scanned} filer).`;
      return results.join("\n") + (results.length >= maxResults ? `\n... (fler träffar finns)` : "");
    },
  },
  glob: {
    help: 'glob { "pattern": "**/*.js", "path": ".", "limit": 100 } – hitta filer med globmönster (** = alla mappar, {a,b} = alternativ).',
    run: async (root, args) => {
      const base = resolveInside(root, args.path || ".");
      const pattern = String(args.pattern ?? "").trim();
      if (!pattern) throw new ToolError("glob kräver fältet 'pattern'.");
      const limit = Math.min(500, Math.max(1, Number(args.limit) || 100));
      const re = globToRegExp(pattern.includes("/") || pattern.includes("\\") ? pattern : "**/" + pattern);
      const files = await walkFiles(base);
      const hits = [];
      for (const f of files) {
        const rel = path.relative(base, f).split(path.sep).join("/");
        if (re.test(rel)) hits.push(path.relative(root, f));
        if (hits.length >= limit) break;
      }
      if (!hits.length) return `Inga filer matchade "${pattern}" (sökte ${files.length} filer).`;
      return hits.sort().join("\n") + (hits.length >= limit ? `\n... (visar max ${limit})` : "");
    },
  },
  git: {
    help: 'git { "args": ["status", "--short"] } – kör git i arbetskatalogen (status, diff, log, add, commit …).',
    run: async (root, args, config) => {
      const list = Array.isArray(args.args) ? args.args.map(String) : [];
      if (!list.length) throw new ToolError('git kräver "args", t.ex. ["status", "--short"].');
      const r = await spawnCollect("git", list, {
        cwd: root,
        timeoutMs: config.commandTimeoutMs ?? 60000,
        maxOutputChars: config.maxOutputChars ?? 6000,
      });
      if (r.code === null && !r.out && !r.err) throw new ToolError("Kunde inte köra git – är git installerat?");
      const parts = [`exit-kod: ${r.code ?? "?"}`];
      if (r.out.trim()) parts.push(r.out.trimEnd());
      if (r.err.trim()) parts.push(`stderr:\n${r.err.trimEnd()}`);
      if (!r.out.trim() && !r.err.trim()) parts.push("(inget utdata)");
      return parts.join("\n");
    },
  },
  web_fetch: {
    help: 'web_fetch { "url": "https://..." } – hämta en webbsida som text.',
    run: async (root, args) => {
      const url = String(args.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) throw new ToolError("url måste börja med http:// eller https://");
      let res;
      try {
        res = await fetch(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(20000),
          headers: { "user-agent": "ChillAI/1.0" },
        });
      } catch (err) {
        throw new ToolError(`Kunde inte hämta ${url}: ${err.message}`);
      }
      const text = await res.text();
      const ct = res.headers.get("content-type") || "";
      let body = text;
      if (ct.includes("html")) {
        body = text
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
      if (res.status >= 400) {
        throw new ToolError(`HTTP ${res.status} för ${url}: ${body.slice(0, 200) || "(inget innehåll)"}`);
      }
      const max = 6000;
      return `HTTP ${res.status} ${url}\n${body.slice(0, max)}${body.length > max ? "\n... (trunkerad)" : ""}`;
    },
  },
  http_request: {
    help: 'http_request { "url": "https://api...", "method": "GET", "headers": {}, "json": {...} } – anropa ett HTTP/JSON-API (GET, POST, PUT, PATCH, DELETE) och få status + svar.',
    run: async (root, args) => {
      const url = String(args.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) throw new ToolError("url måste börja med http:// eller https://");
      const method = String(args.method || (args.json != null || args.body != null ? "POST" : "GET")).toUpperCase();
      if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].includes(method)) {
        throw new ToolError("Metoden stöds inte: " + method);
      }
      const headers = {};
      const inHeaders = args.headers && typeof args.headers === "object" ? args.headers : {};
      for (const [k, v] of Object.entries(inHeaders)) headers[k] = String(v);
      let body;
      if (args.json != null) {
        body = JSON.stringify(args.json);
        if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
      } else if (args.body != null) {
        body = String(args.body);
      }
      let res;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: ["GET", "HEAD"].includes(method) ? undefined : body,
          redirect: "follow",
          signal: AbortSignal.timeout(Math.min(60000, Math.max(1000, Number(args.timeoutMs) || 20000))),
        });
      } catch (err) {
        throw new ToolError(`Kunde inte anropa ${url}: ${err.message}`);
      }
      const ct = res.headers.get("content-type") || "";
      const text = await res.text();
      const max = 6000;
      const head = `HTTP ${res.status}${res.statusText ? " " + res.statusText : ""}${ct ? " · " + ct.split(";")[0] : ""}`;
      let shown = text;
      if (ct.includes("json") && text.length <= 200000) {
        try {
          shown = JSON.stringify(JSON.parse(text), null, 2);
        } catch {}
      }
      const tail = shown.slice(0, max) + (shown.length > max ? "\n... (trunkerad)" : "");
      if (res.status >= 400) {
        return `${head}\n${tail || "(inget svar)\n"}\n(felstatus – kontrollera URL, metod, headers och body)`;
      }
      return `${head}\n${tail || "(tomt svar)"}`;
    },
  },
  web_search: {
    help: 'web_search { "query": "..." } – sök på webben (DuckDuckGo) och få titel, länk och utdrag för de bästa träffarna.',
    run: async (root, args, config) => {
      const q = String(args.query ?? "").trim();
      if (!q) throw new ToolError("web_search kräver fältet 'query'.");
      const base = String(config?.webSearchUrl || "https://html.duckduckgo.com/html/");
      const url = base + (base.includes("?") ? "&" : "?") + "q=" + encodeURIComponent(q);
      let res;
      try {
        res = await fetch(url, {
          headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ChillAI/1.0" },
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        throw new ToolError("Webbsökningen misslyckades (nätverk): " + err.message);
      }
      if (!res.ok) throw new ToolError(`Webbsökningen svarade HTTP ${res.status}.`);
      const html = await res.text();
      const parsed = parseSearchResults(html, Math.min(10, Math.max(1, Number(args.limit) || 6)));
      if (!parsed) return `Inga sökträffar hittades för "${q}" (sökmotorn kan ha blockerat förfrågan – prova en annan formulering).`;
      return `Sökträffar för "${q}":\n${parsed}`;
    },
  },
  browser: {
    help: 'browser { "action": "open|text|click|type|screenshot|eval|back|close", ... } – styr en riktig webbläsare: open {url}, text {maxChars}, click {selector}, type {selector, text}, screenshot, eval {script}, back, close.',
    run: async (root, args) => {
      const action = String(args.action || "text").toLowerCase();
      if (action === "open") {
        const url = await navigate(args.url);
        const text = await pageText(Math.min(8000, Number(args.maxChars) || 2500));
        return `Öppnad: ${url}\n\n${text}`;
      }
      if (action === "text") return await pageText(Math.min(20000, Number(args.maxChars) || 6000));
      if (action === "click") {
        if (!args.selector) throw new ToolError("browser click kräver 'selector'.");
        return await clickElement(args.selector);
      }
      if (action === "type") {
        if (!args.selector) throw new ToolError("browser type kräver 'selector'.");
        return await typeInto(args.selector, args.text);
      }
      if (action === "screenshot") {
        const file = await screenshot(root);
        return `Skärmdump sparad: ${path.relative(root, file) || file}`;
      }
      if (action === "eval") {
        if (!args.script) throw new ToolError("browser eval kräver 'script'.");
        const value = await evaluateScript(args.script);
        return typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
      }
      if (action === "back") return `Tillbaka på: ${await goBack()}`;
      if (action === "close") return (await closeBrowser()) ? "Webbläsaren stängd." : "Ingen webbläsare var öppen.";
      throw new ToolError(`Okänd browser-åtgärd: ${action}`);
    },
  },
  web_fetch: {
    help: 'web_fetch { "url": "https://...", "maxChars": 4000 } – hämta en webbsida och returnera läsbar text (HTML görs om till text).',
    run: async (root, args) => {
      const url = String(args.url || "").trim();
      if (!/^https?:\/\//i.test(url)) throw new ToolError("web_fetch kräver en http(s)-URL.");
      const max = Math.min(20000, Math.max(500, Number(args.maxChars) || 6000));
      const res = await fetch(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(20000),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; ChillAI)" },
      });
      if (!res.ok) throw new ToolError(`HTTP ${res.status} för ${url}`);
      const type = res.headers.get("content-type") || "";
      const raw = await res.text();
      const text = /html/i.test(type) || /^\s*</.test(raw) ? htmlToText(raw) : raw.trim();
      return text.slice(0, max) || "(sidan gav ingen text)";
    },
  },
  apply_patch: {
    help: 'apply_patch { "path": "src/app.js", "patch": "@@ -1,2 +1,2 @@\\n-gammal rad\\n+ny rad" } – applicera en unified diff på en fil.',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      const patch = String(args.patch ?? "");
      if (!patch.trim()) throw new ToolError("apply_patch kräver en patch.");
      const original = await fs.readFile(file, "utf8");
      const updated = applyUnifiedDiff(original, patch);
      await fs.writeFile(file, updated, "utf8");
      return `Patchad: ${path.relative(root, file) || path.basename(file)}`;
    },
  },
  remember: {
    help: 'remember { "note": "...", "scope": "project"|"global" } – spara en bestående anteckning i minnet mellan körningar (projektets CHILL.md eller globala ~/.chill/memory.md).',
    run: async (root, args) => {
      const note = String(args.note ?? "").trim();
      if (!note) throw new ToolError("remember kräver fältet 'note'.");
      const scope = String(args.scope || "project").toLowerCase() === "global" ? "global" : "project";
      const { file, saved } = await appendMemory(note, { cwd: root, scope });
      return saved
        ? `Sparat i ${file}: ${note.slice(0, 200)}`
        : `Redan i minnet (${file}): ${note.slice(0, 200)}`;
    },
  },
  create_shortcut: {
    help: 'create_shortcut { "target": "start.bat", "path": "Min app.lnk", "args": "", "workingDir": "", "icon": "" } – skapa en riktig Windows-genväg (.lnk) till ett program eller skript.',
    run: async (root, args) => {
      if (process.platform !== "win32") throw new ToolError("create_shortcut fungerar bara på Windows.");
      const target = String(args.target ?? "").trim();
      if (!target) throw new ToolError("create_shortcut kräver 'target'.");
      // Målet får ligga var som helst (t.ex. wscript.exe) men måste finnas – en genväg till inget är värdelös.
      const targetFull = path.resolve(root, target);
      try {
        await fs.access(targetFull);
      } catch {
        throw new ToolError(`Målet finns inte: ${targetFull}`);
      }
      let name = String(args.path || path.basename(targetFull).replace(/\.[^.]+$/, "") + ".lnk").trim();
      if (!name.toLowerCase().endsWith(".lnk")) name += ".lnk";
      const lnk = resolveInside(root, name);
      const workingDir = args.workingDir ? resolveInside(root, String(args.workingDir)) : path.dirname(targetFull);
      const icon = String(args.icon ?? "").trim();
      const cmd = [
        "$ws = New-Object -ComObject WScript.Shell",
        `$sc = $ws.CreateShortcut(${psQuote(lnk)})`,
        `$sc.TargetPath = ${psQuote(targetFull)}`,
        `$sc.Arguments = ${psQuote(String(args.args ?? ""))}`,
        `$sc.WorkingDirectory = ${psQuote(workingDir)}`,
        ...(icon ? [`$sc.IconLocation = ${psQuote(icon)}`] : []),
        `$sc.Description = ${psQuote(String(args.description ?? "Skapad av Chill AI"))}`,
        "$sc.Save()",
        `$check = $ws.CreateShortcut(${psQuote(lnk)})`,
        `"target=" + $check.TargetPath`,
      ].join("; ");
      const r = await runCommand(cmd, { cwd: root, timeoutMs: 20000 });
      if (r.code !== 0) throw new ToolError("Kunde inte skapa genvägen: " + (r.err || r.out).trim().slice(0, 300));
      const st = await fs.stat(lnk);
      return `Genväg skapad: ${path.relative(root, lnk) || lnk} (${st.size} byte, ${r.out.trim()})`;
    },
  },
  file_info: {
    help: 'file_info { "path": "bild.png", "hash": "sha256" } – storlek, typ, (bild)dimensioner och valfri hash (sha256/sha1/sha512/md5).',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      const stat = await fs.stat(file);
      const ext = path.extname(file).toLowerCase();
      const kind = [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"].includes(ext)
        ? "bild"
        : [".mp3", ".wav", ".ogg", ".flac"].includes(ext)
          ? "ljud"
          : [".mp4", ".webm", ".avi", ".mkv"].includes(ext)
            ? "video"
            : "fil";
      const parts = [
        path.relative(root, file) || path.basename(file),
        `storlek: ${fmtSize(stat.size)}`,
        `typ: ${kind} (${ext || "okänd"})`,
        `ändrad: ${stat.mtime.toISOString().slice(0, 16).replace("T", " ")}`,
      ];
      if (kind === "bild") {
        const cmd = `Add-Type -AssemblyName System.Drawing; $i = [System.Drawing.Image]::FromFile(${psQuote(file)}); "$($i.Width)x$($i.Height) px"; $i.Dispose()`;
        const r = await runCommand(cmd, { cwd: root, timeoutMs: 15000 });
        if (r.code === 0 && r.out.trim()) parts.push(`dimensioner: ${r.out.trim()}`);
      }
      if (args.hash) {
        const algo = String(args.hash === true ? "sha256" : args.hash).toLowerCase().replace("-", "");
        if (!["sha256", "sha1", "sha512", "md5"].includes(algo)) {
          throw new ToolError("hash måste vara sha256, sha1, sha512 eller md5.");
        }
        if (stat.size > 200 * 1024 * 1024) throw new ToolError("Filen är för stor för hash (max 200 MB).");
        const buf = await fs.readFile(file);
        parts.push(`hash (${algo}): ${crypto.createHash(algo).update(buf).digest("hex")}`);
      }
      return parts.join("\n");
    },
  },
  diff_files: {
    help: 'diff_files { "a": "fil1.txt", "b": "fil2.txt" } – visa radskillnader mellan två textfiler (- gammalt, + nytt).',
    run: async (root, args) => {
      const fa = resolveInside(root, args.a);
      const fb = resolveInside(root, args.b);
      const [aText, bText] = await Promise.all([fs.readFile(fa, "utf8"), fs.readFile(fb, "utf8")]);
      const d = simpleDiff(aText, bText);
      if (!d) throw new ToolError("Filerna är för stora för raddiff (max 3000 rader var) – använd git diff.");
      if (!d.changed) return `Filerna är identiska (${aText.split(/\r?\n/).length} rader).`;
      const lines = collapseDiff(d.lines, 2);
      const max = 300;
      return (
        `--- ${path.relative(root, fa)}\n+++ ${path.relative(root, fb)}\n` +
        lines.slice(0, max).join("\n") +
        (lines.length > max ? `\n... (${lines.length - max} rader kvar)` : "") +
        `\n(${d.changed} ändrade rader)`
      );
    },
  },
  move_path: {
    help: 'move_path { "from": "gammal.txt", "to": "ny.txt" } – flytta eller döp om en fil eller mapp (skapar målkatalogen).',
    run: async (root, args) => {
      const src = resolveInside(root, args.from);
      const dest = resolveInside(root, args.to);
      if (src === dest) throw new ToolError("Källan och målet är samma sökväg.");
      if (dest.startsWith(src + path.sep)) throw new ToolError("Kan inte flytta en mapp in i sig själv.");
      try {
        await fs.access(src);
      } catch {
        throw new ToolError("Källan finns inte: " + args.from);
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      try {
        await fs.rename(src, dest);
      } catch (err) {
        if (err.code !== "EXDEV" && err.code !== "EPERM") throw err;
        await fs.cp(src, dest, { recursive: true, force: true });
        await fs.rm(src, { recursive: true, force: true });
      }
      return `Flyttade ${path.relative(root, src) || "."} → ${path.relative(root, dest)}`;
    },
  },
  copy_path: {
    help: 'copy_path { "from": "a.txt", "to": "backup/a.txt" } – kopiera en fil eller mapp (recursivt, skriver över mål).',
    run: async (root, args) => {
      const src = resolveInside(root, args.from);
      const dest = resolveInside(root, args.to);
      if (src === dest) throw new ToolError("Källan och målet är samma sökväg.");
      if (dest.startsWith(src + path.sep)) throw new ToolError("Kan inte kopiera en mapp in i sig själv.");
      try {
        await fs.access(src);
      } catch {
        throw new ToolError("Källan finns inte: " + args.from);
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.cp(src, dest, { recursive: true, force: true });
      return `Kopierade ${path.relative(root, src) || "."} → ${path.relative(root, dest)}`;
    },
  },
  delete_path: {
    help: 'delete_path { "path": "gammal.txt", "recursive": false } – radera en fil, eller en mapp med recursive: true (endast inom arbetskatalogen).',
    run: async (root, args, config) => {
      const target = resolveInside(root, args.path);
      const rel = path.relative(root, target);
      if (!rel) throw new ToolError("Vägrar radera arbetskatalogen själv.");
      let st;
      try {
        st = await fs.lstat(target);
      } catch {
        throw new ToolError("Filen/mappen finns inte: " + args.path);
      }
      if (st.isDirectory() && !args.recursive) {
        throw new ToolError("Är en mapp – sätt recursive: true för att radera den med allt innehåll.");
      }
      if (!config?.allowDangerousCommands && rel.split(/[\\/]/).includes(".git")) {
        throw new ToolError("Säkerhetsspärren vägrar radera .git.");
      }
      await fs.rm(target, { recursive: Boolean(args.recursive), force: false });
      return `Raderade ${rel}${st.isDirectory() ? "/" : ""}`;
    },
  },
  archive: {
    help: 'archive { "action": "zip", "path": "mapp", "to": "backup.zip" } – packa ihop till zip, eller packa upp med action: "unzip" (path = .zip, to = målmapp).',
    run: async (root, args, config) => {
      const action = String(args.action ?? "").toLowerCase();
      const src = resolveInside(root, args.path);
      try {
        await fs.access(src);
      } catch {
        throw new ToolError("Hittade inte: " + args.path);
      }
      const timeoutMs = config?.commandTimeoutMs ?? 120000;
      if (action === "zip") {
        const to = resolveInside(root, args.to || path.join(path.dirname(args.path), path.basename(src) + ".zip"));
        if (to === src) throw new ToolError("Ange 'to' – kan inte packa en fil till sig själv.");
        if (to.startsWith(src + path.sep)) throw new ToolError("Zip-filen får inte ligga inuti mappen som packas.");
        await fs.mkdir(path.dirname(to), { recursive: true });
        const r = await runCommand(`Compress-Archive -LiteralPath ${psQuote(src)} -DestinationPath ${psQuote(to)} -Force`, { cwd: root, timeoutMs });
        if (r.code !== 0) throw new ToolError("Kunde inte packa: " + (r.err || r.out).trim());
        return `Packade ${path.relative(root, src) || "."} → ${path.relative(root, to)}`;
      }
      if (action === "unzip") {
        if (!/\.zip$/i.test(src)) throw new ToolError("Kan bara packa upp .zip-filer.");
        const to = resolveInside(root, args.to || path.join(path.dirname(src), path.basename(src, path.extname(src))));
        // Expand-Archive -Force kan falla på äldre .NET (fel overload) – använd ZipFile direkt.
        await fs.rm(to, { recursive: true, force: true });
        await fs.mkdir(to, { recursive: true });
        const script =
          "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
          `[System.IO.Compression.ZipFile]::ExtractToDirectory(${psQuote(src)}, ${psQuote(to)})`;
        const r = await runCommand(script, { cwd: root, timeoutMs });
        if (r.code !== 0) {
          await fs.rm(to, { recursive: true, force: true }).catch(() => {});
          throw new ToolError("Kunde inte packa upp: " + (r.err || r.out).trim());
        }
        return `Packade upp ${path.relative(root, src)} → ${path.relative(root, to)}${path.sep}`;
      }
      throw new ToolError('archive kräver "action": "zip" eller "unzip".');
    },
  },
  calc: {
    help: 'calc { "expression": "(2+3)*sqrt(16)" } – räkna ut matematik exakt (+ - * / ^ och sqrt, abs, round, min, max, sin, cos, pi …).',
    run: async (root, args) => {
      const expr = String(args.expression ?? args.expr ?? "").trim();
      const val = calcExpression(expr);
      return `${expr} = ${Number.isInteger(val) ? val : Number(val.toFixed(10))}`;
    },
  },
  sysinfo: {
    help: "sysinfo {} – systeminformation: tid, OS, CPU, minne, disk, Node-version och installerade verktyg (git, node, py, ollama …).",
    run: async (root) => {
      const now = new Date();
      const cpus = os.cpus() || [];
      const gb = (n) => (n / 1024 ** 3).toFixed(1) + " GB";
      const lines = [
        `Tid: ${now.toLocaleString("sv-SE")} (${now.toISOString()})`,
        `OS: ${os.type()} ${os.release()} (${os.arch()}) · ${os.hostname()}`,
        `CPU: ${cpus.length} kärnor${cpus[0]?.model ? " · " + cpus[0].model.trim() : ""}`,
        `Minne: ${gb(os.freemem())} fritt av ${gb(os.totalmem())}`,
        `Node: ${process.version} · arbetskatalog: ${root}`,
      ];
      try {
        const st = await fs.statfs(root);
        lines.push(`Disk (arbetskatalogen): ${gb(st.bavail * st.bsize)} fritt av ${gb(st.blocks * st.bsize)}`);
      } catch {}
      lines.push(`Verktyg: ${(await installedTools()).join(", ") || "(inga hittades i PATH)"}`);
      return lines.join("\n");
    },
  },
  open: {
    help: 'open { "target": "notepad" } – öppna ett program, en fil eller en URL (som en dubbelklickning).',
    run: async (root, args) => {
      const target = String(args.target ?? "").trim();
      if (!target) throw new ToolError("open kräver fältet 'target'.");
      const r = await runCommand(`Start-Process -FilePath ${psQuote(target)}`, { cwd: root, timeoutMs: 15000 });
      if (r.code !== 0) throw new ToolError(`Kunde inte öppna ${target}: ${(r.err || r.out).trim()}`);
      return `Öppnade: ${target}`;
    },
  },
  windows: {
    help: "windows {} – lista öppna fönster (pid, program, titel).",
    run: async (root) => {
      const cmd = `Get-Process | Where-Object { $_.MainWindowTitle } | Sort-Object ProcessName | ForEach-Object { "{0}  [{1}]  {2}" -f $_.Id, $_.ProcessName, $_.MainWindowTitle }`;
      const r = await runCommand(cmd, { cwd: root, timeoutMs: 20000 });
      return (r.out || "").trim() || "(inga fönster hittades)";
    },
  },
  focus: {
    help: 'focus { "pid": 1234 } eller { "title": "Notepad" } – aktivera ett fönster.',
    run: async (root, args) => {
      const pid = Number(args.pid) || null;
      const title = String(args.title ?? "").trim();
      if (!pid && !title) throw new ToolError("focus kräver pid eller title.");
      const find = pid
        ? `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`
        : `$p = Get-Process | Where-Object { $_.MainWindowTitle -like ${psQuote("*" + title + "*")} } | Select-Object -First 1`;
      const cmd = `${find}; if (-not $p) { Write-Error "Hittade inget fönster"; exit 1 }; $ws = New-Object -ComObject WScript.Shell; if (-not $ws.AppActivate($p.Id)) { Write-Error "Kunde inte aktivera fönstret"; exit 1 }; "Aktiverade $($p.ProcessName) ($($p.Id))"`;
      const r = await runCommand(cmd, { cwd: root, timeoutMs: 20000 });
      if (r.code !== 0) throw new ToolError((r.err || r.out || "kunde inte fokusera").trim());
      return r.out.trim();
    },
  },
  send_keys: {
    help: 'send_keys { "keys": "text{ENTER}" } – skriv tangenter till aktivt fönster (WScript SendKeys-syntax).',
    run: async (root, args) => {
      const keys = String(args.keys ?? "");
      if (!keys) throw new ToolError("send_keys kräver fältet 'keys'.");
      const r = await runCommand(`$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys(${psQuote(keys)}); "skickat"`, {
        cwd: root,
        timeoutMs: 15000,
      });
      if (r.code !== 0) throw new ToolError((r.err || r.out).trim());
      return `Tangenterna skickades: ${keys.slice(0, 100)}`;
    },
  },
  click: {
    help: 'click { "x": 100, "y": 200 } – flytta musen och vänsterklicka på skärmkoordinater.',
    run: async (root, args) => {
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ToolError("click kräver numeriska x och y.");
      const cmd = [
        "Add-Type -AssemblyName System.Windows.Forms",
        `$sig = '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);'`,
        "$m = Add-Type -MemberDefinition $sig -Name Mouse -Namespace Win -PassThru",
        `[Win.Mouse]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null`,
        "[Win.Mouse]::mouse_event(2, 0, 0, 0, 0)",
        "[Win.Mouse]::mouse_event(4, 0, 0, 0, 0)",
        '"klickat"',
      ].join("; ");
      const r = await runCommand(cmd, { cwd: root, timeoutMs: 20000 });
      if (r.code !== 0) throw new ToolError((r.err || r.out).trim());
      return `Klickade på (${Math.round(x)}, ${Math.round(y)}).`;
    },
  },
  screenshot: {
    help: 'screenshot { "path": "skarm.png" } – ta en skärmbild av hela skärmen och spara som PNG.',
    run: async (root, args) => {
      const out = resolveInside(root, args.path || `chill-skarm-${Date.now()}.png`);
      const cmd = [
        "Add-Type -AssemblyName System.Windows.Forms",
        "Add-Type -AssemblyName System.Drawing",
        "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen",
        "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
        "$g = [System.Drawing.Graphics]::FromImage($bmp)",
        "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)",
        `$bmp.Save(${psQuote(out)}, [System.Drawing.Imaging.ImageFormat]::Png)`,
        "$g.Dispose(); $bmp.Dispose()",
        '"sparad"',
      ].join("; ");
      const r = await runCommand(cmd, { cwd: root, timeoutMs: 20000 });
      if (r.code !== 0) throw new ToolError((r.err || r.out).trim());
      return `Skärmbild sparad: ${path.relative(root, out)}`;
    },
  },
  clipboard: {
    help: 'clipboard { "text": "..." } – lägg text i urklipp; utan text returneras nuvarande urklipp.',
    run: async (root, args) => {
      if (args.text != null) {
        const text = String(args.text);
        const r = await runCommand(`Set-Clipboard -Value ${psQuote(text)}`, { cwd: root, timeoutMs: 10000 });
        if (r.code !== 0) throw new ToolError((r.err || r.out).trim());
        return `La ${text.length} tecken i urklipp.`;
      }
      const r = await runCommand("Get-Clipboard -Raw", { cwd: root, timeoutMs: 10000 });
      return (r.out || "").trim() || "(urklippet är tomt)";
    },
  },
  security_scan: {
    help: 'security_scan { "path": "." } – säkerhetsskanna en mapp med trivy (sårbarheter, hemligheter, felkonfiguration).',
    run: async (root, args, config) => {
      const target = resolveInside(root, args?.path);
      const probe = await spawnCollect(isWin ? "where.exe" : "which", ["trivy"], { cwd: root, timeoutMs: 10000 });
      if (probe.code !== 0) {
        throw new ToolError(
          "trivy är inte installerat. Windows: winget install AquaSecurity.Trivy – Linux/macOS: se https://trivy.dev"
        );
      }
      const r = await spawnCollect("trivy", ["fs", "--quiet", "--scanners", "vuln,secret,misconfig", target], {
        cwd: root,
        timeoutMs: config?.commandTimeoutMs ?? 180000,
        maxOutputChars: config?.maxOutputChars ?? 6000,
      });
      const parts = [`trivy (exit-kod ${r.code ?? "?"}${r.timedOut ? ", TIMEOUT" : ""})`];
      if (r.out.trim()) parts.push(r.out.trimEnd());
      if (r.err.trim()) parts.push("stderr:\n" + r.err.trimEnd());
      if (!r.out.trim() && !r.err.trim()) parts.push("Inga sårbarheter eller hemligheter hittades.");
      return parts.join("\n");
    },
  },
};

export function toolHelp(external = []) {
  const base = Object.values(TOOL_DEFS)
    .map((t) => `- ${t.help}`)
    .join("\n");
  if (!external.length) return base;
  return (
    base +
    "\n" +
    external
      .map(
        (t) =>
          `- ${t.name} { "..." } – ${t.description || "eget verktyg"} (${t.server ? "MCP: " + t.server : "plugin"})` +
          (t.inputSchema?.properties ? ` Argument: ${Object.keys(t.inputSchema.properties).join(", ")}.` : "")
      )
      .join("\n")
  );
}

export async function executeTool(root, name, args, config) {
  const tool = TOOL_DEFS[name];
  if (!tool) {
    const external = await getExternalTool(root, name);
    const mcp = external ? null : await getMcpTool(config || {}, name);
    if (!external && !mcp) {
      throw new ToolError(
        `Okänt verktyg "${name}". Använd: ${[...Object.keys(TOOL_DEFS), "(egna plugins i ~/.chill/tools)", "(MCP-verktyg från config.mcpServers)"].join(", ")}`
      );
    }
    if (args == null) args = {};
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        throw new ToolError(`Kunde inte tolka args som JSON: ${args.slice(0, 200)}`);
      }
    }
    if (typeof args !== "object" || Array.isArray(args)) throw new ToolError("args måste vara ett JSON-objekt.");
    try {
      const out = external ? await external.run(args, { cwd: root, config }) : await mcp.run(args);
      return typeof out === "string" ? out : JSON.stringify(out ?? "");
    } catch (err) {
      throw new ToolError(err.message || String(err));
    }
  }
  if (args == null) args = {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      throw new ToolError(`Kunde inte tolka args som JSON: ${args.slice(0, 200)}`);
    }
  }
  if (typeof args !== "object" || Array.isArray(args)) throw new ToolError("args måste vara ett JSON-objekt.");
  try {
    return await tool.run(root, args, config);
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err.code === "ENOENT") throw new ToolError(`Filen/katalogen finns inte: ${err.path ?? args.path}`);
    throw new ToolError(err.message || String(err));
  }
}
