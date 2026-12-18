// MCP (Model Context Protocol): kopplar in externa verktygsservrar över stdio.
// Servrar konfigureras i config.mcpServers:
//   { "namn": { "command": "npx", "args": ["-y", "@modellcontext/server-..."] } }
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const clients = new Map(); // serverName -> { signature, client, tools, error }
let requestSeq = 0;

export function mcpServerConfigs(config = {}) {
  let fromEnv = {};
  if (process.env.CHILL_MCP_SERVERS) {
    try {
      fromEnv = JSON.parse(process.env.CHILL_MCP_SERVERS) || {};
    } catch {}
  }
  const merged = { ...(config.mcpServers || {}), ...fromEnv };
  const disabled = new Set(Array.isArray(config.disabledMcpServers) ? config.disabledMcpServers : []);
  return Object.entries(merged)
    .filter(([name, def]) => name && def && def.command && !def.disabled && !disabled.has(name))
    .map(([name, def]) => ({
      name,
      command: String(def.command),
      args: Array.isArray(def.args) ? def.args.map(String) : [],
      env: def.env && typeof def.env === "object" ? def.env : {},
      cwd: def.cwd ? String(def.cwd) : undefined,
    }));
}

class McpClient {
  constructor(cfg) {
    this.cfg = cfg;
    this.pending = new Map();
    this.buffer = "";
    this.stderr = "";
    this.closed = false;
    this.nextId = 1;
  }

  start() {
    return new Promise((resolve, reject) => {
      try {
        const { file, useShell } = resolveCommand(this.cfg.command);
        this.child = spawn(file, this.cfg.args, {
          cwd: this.cfg.cwd,
          windowsHide: true,
          shell: useShell,
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, ...this.cfg.env },
        });
      } catch (err) {
        reject(new Error(err.message || String(err)));
        return;
      }
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error(`MCP-servern "${this.cfg.name}" startade inte inom 15s.`));
      }, 15000);
      this.child.on("error", (err) => {
        clearTimeout(timer);
        this.closed = true;
        this.rejectAll(new Error(`Kunde inte starta MCP "${this.cfg.name}": ${err.message}`));
        reject(new Error(`Kunde inte starta MCP "${this.cfg.name}": ${err.message}`));
      });
      this.child.on("spawn", () => {
        clearTimeout(timer);
        resolve();
      });
      this.child.on("close", (code) => {
        this.closed = true;
        const detail = this.stderr.trim().slice(-300);
        this.rejectAll(new Error(`MCP "${this.cfg.name}" stängdes (kod ${code})${detail ? ": " + detail : ""}`));
      });
      this.child.stderr?.on("data", (d) => {
        this.stderr = (this.stderr + d.toString()).slice(-2000);
      });
      this.child.stdout?.on("data", (d) => this.onData(d.toString()));
      this.child.stdin?.on("error", () => {});
    });
  }

  onData(text) {
    this.buffer += text;
    let idx;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id == null) continue;
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  }

  rejectAll(err) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  request(method, params, timeoutMs = 60000) {
    if (this.closed) return Promise.reject(new Error(`MCP "${this.cfg.name}" är inte ansluten.`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.cfg.name}" svarade inte på ${method} inom ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: params || {} }) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params: params || {} }) + "\n");
    } catch {}
  }

  async connect() {
    await this.start();
    await this.request(
      "initialize",
      { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "chill-ai", version: "1.0" } },
      15000
    );
    this.notify("notifications/initialized");
    const tools = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const res = await this.request("tools/list", cursor ? { cursor } : {}, 20000);
      tools.push(...(res?.tools || []));
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(originalName, args) {
    const res = await this.request("tools/call", { name: originalName, arguments: args || {} }, 180000);
    const parts = [];
    for (const c of res?.content || []) {
      if (c.type === "text") parts.push(c.text ?? "");
      else if (c.type === "resource") parts.push(c.resource?.text ?? `[resource ${c.resource?.uri || ""}]`);
      else parts.push(JSON.stringify(c));
    }
    const text = parts.join("\n") || (res?.structuredContent ? JSON.stringify(res.structuredContent) : "(inget svar)");
    if (res?.isError) throw new Error(text.slice(0, 1000));
    return text;
  }

  stop() {
    this.closed = true;
    this.rejectAll(new Error(`MCP "${this.cfg.name}" stoppades.`));
    try {
      this.child?.kill();
    } catch {}
  }
}

