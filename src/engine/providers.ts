// Model providers. Requests go straight from the browser to the provider the user picked
// (or through the optional stateless proxy). Nothing is logged anywhere.
import Anthropic from "@anthropic-ai/sdk";
import { EngineError, GEMINI, isGemini, isLocalEndpoint, type ProviderConfig } from "./types";

export interface ChatRequest {
  system: string;
  user: string;
  maxTokens: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
}

export type Chat = (req: ChatRequest) => Promise<string>;

function absolute(url: string): string {
  if (typeof window === "undefined") return url;
  return new URL(url, window.location.origin).toString().replace(/\/$/, "");
}

/** True inside the Capacitor app (Android/iOS), where CapacitorHttp bypasses CORS. */
function nativeHttp(): boolean {
  if (typeof window === "undefined") return false;
  const c = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return !!c?.isNativePlatform?.();
}

/** Remove <think>…</think> blocks some local reasoning models emit inline. */
export function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>\s*/g, "").replace(/^[\s\S]*?<\/think>\s*/, "");
}

/* ---------------- Anthropic (official SDK) ---------------- */

// Models that support the server-side refusal fallback beta.
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"]);

function anthropicChat(cfg: ProviderConfig): Chat {
  if (!cfg.apiKey.trim()) throw new EngineError("no_key", "Add your Anthropic API key in Settings.");
  const client = new Anthropic({
    apiKey: cfg.apiKey.trim(),
    dangerouslyAllowBrowser: true, // bring-your-own-key: the key never leaves this browser except to Anthropic
    maxRetries: 2,
    // the app has no proxy server of its own; Anthropic allows direct calls from it anyway
    ...(cfg.useProxy && !nativeHttp()
      ? { baseURL: absolute(cfg.proxyUrl), defaultHeaders: { "x-insan-target": "https://api.anthropic.com" } }
      : {}),
  });

  return async ({ system, user, maxTokens, signal, onText }) => {
    const fallback = FALLBACK_MODELS.has(cfg.model);
    try {
      const stream = client.beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: "user", content: user }],
          output_config: { effort: cfg.effort },
          ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        },
        { signal },
      );
      let text = "";
      for await (const ev of stream) {
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
          text += ev.delta.text;
          onText?.(ev.delta.text);
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal")
        throw new EngineError("refusal", "The model declined to rewrite this text. Try a different mode or model.");
      return text;
    } catch (e) {
      throw normaliseAnthropic(e, signal);
    }
  };
}

function normaliseAnthropic(e: unknown, signal?: AbortSignal): EngineError {
  if (e instanceof EngineError) return e;
  if (signal?.aborted) return new EngineError("aborted", "Stopped.");
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError)
    return new EngineError("auth", "Anthropic rejected the API key. Check it in Settings.");
  if (e instanceof Anthropic.RateLimitError) {
    const ra = Number(e.headers?.get?.("retry-after"));
    return new EngineError("rate_limit", "Rate limit reached.", Number.isFinite(ra) ? ra : 30);
  }
  if (e instanceof Anthropic.APIConnectionError)
    return new EngineError("network", "Could not reach Anthropic. Check your connection or proxy setting.");
  if (e instanceof Anthropic.InternalServerError) return new EngineError("overloaded", "The provider is overloaded. Try again shortly.");
  if (e instanceof Anthropic.BadRequestError) return new EngineError("bad_request", e.message);
  if (e instanceof Anthropic.APIUserAbortError) return new EngineError("aborted", "Stopped.");
  return new EngineError("unknown", e instanceof Error ? e.message : String(e));
}

/* ---------------- OpenAI-compatible (OpenAI, OpenRouter, Ollama, LM Studio…) ---------------- */

/** Endpoints whose CORS blocked streaming inside the app; they use native HTTP for the rest of the session. */
const NO_STREAM = new Set<string>();

