// Verktyg som Chill AI får använda i sin arbetskatalog.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { getExternalTool } from "./toolbox.mjs";
import { getMcpTool } from "./mcp.mjs";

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
    help: 'write_file { "path": "src/app.js", "content": "..." } – skapa eller skriv över en fil (skapar mappar).',
    run: async (root, args) => {
      const file = resolveInside(root, args.path);
      const content = String(args.content ?? "");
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
    help: 'search { "query": "text", "path": "." } – sök text i filer i en katalog (hoppar över node_modules m.m.).',
    run: async (root, args) => {
      const start = resolveInside(root, args.path);
      const query = String(args.query ?? "");
      if (!query) throw new ToolError("search kräver fältet 'query'.");
      const maxFiles = 400;
      const maxResults = 60;
      const results = [];
      let scanned = 0;
      const walk = async (dir, depth) => {
        if (depth > 8 || scanned >= maxFiles || results.length >= maxResults) return;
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
              if (lines[i].toLowerCase().includes(query.toLowerCase())) {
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
    help: 'remember { "note": "..." } – spara en bestående anteckning i projektets CHILL.md (minne mellan körningar).',
    run: async (root, args) => {
      const note = String(args.note ?? "").trim();
      if (!note) throw new ToolError("remember kräver fältet 'note'.");
      const file = path.join(root, "CHILL.md");
      const stamp = new Date().toISOString().slice(0, 10);
      await fs.appendFile(file, `- ${stamp}: ${note}\n`, "utf8");
      return `Sparat i CHILL.md: ${note.slice(0, 200)}`;
    },
  },
  file_info: {
    help: 'file_info { "path": "bild.png" } – storlek, typ och (för bilder) dimensioner på en fil.',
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
      return parts.join("\n");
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
