// Modelltransport för Chill AI: lokal Ollama eller OpenAI-kompatibel online-API.
import { cooldownActive, recordRequest, setCooldown } from "./quota.mjs";

export class OllamaError extends Error {
  constructor(message, { status = null, retryAfterMs = null } = {}) {
    super(message);
    this.name = "OllamaError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Kastas när användaren avbryter en körning (stoppknappen / Ctrl+C). */
export class AbortError extends Error {}

export function ollamaBase(config = {}) {
  const base = process.env.CHILL_OLLAMA_BASE || config.ollama?.base || "http://127.0.0.1:11434";
  return String(base).replace(/\/+$/, "");
}

/**
 * Kända OpenAI-kompatibla leverantörer. Används av --provider <namn>.
 * Gratisnivåer finns hos bl.a. OpenRouter (:free-modeller), Gemini, Groq och Mistral.
 */
export const ONLINE_PROVIDERS = {
  openrouter: { name: "OpenRouter", baseURL: "https://openrouter.ai/api/v1", apiKeyEnv: "OPENROUTER_API_KEY" },
  huggingface: { name: "Hugging Face", baseURL: "https://router.huggingface.co/v1", apiKeyEnv: "HF_TOKEN" },
  gemini: { name: "Google Gemini", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKeyEnv: "GEMINI_API_KEY" },
  groq: { name: "Groq", baseURL: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY" },
  mistral: { name: "Mistral", baseURL: "https://api.mistral.ai/v1", apiKeyEnv: "MISTRAL_API_KEY" },
  openai: { name: "OpenAI", baseURL: "https://api.openai.com/v1", apiKeyEnv: "OPENAI_API_KEY" },
  deepseek: { name: "DeepSeek", baseURL: "https://api.deepseek.com/v1", apiKeyEnv: "DEEPSEEK_API_KEY" },
  xai: { name: "xAI", baseURL: "https://api.x.ai/v1", apiKeyEnv: "XAI_API_KEY" },
  together: { name: "Together AI", baseURL: "https://api.together.xyz/v1", apiKeyEnv: "TOGETHER_API_KEY" },
  cerebras: { name: "Cerebras", baseURL: "https://api.cerebras.ai/v1", apiKeyEnv: "CEREBRAS_API_KEY" },
  lmstudio: { name: "LM Studio (lokal)", baseURL: "http://127.0.0.1:1234/v1", apiKeyEnv: "LMSTUDIO_API_KEY" },
  vllm: { name: "vLLM (lokal)", baseURL: "http://127.0.0.1:8000/v1", apiKeyEnv: "VLLM_API_KEY" },
};

/** Löser "{env:NAMN}" till miljövariabeln, annars literalt värde. */
function resolveKey(value) {
  const s = String(value ?? "").trim();
  const m = s.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (m) return process.env[m[1]] || "";
  return s;
}

/**
 * Slår ihop config till en transport:
 *   { kind: "ollama", base, models }
 *   { kind: "openai", baseURL, apiKey, models }  (valfri OpenAI-kompatibel tjänst)
 */
export function makeLLM(config = {}) {
  // Rollnamnen i config kan vara online-val ("online:openrouter:..."). De hör inte hemma
  // i den lokala reserven – använd lokala standardmodeller i stället.
  const localName = (v, fallback) => {
    const s = String(v || "").trim();
    if (!s || s.startsWith("online:")) return fallback;
    return s;
  };
  const localPlanner = localName(config.models?.planner, "chill-ai:thinker");
  const localCoder = localName(config.models?.coder, "chill-ai:coder");
  const localThinker = localName(config.models?.thinker, localPlanner);
  const localOverseer = localName(config.models?.overseer, localPlanner);
  const localModels = {
    planner: localPlanner,
    coder: localCoder,
    thinker: localThinker,
    overseer: localOverseer,
  };
  const local = { kind: "ollama", base: ollamaBase(config), models: localModels };
  const online = config.online || {};
  if (online.enabled) {
    const providerId = String(online.provider || "").toLowerCase();
    const preset = ONLINE_PROVIDERS[providerId] || null;
    const baseURL = String(process.env.CHILL_ONLINE_BASE || online.baseURL || preset?.baseURL || "").replace(/\/+$/, "");
    const apiKeyEnv = online.apiKeyEnv || preset?.apiKeyEnv || "OPENAI_API_KEY";
    // Flera egna nycklar: roteras automatiskt när en tar slut.
    const apiKeys = (Array.isArray(online.apiKeys) ? online.apiKeys : []).map(resolveKey).filter(Boolean);
    const single = resolveKey(online.apiKey) || process.env[apiKeyEnv] || "";
    if (!apiKeys.length && single) apiKeys.push(single);
    return {
      kind: "openai",
      provider: providerId || null,
      providerName: preset?.name || null,
      baseURL,
      apiKey: apiKeys[0] || "",
      apiKeys,
      keyIndex: 0,
      apiKeyEnv,
      models: {
        planner: online.plannerModel || online.model || "",
        coder: online.coderModel || online.model || "",
        thinker: online.thinkerModel || online.plannerModel || online.model || "",
        overseer: online.overseerModel || online.plannerModel || online.model || "",
      },
      // Fallback: när online-kvoten tar slut går vi vidare till nästa gratis
      // modell (om angiven) och därefter till en lokal Ollama-modell.
      fallback:
        config.onlineFallback === false
          ? null
          : {
              local,
              models: Array.isArray(config.onlineFallbackModels) ? config.onlineFallbackModels.map(String).filter(Boolean) : [],
            },
    };
  }
  return local;
}

export async function listModels(base) {
  let res;
  try {
    res = await fetch(`${base}/api/tags`);
  } catch (err) {
    throw new OllamaError(`Kunde inte nå Ollama på ${base}. Är Ollama startat? (${err.message})`);
  }
  if (!res.ok) throw new OllamaError(`Ollama svarade ${res.status} på ${base}/api/tags`);
  const data = await res.json();
  return (data.models || []).map((m) => ({ name: m.name, size: m.size || 0 }));
}

/**
 * Skickar en chatt till vald transport.
 * json=true tvingar JSON-svar, stream=true strömmar via onToken.
 *
 * Robusta online-körningar: vid 429/5xx/nätverksfel byter vi automatiskt
 * till nästa online-modell och sedan till lokal Ollama (om det finns).
 * `llm` muteras så att resten av körningen fortsätter på den nya modellen.
 */
export async function chat(args) {
  const { llm } = args;
  if (!llm) throw new OllamaError("Ingen modelltransport angiven.");
  let emitted = 0;
  const wrappedToken = (text) => {
    emitted += String(text ?? "").length;
    args.onToken?.(text);
  };
  let lastError = null;
  let model = resolveModel(llm, args.model);

  // Redan slut kvot (429) hos leverantören: hoppa direkt till fallback.
  if (llm.kind === "openai" && llm.provider && (await cooldownActive(llm.provider))) {
    lastError = new OllamaError(`${llm.providerName || llm.provider} har cooldown efter kvotfel (429).`, { status: 429 });
  }

  if (!lastError) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await rawChat({ ...args, llm, model, onToken: wrappedToken });
        await recordRequest({ provider: providerId(llm), model, status: 200, ok: true });
        return result;
      } catch (err) {
        if (err?.name === "AbortError" || err instanceof AbortError || args.signal?.aborted) throw err;
        lastError = err;
        await recordRequest({ provider: providerId(llm), model, status: err.status || 0, ok: false });
        if (err.status === 429) {
          const coolMs = isDailyLimitError(err) ? msUntilUtcMidnight() : err.retryAfterMs || 60 * 60 * 1000;
          await setCooldown(providerId(llm), coolMs);
        }
        // Retry bara transienta fel innan något sänts till UI:t.
        const retryable = !err.status || err.status >= 500;
        if (emitted > 0 || !retryable || attempt > 0 || llm.kind !== "openai") break;
        await delay(1200);
      }
    }
  }

