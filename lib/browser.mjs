// Webbläsarstyrning via Chrome DevTools Protocol (CDP) – ingen npm-dependency.
// Startar en headless Chrome/Edge, öppnar en flik och pratar CDP över WebSocket.
import { spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const isWin = process.platform === "win32";
let session = null;

export function findChrome() {
  const env = process.env.CHILL_CHROME;
  const candidates = [
    env,
    ...(isWin
      ? [
          path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
          path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"]),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fsSync.existsSync(c)) return c;
    } catch {}
  }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForDevtools(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return await res.json();
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error("Webbläsaren startade inte: " + (lastErr?.message || "timeout"));
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP-fel"));
        else resolve(msg.result || {});
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) {
          try {
            fn(msg.params || {});
          } catch {}
        }
      }
    };
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  once(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const arr = this.listeners.get(method) || [];
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
        reject(new Error("Timeout när webbläsaren väntade på " + method));
      }, timeoutMs);
      const fn = (params) => {
        clearTimeout(timer);
        const arr = this.listeners.get(method) || [];
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
        resolve(params);
      };
      const arr = this.listeners.get(method) || [];
      arr.push(fn);
      this.listeners.set(method, arr);
    });
  }
}

export async function ensureBrowser() {
  if (session) return session;
  const chrome = findChrome();
  if (!chrome) {
    throw new Error("Hittade ingen Chrome eller Edge. Sätt miljövariabeln CHILL_CHROME till webbläsarens sökväg.");
  }
  const port = await freePort();
  const userDir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-browser-"));
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--mute-audio",
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true }
  );
  proc.on("exit", () => {
    if (session && session.proc === proc) session = null;
  });
  await waitForDevtools(port);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("Kunde inte ansluta till webbläsarens debug-port."));
  });
  const cdp = new Cdp(ws);
  session = { proc, port, userDir, ws, cdp };
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return session;
}

export async function navigate(url) {
  const s = await ensureBrowser();
  const u = String(url || "").trim();
  if (!/^https?:\/\//i.test(u) && !/^about:/.test(u) && !/^file:/i.test(u)) {
    throw new Error("Ange en http(s)-URL.");
  }
  const loaded = s.cdp.once("Page.loadEventFired", 25000).catch(() => null);
  const res = await s.cdp.send("Page.navigate", { url: u });
  if (res.errorText) throw new Error("Kunde inte öppna sidan: " + res.errorText);
  await loaded;
  return u;
}

async function evaluateRaw(expression) {
  const s = await ensureBrowser();
  const res = await s.cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "JS-fel i sidan");
  }
  return res.result ? res.result.value : undefined;
}

export async function pageText(maxChars = 6000) {
  const text = await evaluateRaw("document.body ? document.body.innerText : ''");
  const s = String(text || "").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > maxChars ? s.slice(0, maxChars) + "\n…" : s;
}

export async function pageTitle() {
  return await evaluateRaw("document.title");
}

export async function clickElement(selector) {
  const s = await ensureBrowser();
  const sel = JSON.stringify(String(selector || ""));
  const loaded = s.cdp.once("Page.loadEventFired", 8000).catch(() => null);
  let result;
  try {
    result = await evaluateRaw(
      `(() => { const el = document.querySelector(${sel}); if (!el) return "saknas"; el.scrollIntoView({ block: "center" }); el.click(); return "klickad: " + (el.innerText || el.tagName).slice(0, 80); })()`
    );
  } catch (err) {
    // Klick som startar en navigering avbryter eval-svaret – det är förväntat.
    if (!/navigated or closed/i.test(err.message)) throw err;
    result = "klickad (navigerade)";
  }
  // Om klicket startade en navigering väntar vi in sidan; annars kort paus så eventuella effekter hinner synas.
  await Promise.race([loaded, sleep(700)]);
  return result;
}

export async function typeInto(selector, text) {
  const sel = JSON.stringify(String(selector || ""));
  const val = JSON.stringify(String(text ?? ""));
  return await evaluateRaw(
    `(() => { const el = document.querySelector(${sel}); if (!el) return "saknas"; el.focus(); el.value = ${val}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return "skrev i " + (el.tagName || "element"); })()`
  );
}

export async function goBack() {
  const s = await ensureBrowser();
  const canGoBack = await evaluateRaw("history.length > 1");
  if (!canGoBack) return await pageTitle();
  const loaded = s.cdp.once("Page.loadEventFired", 15000).catch(() => null);
  // Navigeringen avbryter eval-svaret – ignorera det och vänta på load i stället.
  s.cdp.send("Runtime.evaluate", { expression: "history.back()" }).catch(() => {});
  await loaded;
  return await pageTitle();
}

export async function screenshot(dir) {
  const s = await ensureBrowser();
  const { data } = await s.cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(dir || process.cwd(), `webbsida-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.png`);
  await fs.writeFile(file, Buffer.from(data, "base64"));
  return file;
}

export async function evaluateScript(script) {
  return await evaluateRaw(String(script || ""));
}

export async function closeBrowser() {
  if (!session) return false;
  const s = session;
  session = null;
  try {
    s.ws.close();
  } catch {}
  try {
    s.proc.kill();
  } catch {}
  try {
    await fs.rm(s.userDir, { recursive: true, force: true });
  } catch {}
  return true;
}

process.once("exit", () => {
  try {
    session?.proc?.kill();
  } catch {}
});

/** Gör om HTML till läsbar text (för web_fetch). */
export function htmlToText(html) {
  let s = String(html || "");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  s = s.replace(/<svg[\s\S]*?<\/svg>/gi, " ");
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|table|ul|ol)>/gi, "\n");
  s = s.replace(/<li[^>]*>/gi, "- ");
  s = s.replace(/<[^>]+>/g, " ");
  s = s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  return s
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l, i, arr) => l || (i > 0 && arr[i - 1]))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
