// Modelltransport för Chill AI: lokal Ollama eller OpenAI-kompatibel online-API.

export class OllamaError extends Error {}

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
    };
  }
  const planner = config.models?.planner || "qwen3.5:9b";
  const coder = config.models?.coder || "qwen2.5-coder:14b";
  return {
    kind: "ollama",
    base: ollamaBase(config),
    models: {
      planner,
      coder,
      thinker: config.models?.thinker || planner,
      overseer: config.models?.overseer || planner,
    },
  };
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
 */
export async function chat({ llm, ...rest }) {
  if (llm?.kind === "openai") return openaiChat({ llm, ...rest });
  return ollamaChat({ llm, ...rest });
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
      throw new OllamaError(`Ollama svarade ${res.status}: ${text.slice(0, 300)}`);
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
    if (!res) throw lastError || new OllamaError("Ingen API-nyckel fungerade.");
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new OllamaError(`Online-API:t svarade ${res.status}: ${text.slice(0, 300)}`);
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