  if (emitted > 0) throw lastError;
  const fallback = await switchToFallback({ llm, model, args });
  if (!fallback) throw lastError;
  const status = fallback.kind === "ollama" ? `byt till lokal modell ${fallback.model}` : `byt till ${fallback.model}`;
  const quotaHint = lastError?.status === 429 ? " (kvoten slut, försöker igen senare)" : "";
  llm.onFallback?.({
    from: llm.providerName || llm.provider || "online",
    to: fallback.label,
    reason: lastError?.status ? `HTTP ${lastError.status}` : lastError?.message || "fel",
    message: `Online misslyckades (${lastError?.status ? "HTTP " + lastError.status : "fel"})${quotaHint} – ${status}.`,
  });
  try {
    const result = await rawChat({ ...args, llm, model: fallback.model, onToken: wrappedToken });
    await recordRequest({ provider: providerId(llm), model: fallback.model, status: 200, ok: true });
    return result;
  } catch (err) {
    if (err?.name === "AbortError" || err instanceof AbortError || args.signal?.aborted) throw err;
    await recordRequest({ provider: providerId(llm), model: fallback.model, status: err.status || 0, ok: false });
    throw new OllamaError(`Både online och fallback misslyckades. Online: ${lastError?.message || "fel"}. Lokalt: ${err.message}`);
  }
}

