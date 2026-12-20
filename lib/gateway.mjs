// Multi-platform gateway: Telegram, Discord, Slack, WhatsApp, Signal och CLI i en process.
// Inkommande meddelanden körs genom agenten och svaret skickas tillbaka till samma plattform.
// Allt konfigureras i ~/.chill/config.json under "gateway" – inga npm-paket behövs.
import http from "node:http";
import path from "node:path";
import { runChunkedTask } from "./agent.mjs";

const MAX_REPLY = 3900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Delar ett långt svar på radbrytningar/ord så varje del får plats. */
export function splitMessage(text, max = MAX_REPLY) {
  const s = String(text || "").trim();
  if (!s) return [];
  if (s.length <= max) return [s];
  const parts = [];
  let rest = s;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(" ", max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Normaliserar ett gateway-konfigobjekt med rimliga standardvärden. */
export function gatewayConfig(config = {}) {
  const g = config.gateway || {};
  return {
    webhookPort: Number(g.webhookPort) || 4790,
    cwd: g.cwd ? path.resolve(g.cwd) : process.cwd(),
    telegram: { token: g.telegram?.token || "", allowedChats: Array.isArray(g.telegram?.allowedChats) ? g.telegram.allowedChats.map(Number) : [] },
    discord: { webhookUrl: g.discord?.webhookUrl || "" },
    slack: { webhookUrl: g.slack?.webhookUrl || "" },
    whatsapp: { webhookUrl: g.whatsapp?.webhookUrl || "" },
    signal: { webhookUrl: g.signal?.webhookUrl || "" },
  };
}

/** Vilka adaptrar som faktiskt är konfigurerade. */
export function configuredAdapters(g) {
  const out = [];
  if (g.telegram.token) out.push("telegram");
  for (const name of ["discord", "slack", "whatsapp", "signal"]) {
    if (g[name]?.webhookUrl) out.push(name);
  }
  out.push("webhook");
  return out;
}

async function postJson(url, body, timeoutMs = 15000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}

/**
 * Kör en meddelandeuppgift genom agenten och returnerar svaret.
 * Körningarna köas (en i taget) så en lokal modell inte överbelastas.
 */
function createRunner({ config, cwd, onLog }) {
  let chain = Promise.resolve();
  return (text, meta = {}) => {
    const job = chain.then(async () => {
      onLog?.(`Inkommande (${meta.platform || "okänd"}): ${String(text).slice(0, 120)}`);
      const task = meta.platform && meta.platform !== "cli" ? `[Meddelande via ${meta.platform}${meta.from ? " från " + meta.from : ""}]\n${text}` : text;
      const result = await runChunkedTask({ config, task, cwd, onEvent: () => {}, approve: null });
      const answer = (result && (result.summary || result.lastMessage)) || "Klart – men inget sammanfattat svar.";
      onLog?.(`Svar (${meta.platform || "okänd"}): ${String(answer).slice(0, 120)}`);
      return answer;
    });
    chain = job.catch(() => {});
    return job;
  };
}

function startTelegram({ g, runner, onLog, stopped }) {
  let offset = 0;
  const api = async (method, params = {}, timeoutMs = 65000) => {
    const res = await fetch(`https://api.telegram.org/bot${g.telegram.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  };
  (async () => {
    onLog?.("Telegram: lyssnar…");
    while (!stopped()) {
      try {
        const data = await api("getUpdates", { offset, timeout: 25 }, 40000);
        if (!data.ok) {
          onLog?.("Telegram-fel: " + (data.description || "okänt"));
          await sleep(4000);
          continue;
        }
        for (const upd of data.result || []) {
          offset = upd.update_id + 1;
          const msg = upd.message || upd.edited_message;
          if (!msg || !msg.text) continue;
          const chatId = msg.chat.id;
          if (g.telegram.allowedChats.length && !g.telegram.allowedChats.includes(chatId)) {
            await api("sendMessage", { chat_id: chatId, text: "⛔ Du har inte åtkomst till den här Chill AI-instansen." }).catch(() => {});
            continue;
          }
          await api("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
          let answer;
          try {
            answer = await runner(msg.text, { platform: "telegram", from: msg.from?.username || String(chatId) });
          } catch (err) {
            answer = "Fel: " + err.message;
          }
          for (const part of splitMessage("🌿 " + answer)) {
            await api("sendMessage", { chat_id: chatId, text: part }).catch(() => {});
          }
        }
      } catch (err) {
        if (!stopped()) {
          onLog?.("Telegram: " + err.message + " – försöker igen");
          await sleep(3000);
        }
      }
    }
  })();
}

function pickText(payload) {
  if (typeof payload === "string") return payload;
  if (!payload || typeof payload !== "object") return "";
  return String(
    payload.text ??
      payload.message?.text ??
      payload.event?.text ??
      payload.content ??
      payload.body ??
      ""
  ).trim();
}

function pickFrom(payload) {
  return (
    payload?.from?.username ||
    payload?.from?.id ||
    payload?.user ||
    payload?.username ||
    payload?.sender ||
    payload?.message?.from?.username ||
    ""
  );
}

function startWebhookServer({ g, runner, onLog, stopped }) {
  const server = http.createServer((req, res) => {
    const send = (status, obj) => {
      const body = Buffer.from(JSON.stringify(obj));
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length });
      res.end(body);
    };
    if (req.method === "GET" && req.url === "/health") {
      send(200, { ok: true, app: "chill-gateway" });
      return;
    }
    const m = /^\/hook\/([a-z0-9_-]+)$/i.exec(req.url || "");
    if (req.method !== "POST" || !m) {
      send(404, { ok: false, error: "Använd POST /hook/<plattform>" });
      return;
    }
    const platform = m[1].toLowerCase();
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size < 1_000_000) chunks.push(c);
    });
    req.on("end", async () => {
      let payload = {};
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        payload = raw ? JSON.parse(raw) : {};
      } catch {
        payload = { text: raw };
      }
      // Slack Events API: verifiera URL först.
      if (platform === "slack" && payload.type === "url_verification") {
        send(200, { challenge: payload.challenge });
        return;
      }
      const text = pickText(payload);
      if (!text) {
        send(200, { ok: true, skipped: "inget text-meddelande" });
        return;
      }
      send(200, { ok: true }); // kvittera direkt, svaret går via webhook
      try {
        const answer = await runner(text, { platform, from: pickFrom(payload) });
        const replyUrl = payload.replyUrl || g[platform]?.webhookUrl;
        if (replyUrl) {
          const body = platform === "discord" ? { content: "🌿 " + answer } : { text: "🌿 " + answer, content: "🌿 " + answer };
          for (const part of splitMessage(answer, 1900)) {
            await postJson(replyUrl, platform === "discord" ? { content: "🌿 " + part } : { text: "🌿 " + part, content: "🌿 " + part }).catch(() => {});
          }
        } else {
          onLog?.(`Ingen svars-webhook för ${platform} – svaret loggas bara: ${String(answer).slice(0, 200)}`);
        }
      } catch (err) {
        onLog?.(`Fel vid körning: ${err.message}`);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(g.webhookPort, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/**
 * Startar gatewayen. Returnerar { adapters, port, stop() } – stop stänger allt.
 * Kräver att config.gateway finns; annars startar bara webhook-servern.
 */
export async function startGateway({ config, cwd, onLog = () => {} }) {
  const g = gatewayConfig(config);
  const workDir = cwd || g.cwd;
  const runner = createRunner({ config, cwd: workDir, onLog });
  let stopped = false;
  const stopFns = [];
  const stoppedFn = () => stopped;
  const adapters = [];

  if (g.telegram.token) {
    startTelegram({ g, runner, onLog, stopped: stoppedFn });
    adapters.push("telegram");
  }
  let port = null;
  try {
    const { server, port: p } = await startWebhookServer({ g, runner, onLog, stopped: stoppedFn });
    port = p;
    adapters.push("webhook");
    stopFns.push(() => new Promise((r) => server.close(() => r())));
    onLog(`Webhook: http://127.0.0.1:${port}/hook/<plattform>`);
  } catch (err) {
    onLog(`Kunde inte starta webhook-servern på port ${g.webhookPort}: ${err.message}`);
  }
  for (const name of ["discord", "slack", "whatsapp", "signal"]) {
    if (g[name]?.webhookUrl) adapters.push(name);
  }
  stopFns.push(() => {
    stopped = true;
  });

  return {
    adapters,
    port,
    cwd: workDir,
    async stop() {
      for (const fn of stopFns.reverse()) {
        try {
          await fn();
        } catch {}
      }
    },
  };
}
