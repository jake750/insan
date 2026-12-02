import { test } from "node:test";
import assert from "node:assert/strict";
import { checkGeminiKey, makeChat } from "../src/engine/providers";
import { DEFAULT_PROVIDER, EngineError, findGeminiKey, GEMINI } from "../src/engine/types";

const cfg = (apiKey: string) => ({ ...DEFAULT_PROVIDER, kind: "openai" as const, baseUrl: GEMINI.baseUrl, model: GEMINI.model, apiKey, useProxy: false, noThink: false });
const sse = (...items: unknown[]) =>
  new Response(items.map((x) => `data: ${JSON.stringify(x)}\r\n\r\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
const part = (text: string, extra = {}) => ({ candidates: [{ content: { parts: [{ text, ...extra }] } }] });

async function withFetch<T>(fn: (url: string, init: { headers: Record<string, string>; body?: string }) => Response, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: unknown, i?: unknown) => fn(String(u), i as never)) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

test("finds both key formats in pasted text", () => {
  const old = "AIza" + "x".repeat(35);
  const auth = "AQ." + "Ab8".repeat(16);
  assert.equal(findGeminiKey(`key: ${old}\n`), old);
  assert.equal(findGeminiKey(`  ${auth}  `), auth);
  assert.equal(findGeminiKey("AQ.short"), null);
  assert.equal(findGeminiKey("FAQ.this-is-just-a-long-piece-of-text-in-a-page"), null);
  assert.equal(findGeminiKey(null), null);
});

test("Gemini goes to Google's own route with x-goog-api-key, streams, and leaves room for thinking", async () => {
  const seen: string[] = [];
  const out = await withFetch(
    (url, init) => {
      assert.match(url, /\/v1beta\/models\/gemini-flash-latest:streamGenerateContent\?alt=sse$/);
      assert.equal(init.headers["x-goog-api-key"], "AQ.key1");
      assert.equal(init.headers.authorization, undefined);
      const body = JSON.parse(init.body!);
      assert.equal(body.systemInstruction.parts[0].text, "sys");
      assert.ok(body.generationConfig.maxOutputTokens >= 8192);
      return sse(part("planning", { thought: true }), part("Bon"), part("jour"));
    },
    () => makeChat(cfg("AQ.key1"))({ system: "sys", user: "u", maxTokens: 500, onText: (d) => seen.push(d) }),
  );
  assert.equal(out, "Bonjour");
  assert.deepEqual(seen, ["Bon", "jour"]);
});

test("a key refused on Google's route falls back to the compatible one, and stays there", async () => {
  const urls: string[] = [];
  await withFetch(
    (url) => {
      if (!url.includes("/models?")) urls.push(url);
      return url.includes("/openai/")
        ? sse({ choices: [{ delta: { content: "ok" } }] })
        : json(401, { error: { message: "API key not valid.", status: "UNAUTHENTICATED" } });
    },
    async () => {
      const chat = makeChat(cfg("AQ.key2"));
      assert.equal(await chat({ system: "", user: "", maxTokens: 10 }), "ok");
      assert.equal(await chat({ system: "", user: "", maxTokens: 10 }), "ok");
    },
  );
  assert.deepEqual(urls.map((u) => u.includes("/openai/")), [false, true, true]);
});

test("a wrong key is reported as a key problem", async () => {
  await withFetch(
    (url) => (url.includes("/openai/") ? json(400, { error: { message: "Invalid Auth key." } }) : json(401, { error: { message: "API key not valid." } })),
    () =>
      assert.rejects(makeChat(cfg("AQ.key3"))({ system: "", user: "", maxTokens: 10 }), (e: unknown) => e instanceof EngineError && e.code === "auth"),
  );
});

test("a blocked answer is a refusal, not an empty rewrite", async () => {
  await withFetch(
    () => sse({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }),
    () =>
      assert.rejects(makeChat(cfg("AQ.key4"))({ system: "", user: "", maxTokens: 10 }), (e: unknown) => e instanceof EngineError && e.code === "refusal"),
  );
});

test("rate limit: waits what Google asks for", async () => {
  await withFetch(
    () => json(429, { error: { message: "quota", details: [{ "@type": "x" }, { retryDelay: "32.4s" }] } }),
    () =>
      assert.rejects(
        makeChat(cfg("AQ.key5"))({ system: "", user: "", maxTokens: 10 }),
        (e: unknown) => e instanceof EngineError && e.code === "rate_limit" && e.retryAfter === 33,
      ),
  );
});

test("checkGeminiKey: ok, bad, and network trouble", async () => {
  assert.equal(await withFetch(() => json(200, { models: [] }), () => checkGeminiKey("k")), "ok");
  assert.equal(await withFetch(() => json(401, {}), () => checkGeminiKey("k")), "bad");
  assert.equal(await withFetch((u) => json(u.includes("/openai/") ? 200 : 401, {}), () => checkGeminiKey("k")), "ok");
  assert.equal(await withFetch(() => { throw new TypeError("offline"); }, () => checkGeminiKey("k")), "net");
});