/**
 * Windows: hitta rätt körbar fil i PATH. .exe/.com startas direkt,
 * .cmd/.bat behöver shell (t.ex. npx.cmd).
 */
function resolveCommand(command) {
  const cmd = String(command || "");
  if (process.platform !== "win32") return { file: cmd, useShell: false };
  if (/[\\/]/.test(cmd) || path.extname(cmd)) {
    return { file: cmd, useShell: /\.(cmd|bat)$/i.test(cmd) };
  }
  const exts = (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      try {
        if (fs.existsSync(candidate)) return { file: candidate, useShell: /\.(cmd|bat)$/i.test(candidate) };
      } catch {}
    }
  }
  return { file: cmd, useShell: true };
}

const safe = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "_");

function signatureOf(cfg) {
  return JSON.stringify([cfg.command, cfg.args, cfg.env, cfg.cwd || ""]);
}

async function ensureServer(cfg) {
  const sig = signatureOf(cfg);
  const hit = clients.get(cfg.name);
  if (hit && hit.signature === sig) return hit;
  if (hit?.client) hit.client.stop();
  const entry = { signature: sig, client: null, tools: [], error: null };
  clients.set(cfg.name, entry);
  try {
    const client = new McpClient(cfg);
    const serverTools = await client.connect();
    entry.client = client;
    entry.tools = serverTools
      .filter((t) => t && t.name)
      .map((t) => ({
        name: `mcp__${safe(cfg.name)}__${safe(t.name)}`,
        originalName: String(t.name),
        server: cfg.name,
        description: t.description || `MCP-verktyg ${t.name} (${cfg.name})`,
        inputSchema: t.inputSchema || null,
        run: async (args) => client.callTool(String(t.name), args),
      }));
  } catch (err) {
    entry.error = err.message || String(err);
    entry.client?.stop();
    entry.client = null;
  }
  return entry;
}

/** Laddar verktyg från alla aktiverade MCP-servrar (startar dem vid behov). */
export async function loadMcpTools(config = {}) {
  const out = [];
  for (const cfg of mcpServerConfigs(config)) {
    const entry = await ensureServer(cfg);
    for (const t of entry.tools) {
      out.push({
        name: t.name,
        description: t.description,
        server: t.server,
        inputSchema: t.inputSchema,
        run: async (args) => t.run(args),
      });
    }
  }
  return out;
}

export async function getMcpTool(config, name) {
  const tools = await loadMcpTools(config);
  return tools.find((t) => t.name === name) || null;
}

/** Status för UI och /api/mcp. Startar inte servrar – visar konfig och känd status. */
export async function mcpStatus(config = {}) {
  const configured = Object.entries(config.mcpServers || {}).map(([name, def]) => {
    const disabled = Boolean(def?.disabled) || (config.disabledMcpServers || []).includes(name);
    const entry = clients.get(name);
    return {
      name,
      command: String(def?.command || ""),
      args: Array.isArray(def?.args) ? def.args.map(String) : [],
      disabled,
      connected: Boolean(entry?.client && !entry.client.closed),
      error: entry?.error || null,
      tools: (entry?.tools || []).map((t) => ({ name: t.name, originalName: t.originalName, description: t.description })),
    };
  });
  return configured;
}

/** Stänger alla MCP-servrar (t.ex. vid omstart eller config-ändring). */
export function resetMcp() {
  for (const entry of clients.values()) entry.client?.stop();
  clients.clear();
}

/** Stänger bara en server (t.ex. när den slagits av). */
export function stopMcpServer(name) {
  const entry = clients.get(name);
  if (entry?.client) entry.client.stop();
  clients.delete(name);
}

export function stopAllMcp() {
  resetMcp();
}