function openaiChat(cfg: ProviderConfig): Chat {
  const base = cfg.baseUrl.trim().replace(/\/$/, "");
  if (!base) throw new EngineError("bad_request", "Set the endpoint URL in Settings.");
  const isLocal = isLocalEndpoint(base);
  if (!isLocal && !cfg.apiKey.trim()) throw new EngineError("no_key", "Add the API key for this endpoint in Settings.");

  return async ({ system, user, maxTokens, signal, onText }) => {
    // the app has no proxy server of its own: there it always talks to the endpoint directly
    const native = nativeHttp() && !isLocal;
    const viaProxy = cfg.useProxy && !isLocal && !native;
    const url = viaProxy ? `${absolute(cfg.proxyUrl)}/chat/completions` : `${base}/chat/completions`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cfg.apiKey.trim()) headers.authorization = `Bearer ${cfg.apiKey.trim()}`;
    if (viaProxy) headers["x-insan-target"] = base;
    const body: Record<string, unknown> = {
      model: cfg.model,
      stream: true,
      max_tokens: isGemini(base) ? geminiTokens(maxTokens) : maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    };
    if (cfg.noThink) {
      body.reasoning_effort = "none"; // Ollama maps this to think:false
      body.think = false;
    }

    // Native HTTP (no CORS), non-streaming: the reply arrives in one piece. Only a fallback inside the app.
    const nativeOnce = async (): Promise<string> => {
      const { CapacitorHttp } = await import("@capacitor/core");
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      const r = await CapacitorHttp.post({ url, headers, data: { ...body, stream: false }, responseType: "json" }).catch(() => {
        throw new EngineError("network", "Could not reach the endpoint. Check your connection.");
      });
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      const data = typeof r.data === "string" ? JSON.parse(r.data || "{}") : r.data;
      if (r.status >= 400) throw statusError(r.status, errorMessage(data, `HTTP ${r.status}`));
      const out = stripThinking(String(data?.choices?.[0]?.message?.content ?? ""));
      onText?.(out);
      return out;
    };

    // In the app, stream like the browser does (Gemini, OpenAI, OpenRouter allow it) so text appears as it
    // is written. An endpoint that blocks the app's WebView (CORS) falls back to native HTTP, remembered.
    if (native && NO_STREAM.has(base)) return nativeOnce();

    let res: Response;
    try {
      res = await fetchWithRetry(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    } catch (e) {
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      if (native) {
        NO_STREAM.add(base);
        return nativeOnce();
      }
      throw new EngineError(
        isLocal ? "cors" : "network",
        isLocal
          ? "Could not reach the local model. Is Ollama running, and does OLLAMA_ORIGINS allow this site?"
          : "Could not reach the endpoint (network or CORS). Try enabling the proxy in Settings.",
      );
    }
    if (!res.ok) throw await httpError(res);

    let text = "";
    let inThink = false;
    for await (const data of sse(res, signal)) {
      let delta = "";
      try {
        delta = JSON.parse(data).choices?.[0]?.delta?.content ?? "";
      } catch {
        continue;
      }
      if (!delta) continue;
      // hide inline <think> blocks from the live stream
      if (delta.includes("<think>")) inThink = true;
      text += delta;
      if (!inThink) onText?.(delta);
      if (inThink && delta.includes("</think>")) inThink = false;
    }
    return stripThinking(text);
  };
}

/* ---------------- Gemini (Google's own API) ---------------- */

/**
 * Google's own route, not the OpenAI-compatible one: keys made in AI Studio since May 2026 ("AQ.…" auth keys)
 * are documented for the x-goog-api-key header. If Google refuses the key here, the compatible route is tried
 * once and, when it answers, kept for that key for the session.
 */
const COMPAT_KEYS = new Set<string>();

/** Gemini counts its thinking toward the output limit: leave room, or long parts come back cut off. */
const geminiTokens = (n: number) => Math.min(65_000, Math.max(8192, n * 3));

type GeminiReply = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
};

const geminiText = (d: GeminiReply) => (d.candidates?.[0]?.content?.parts ?? []).map((p) => (p.thought ? "" : (p.text ?? ""))).join("");

const BLOCKED = /^(SAFETY|RECITATION|BLOCKLIST|PROHIBITED_CONTENT|SPII)$/;
const geminiBlocked = (d: GeminiReply) => !!d.promptFeedback?.blockReason || BLOCKED.test(d.candidates?.[0]?.finishReason ?? "");

function geminiChat(cfg: ProviderConfig): Chat {
  const compat = openaiChat(cfg); // also checks that there is a key
  const base = GEMINI.baseUrl.replace(/\/openai$/, "");
  const key = cfg.apiKey.trim();
  const model = cfg.model.trim().replace(/^models\//, "");

  const direct: Chat = async ({ system, user, maxTokens, signal, onText }) => {
    const url = (verb: string) => `${base}/models/${encodeURIComponent(model)}:${verb}`;
    const headers = { "content-type": "application/json", "x-goog-api-key": key };
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: geminiTokens(maxTokens) },
    };
    const refused = () => new EngineError("refusal", "The model declined to rewrite this text. Try a different mode or model.");

    const nativeOnce = async (): Promise<string> => {
      const { CapacitorHttp } = await import("@capacitor/core");
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      const r = await CapacitorHttp.post({ url: url("generateContent"), headers, data: body, responseType: "json" }).catch(() => {
        throw new EngineError("network", "Could not reach the endpoint. Check your connection.");
      });
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      const data = typeof r.data === "string" ? JSON.parse(r.data || "{}") : r.data;
      if (r.status >= 400) throw statusError(r.status, errorMessage(data, `HTTP ${r.status}`), retryDelay(data));
      const out = geminiText(data);
      if (!out && geminiBlocked(data)) throw refused();
      onText?.(out);
      return out;
    };

    const native = nativeHttp();
    if (native && NO_STREAM.has(base)) return nativeOnce();
    let res: Response;
    try {
      res = await fetchWithRetry(`${url("streamGenerateContent")}?alt=sse`, { method: "POST", headers, body: JSON.stringify(body), signal });
    } catch {
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      if (native) {
        NO_STREAM.add(base);
        return nativeOnce();
      }
      throw new EngineError("network", "Could not reach the endpoint (network or CORS). Try enabling the proxy in Settings.");
    }
    if (!res.ok) throw await httpError(res);
    let text = "";
    let blocked = false;
    for await (const data of sse(res, signal)) {
      let d: GeminiReply;
      try {
        d = JSON.parse(data);
      } catch {
        continue;
      }
      blocked ||= geminiBlocked(d);
      const delta = geminiText(d);
      if (!delta) continue;
      text += delta;
      onText?.(delta);
    }
    if (blocked && !text.trim()) throw refused();
    return stripThinking(text);
  };

  return async (req) => {
    // the optional proxy speaks the compatible format
    if ((cfg.useProxy && !nativeHttp()) || COMPAT_KEYS.has(key)) return compat(req);
    try {
      return await direct(req);
    } catch (e) {
      if (!(e instanceof EngineError) || e.code !== "auth") throw e;
      const out = await compat(req).catch(() => {
        throw e; // refused on both: report the first answer
      });
      COMPAT_KEYS.add(key);
      return out;
    }
  };
}