function providerId(llm) {
  return llm?.kind === "openai" ? llm.provider || "online" : "ollama";
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** När vi bytt till lokal modell: översätt online-modellnamn till rätt lokal roll. */
function resolveModel(llm, model) {
  // En online-modell kan aldrig köras av Ollama – byt till en lokal rollmodell i stället.
  if (llm?.kind === "ollama") {
    const m = String(model || "");
    const looksOnline = /^online:/i.test(m) || (!/^hf\.co\//i.test(m) && /\/.+:free$/i.test(m));
    if (looksOnline) return llm.models?.planner || llm.models?.coder || "chill-ai:thinker";
  }
  if (llm?.fellBack && llm.onlineModels) {
    for (const [role, name] of Object.entries(llm.onlineModels)) {
      if (name === model) return llm.models?.[role] || llm.models?.coder || model;
    }
  }
  return model;
}

/** Provar lokal Ollama och returnerar ett modellnamn som faktiskt finns. */
async function localReady(local) {
  if (!local?.base) return null;
  try {
    const res = await fetch(`${local.base}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const data = await res.json();
    const names = (data.models || []).map((m) => String(m.name || "")).filter(Boolean);
    if (!names.length) return null;
    const rawWant = local.models || {};
    const want = {};
    for (const [k, v] of Object.entries(rawWant)) want[k] = !v || String(v).startsWith("online:") ? "" : String(v);
    const pick = (name) =>
      !name
        ? null
        : names.find((n) => n === name) || names.find((n) => n.split(":")[0] === String(name).split(":")[0]) || null;
    // Föredra mindre chattmodeller framför stora hf.co-modeller när inget exakt namn finns.
    const generic = (...preferred) => {
      for (const p of preferred) {
        const hit = pick(p);
        if (hit) return hit;
      }
      return names.find((n) => !/^hf\.co\//i.test(n) && !/abliterated/i.test(n)) || names[0];
    };
    const models = {
      planner: pick(want.planner) || generic("chill-ai:thinker", "qwen3.5:9b", "qwen2.5-coder:14b"),
      coder: pick(want.coder) || generic("chill-ai:coder", "qwen2.5-coder:14b", "qwen3.5:9b"),
      thinker: pick(want.thinker) || pick(want.planner) || generic("chill-ai:thinker", "qwen3.5:9b"),
      overseer: pick(want.overseer) || pick(want.planner) || generic("chill-ai:thinker", "qwen3.5:9b"),
    };
    return { ...local, models };
  } catch {
    return null;
  }
}

/** Väljer nästa modell: först nästa online-modell, sedan lokal Ollama. */
async function switchToFallback({ llm, model, args }) {
  const fb = llm.fallback;
  if (!fb) return null;
  const onlineModels = { ...(llm.models || {}) };
  const role = Object.keys(onlineModels).find((k) => onlineModels[k] === model);

  // 1) Nästa gratis online-modell hos samma leverantör.
  const next = (fb.models || []).find((m) => m && m !== model);
  if (next) {
    // Ta bort den vi just försökt med så nästa fel går vidare.
    fb.models = (fb.models || []).filter((m) => m !== next);
    llm.models = { ...onlineModels, planner: next, coder: next, thinker: next, overseer: next };
    return { kind: "openai", model: next, label: next };
  }

  // 2) Lokal Ollama.
  const local = await localReady(fb.local);
  if (local) {
    llm.onlineModels = onlineModels;
    const fallbackModel = (role && local.models[role]) || local.models.coder;
    Object.assign(llm, {
      kind: "ollama",
      base: local.base,
      models: local.models,
      fellBack: true,
      fellBackFrom: llm.providerName || llm.provider || "online",
      fallback: null,
    });
    return { kind: "ollama", model: fallbackModel, label: `lokal ${fallbackModel}` };
  }
  return null;
}

/** 429 från dygnskvot (t.ex. OpenRouter free-models-per-day): pausa till nästa UTC-midnatt. */
function isDailyLimitError(err) {
  const text = `${err?.message || ""} ${err?.body || ""}`;
  return /per[- ]day|daily|free-models-per-day|requests?\s+per\s+day/i.test(text);
}

function msUntilUtcMidnight() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 30);
  return Math.max(60 * 1000, next - Date.now());
}

async function rawChat(args) {
  if (args.llm?.kind === "openai") return openaiChat(args);
  return ollamaChat(args);
}

async function ollamaChat({
  llm,
  model,
  messages,
  json = false,
  temperature = 0.3,
  numCtx = 16384,
  timeoutMs = 900000,
  stream = false,
  onToken = null,
  signal: externalSignal = null,
}) {
  const base = llm?.base || "http://127.0.0.1:11434";
  // Ollama tar base64-strängar; vi kan internt skicka { data, mime }.
  const norm = (messages || []).map((m) =>
    Array.isArray(m.images) ? { ...m, images: m.images.map((img) => (typeof img === "string" ? img : img.data)) } : m
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: norm,
        stream,
        ...(json ? { format: "json" } : {}),
        options: { temperature, num_ctx: numCtx },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new OllamaError(`Ollama svarade ${res.status}: ${text.slice(0, 300)}`, { status: res.status });
    }
    if (!stream) {
      const data = await res.json();
      return { content: data.message?.content ?? "", thinking: data.message?.thinking ?? "", model: data.model };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let thinking = "";
    let modelName = model;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let chunk;
        try {
          chunk = JSON.parse(line);
        } catch {
          continue;
        }
        if (chunk.error) throw new OllamaError(String(chunk.error));
        if (chunk.model) modelName = chunk.model;
        if (chunk.message?.content) {
          content += chunk.message.content;
          onToken?.(chunk.message.content);
        }
        if (chunk.message?.thinking) thinking += chunk.message.thinking;
      }
    }
    return { content, thinking, model: modelName };
  } catch (err) {
    if (err.name === "AbortError" || err instanceof AbortError) {
      if (externalSignal?.aborted) throw new AbortError("Avbruten av användaren.");
      throw new OllamaError(`Modellen svarade inte inom ${Math.round(timeoutMs / 1000)}s`);
    }
    if (err instanceof OllamaError) throw err;
    throw new OllamaError(`Fel vid anrop till Ollama: ${err.message}`);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}

async function openaiChat({
  llm,
  model,
  messages,
  json = false,
  temperature = 0.3,
  timeoutMs = 900000,
  stream = false,
  onToken = null,
  signal: externalSignal = null,
}) {
  if (!llm.baseURL) throw new OllamaError("online.baseURL saknas i konfigurationen.");
  const keys = (llm.apiKeys?.length ? llm.apiKeys : [llm.apiKey]).filter(Boolean);
  if (!keys.length) throw new OllamaError(`API-nyckel saknas – sätt miljövariabeln ${llm.apiKeyEnv} eller online.apiKey/online.apiKeys.`);
  if (!model) throw new OllamaError("Ingen online-modell vald – sätt online.model (eller plannerModel/coderModel) i ~/.chill/config.json.");

  // OpenAI-format: bilder blir content-delar med data-URL.
  const msgs = (messages || []).map((m) => {
    const { images, ...rest } = m;
    if (Array.isArray(images) && images.length) {
      const parts = [{ type: "text", text: String(m.content ?? "") }];
      for (const img of images) {
        const data = typeof img === "string" ? img : img.data;
        const mime = typeof img === "string" ? "image/png" : img.mime || "image/png";
        parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${data}` } });
      }
      return { ...rest, content: parts };
    }
    return rest;
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    const requestBody = JSON.stringify({
      model,
      messages: msgs,
      stream,
      temperature,
      ...(json ? { response_format: { type: "json_object" } } : {}),
    });

    // Rotera mellan användarens egna nycklar när en får slut på kvot (429),
    // saknar betalning (402) eller är ogiltig (401).
    const start = llm.keyIndex ?? 0;
    let res = null;
    let lastError = null;
    for (let i = 0; i < keys.length; i++) {
      const idx = (start + i) % keys.length;
      const attempt = await fetch(`${llm.baseURL}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${keys[idx]}`,
        },
        body: requestBody,
        signal: controller.signal,
      });
      if ([401, 402, 429].includes(attempt.status) && i < keys.length - 1) {
        lastError = new OllamaError(`Nyckel ${idx + 1} slutade fungera (HTTP ${attempt.status}) – bytte till nästa.`);
        await attempt.text().catch(() => {});
        llm.keyIndex = (idx + 1) % keys.length;
        continue;
      }
      res = attempt;
      llm.keyIndex = idx;
      break;
    }
    if (!res) throw lastError || new OllamaError("Ingen API-nyckel fungerade.", { status: 401 });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const retryAfter = Number(res.headers.get("retry-after")) || 0;
      throw new OllamaError(`Online-API:t svarade ${res.status}: ${text.slice(0, 300)}`, {
        status: res.status,
        retryAfterMs: retryAfter ? retryAfter * 1000 : null,
      });
    }
    if (!stream) {
      const data = await res.json();
      const msg = data.choices?.[0]?.message || {};
      return { content: msg.content ?? "", thinking: msg.reasoning ?? msg.reasoning_content ?? "", model: data.model };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let thinking = "";
    let modelName = model;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        if (chunk.model) modelName = chunk.model;
        const delta = chunk.choices?.[0]?.delta || {};
        if (delta.reasoning) thinking += delta.reasoning;
        if (delta.content) {
          content += delta.content;
          onToken?.(delta.content);
        }
      }
    }
    return { content, thinking, model: modelName };
  } catch (err) {
    if (err.name === "AbortError" || err instanceof AbortError) {
      if (externalSignal?.aborted) throw new AbortError("Avbruten av användaren.");
      throw new OllamaError(`Modellen svarade inte inom ${Math.round(timeoutMs / 1000)}s`);
    }
    if (err instanceof OllamaError) throw err;
    throw new OllamaError(`Fel vid anrop till online-API:t: ${err.message}`);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onAbort);
  }
}