/** Does Google accept this key? One free request (the model list). Network trouble is not a "no". */
export async function checkGeminiKey(key: string, timeoutMs = 8000): Promise<"ok" | "bad" | "net"> {
  const ask = async (url: string, headers: Record<string, string>): Promise<"ok" | "bad" | "net"> => {
    const ac = new AbortController();
    const id = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(url, { headers, signal: ac.signal });
      return r.ok ? "ok" : r.status === 400 || r.status === 401 || r.status === 403 ? "bad" : "net";
    } catch {
      return "net";
    } finally {
      clearTimeout(id);
    }
  };
  const first = await ask(`${GEMINI.baseUrl.replace(/\/openai$/, "")}/models?pageSize=1`, { "x-goog-api-key": key });
  if (first !== "bad") return first;
  return (await ask(`${GEMINI.baseUrl}/models`, { authorization: `Bearer ${key}` })) === "ok" ? "ok" : "bad";
}

/** The data lines of a server-sent event stream. */
async function* sse(res: Response, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read().catch((e) => {
      if (signal?.aborted) throw new EngineError("aborted", "Stopped.");
      throw new EngineError("network", `The connection was lost: ${e instanceof Error ? e.message : e}`);
    });
    buf += done ? "\n" : dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data && data !== "[DONE]") yield data;
    }
    if (done) return;
  }
}

async function fetchWithRetry(url: string, init: RequestInit, tries = 3): Promise<Response> {
  for (let i = 0; ; i++) {
    const res = await fetch(url, init);
    if ((res.status === 429 || res.status >= 500) && i < tries - 1) {
      const ra = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(ra) && ra > 0 && ra < 20 ? ra * 1000 : 1500 * 2 ** i;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    return res;
  }
}

/** Error text from an OpenAI-style body. Google's endpoint wraps it in an array: [{ error: { message } }]. */
function errorMessage(data: unknown, fallback: string): string {
  const d = (Array.isArray(data) ? data[0] : data) as { error?: { message?: string } | string } | undefined;
  const e = d?.error;
  return String((typeof e === "object" ? e?.message : e) ?? fallback);
}

/** 401/403, or a 400 that is really about the key (Google answers a bad key with 400 "Please pass a valid API key"). */
const isKeyProblem = (status: number, msg: string) => status === 401 || status === 403 || (status === 400 && /(api|auth)[ _-]?key/i.test(msg));

/** Seconds Google asks to wait after a rate limit (error.details[].retryDelay, e.g. "32s"). */
function retryDelay(data: unknown): number | undefined {
  const d = (Array.isArray(data) ? data[0] : data) as { error?: { details?: { retryDelay?: string }[] } } | undefined;
  const list = Array.isArray(d?.error?.details) ? d.error.details : [];
  const sec = parseFloat(list.find((x) => x?.retryDelay)?.retryDelay ?? "");
  return sec > 0 ? Math.ceil(sec) : undefined;
}

function statusError(status: number, msg: string, retryAfter?: number): EngineError {
  if (isKeyProblem(status, msg)) return new EngineError("auth", `The endpoint rejected the key: ${msg}`);
  if (status === 429) return new EngineError("rate_limit", "Rate limit reached.", retryAfter || 30);
  if (status >= 500) return new EngineError("overloaded", `Provider error: ${msg}`);
  return new EngineError("bad_request", msg);
}

async function httpError(res: Response): Promise<EngineError> {
  let msg = `${res.status} ${res.statusText}`;
  let asked: number | undefined;
  try {
    const data = await res.json();
    msg = errorMessage(data, msg);
    asked = retryDelay(data);
  } catch {
    /* ignore */
  }
  return statusError(res.status, msg, Number(res.headers.get("retry-after")) || asked);
}

export function makeChat(cfg: ProviderConfig): Chat {
  return cfg.kind === "anthropic" ? anthropicChat(cfg) : isGemini(cfg.baseUrl) ? geminiChat(cfg) : openaiChat(cfg);
}

/** Parse a JSON object out of a model reply that may have fences or chatter around it. */
export function parseJsonReply<T>(raw: string): T | null {
  const s = stripThinking(raw);
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
