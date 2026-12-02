// A whole graduation report on one free Gemini key: a pretend Google with the real shape of limits (per model, per day).
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { forgetLimits, listModels, pick, rest, secondsToReset, tiers } from "../src/engine/gemini-models";
import { refine, runPipeline, type ChunkCache, type Scored } from "../src/engine/pipeline";
import { makeChat } from "../src/engine/providers";
import { judge } from "../src/detection/judge";
import { wordCount } from "../src/engine/text";
import { DEFAULT_OPTIONS, DEFAULT_PROVIDER, EngineError, GEMINI, type PipelineEvent } from "../src/engine/types";

beforeEach(() => forgetLimits());

const provider = (model: string = GEMINI.model) => ({ ...DEFAULT_PROVIDER, kind: "openai" as const, baseUrl: GEMINI.baseUrl, model, apiKey: "AQ.free-key", useProxy: false, noThink: false });
const json = (status: number, x: unknown) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
const say = (text: string) =>
  new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`, { status: 200, headers: { "content-type": "text/event-stream" } });

const limitBody = (model: string, quotaId: string, retryDelay: string) => ({
  error: {
    code: 429,
    message: "You exceeded your current quota.",
    status: "RESOURCE_EXHAUSTED",
    details: [
      { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId, quotaDimensions: { location: "global", model }, quotaValue: "20" }] },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay },
    ],
  },
});
const DAY = "GenerateRequestsPerDayPerProjectPerModel-FreeTier";

/** Google, pretended: each model has its own number of requests a day. */
class Google {
  used: Record<string, number> = {};
  refused = 0;
  constructor(
    public perDay: Record<string, number>,
    public answer: (system: string, user: string, model: string) => string | Response,
    public alias = "gemini-3.8-flash",
  ) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: unknown, i?: RequestInit) => {
      const url = String(u);
      if (/\/models\?/.test(url))
        return json(200, { models: [...Object.keys(this.perDay), "gemini-flash-latest", "gemini-3.1-pro-preview", "gemini-3.8-flash-image", "gemini-3.8-flash-preview-tts", "embedding-001"].map((m) => ({ name: `models/${m}`, supportedGenerationMethods: [/embed/.test(m) ? "embedContent" : "generateContent"] })) });
      const asked = /models\/([^:]+):/.exec(url)![1];
      const model = asked === "gemini-flash-latest" ? this.alias : asked;
      if (!(model in this.perDay)) return json(404, { error: { code: 404, message: `models/${model} is not found`, status: "NOT_FOUND" } });
      if ((this.used[model] ?? 0) >= this.perDay[model]) {
        this.refused++;
        return json(429, limitBody(model, DAY, "53164s"));
      }
      this.used[model] = (this.used[model] ?? 0) + 1;
      const body = JSON.parse(String(i!.body));
      const r = this.answer(body.systemInstruction.parts[0].text, body.contents[0].parts[0].text, model);
      return typeof r === "string" ? say(r) : r;
    }) as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = real;
    }
  }
}

const FREE = { "gemini-3.8-flash": 20, "gemini-3.6-flash": 20, "gemini-3-flash-preview": 20, "gemini-3.5-flash-lite": 500, "gemini-3.1-flash-lite": 500 };

/** A 13,000-word French report: headings and paragraphs of different lengths, a number in each. */
function report(words = 13_019): string {
  const bank = "nous avons choisi cette architecture parce que le capteur envoie ses mesures au serveur chaque seconde et que la base garde un historique complet pour les agents de terrain qui consultent la carte depuis leur téléphone".split(" ");
  const out: string[] = [];
  let n = 0;
  for (let p = 0; n < words; p++) {
    if (p % 6 === 0) {
      out.push(`## ${p / 6 + 1} Partie ${p}`);
      n += 4;
    }
    const size = 45 + ((p * 37) % 70);
    const w = Array.from({ length: size }, (_, k) => bank[(p * 7 + k * 3) % bank.length]);
    w[5] = `${1000 + p}`;
    out.push(`En effet, ${w.slice(0, size / 2).join(" ")}. De plus, ${w.slice(size / 2).join(" ")}.`);
    n += size + 4;
  }
  return out.join("\n\n");
}
const backwards = (p: string) => (/^\s*#/.test(p) ? p : `${p.replace(/En effet,|De plus,|\./g, "").trim().split(/\s+/).reverse().join(" ")}.`);

/** What the model would answer, by task. */
function writer(system: string, user: string): string {
  if (/"sentences": \[/.test(system)) {
    const n = (user.match(/^\d+\. /gm) ?? []).length;
    return JSON.stringify({ overall: 40, sentences: Array.from({ length: n }, (_, i) => ({ i: i + 1, score: i % 3 ? 10 : 80, reason: "générique" })) });
  }
  if (/<p id="1">/.test(system)) return [...user.matchAll(/<item id="(\d+)">[\s\S]*?<paragraph>\n([\s\S]*?)\n<\/paragraph>/g)].map((m) => `<p id="${m[1]}">${backwards(m[2])}</p>`).join("\n");
  if (/<paragraph>/.test(user)) return backwards(/<paragraph>\n([\s\S]*?)\n<\/paragraph>/.exec(user)![1]);
  if (/<issues>/.test(user)) return /<rewrite>\n([\s\S]*?)\n<\/rewrite>/.exec(user)![1];
  if (/<rewrite>/.test(user)) return '{"issues":[{"kind":"lost","detail":"un détail"}]}';
  const src = /<source>\n?([\s\S]*?)\n?<\/source>/.exec(user);
  if (src) return src[1].split(/\n\n+/).map(backwards).join("\n\n");
  if (/register/.test(system)) return '{"register":"académique","domain":"IoT","keep":[],"terminology":[]}';
  return user.replace(/<\/?[a-z_]+>/g, "").trim();
}

test("a 13,000-word report with the score pass fits in one free key's day", async () => {
  const input = report();
  assert.ok(wordCount(input) >= 13_000);
  const g = new Google({ ...FREE }, writer);
  const p = provider();
  const scorer = async (text: string, signal?: AbortSignal): Promise<Scored> => judge(text.split(/(?<=\.)\s+/), p, signal, "fr");
  const r = await g.run(() => runPipeline({ input, options: { ...DEFAULT_OPTIONS, mode: "thesis", target: 15, refineRounds: 2 }, provider: p, scorer }));
  assert.equal(r.output.split("\n\n").length, input.split("\n\n").length, "every paragraph is there");
  const flash = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview"].reduce((a, m) => a + (g.used[m] ?? 0), 0);
  const lite = Object.values(g.used).reduce((a, b) => a + b, 0) - flash;
  assert.ok(flash <= 60, `writing calls: ${flash}`);
  assert.ok(lite <= 150, `helper calls: ${lite} of 1000`);
  assert.ok(r.chunks.length >= 14);
  if (process.env.SHOW) console.log(g.used, { flash, lite, refused: g.refused });
});

test("the checks never use up the writing models", async () => {
  const g = new Google({ ...FREE }, writer);
  await g.run(() => runPipeline({ input: report(2500), options: { ...DEFAULT_OPTIONS, target: 0 }, provider: provider() }));
  const flash = (g.used["gemini-3.8-flash"] ?? 0) + (g.used["gemini-3.6-flash"] ?? 0);
  assert.equal(flash, 3, "one writing call per part");
  assert.ok((g.used["gemini-3.5-flash-lite"] ?? 0) >= 3);
});

test("a used-up model is left for the next one, once, and the user is told", async () => {
  const g = new Google({ ...FREE, "gemini-3.8-flash": 2 }, writer);
  const events: PipelineEvent[] = [];
  const r = await g.run(() => runPipeline({ input: report(5000), options: { ...DEFAULT_OPTIONS, target: 0, verify: false, polish: false }, provider: provider(), onEvent: (e) => events.push(e) }));
  assert.ok(r.chunks.length >= 5);
  assert.equal(g.used["gemini-3.8-flash"], 2);
  assert.ok(g.used["gemini-3.6-flash"] >= 3);
  assert.ok(g.refused <= 2, `asked a used-up model ${g.refused} times`); // at most once per part running at that moment
  assert.deepEqual([...new Set(events.map((e) => e.model).filter(Boolean))], ["gemini-3.6-flash"]);
});

test("everything used up: the run ends at once, finished parts stay, and the next day only the rest is asked for", async () => {
  const input = report(6000);
  const options = { ...DEFAULT_OPTIONS, target: 15, verify: false, polish: false };
  const cache: ChunkCache = new Map();
  const g = new Google({ "gemini-3.8-flash": 4, "gemini-3.5-flash-lite": 1 }, writer);
  const t0 = Date.now();
  const e = await g.run(() => runPipeline({ input, options, provider: provider(), cache })).then(
    () => null,
    (x) => x as EngineError,
  );
  assert.ok(e instanceof EngineError);
  assert.equal(e.code, "quota");
  assert.ok(e.retryAfter! > 53_000 && e.retryAfter! <= 53_164, String(e.retryAfter));
  assert.ok(Date.now() - t0 < 4000, "no pointless waiting");
  const kept = cache.size;
  assert.equal(kept, 4, "the four parts that were written are kept");

  forgetLimits(); // tomorrow
  const next = new Google({ ...FREE }, writer);
  const r = await next.run(() => runPipeline({ input, options: { ...options, target: 0 }, provider: provider("gemini-3.6-flash"), cache }));
  assert.equal(next.used["gemini-3.6-flash"], r.chunks.length - kept);
});

test("a limit in the middle of the score pass keeps the text", async () => {
  const p1 = "Moreover, the system leverages a robust pipeline that processes 1200 requests per second in our tests.";
  let calls = 0;
  const out = await refine({
    text: Array.from({ length: 30 }, () => p1).join("\n\n"),
    options: { ...DEFAULT_OPTIONS, target: 15, refineRounds: 3 },
    brief: { lang: "en", register: "", domain: "", keep: [], terminology: [] },
    provider: provider(),
    chat: async () => {
      calls++;
      throw new EngineError("quota", "used up", 5000);
    },
    scorer: async () => ({ score: 80, sentences: [{ text: p1, score: 90 }] }),
    emit: () => {},
    limit: () => 1,
  });
  assert.equal(calls, 1, "one refusal is enough");
  assert.equal(out.split("\n\n").length, 30);
});

test("the score pass sends several paragraphs per call and puts each one back in its place", async () => {
  const paras = Array.from({ length: 12 }, (_, i) => `Moreover, the module number ${100 + i} leverages a robust pipeline that handles the requests of our users.`);
  const users: string[] = [];
  const out = await refine({
    text: paras.join("\n\n"),
    options: { ...DEFAULT_OPTIONS, target: 15, refineRounds: 1 },
    brief: { lang: "en", register: "", domain: "", keep: [], terminology: [] },
    provider: provider(),
    chat: async ({ user }) => {
      users.push(user);
      const items = [...user.matchAll(/<item id="(\d+)">[\s\S]*?<paragraph>\nMoreover, the module number (\d+)[\s\S]*?<\/item>/g)];
      // the reply leaves one paragraph out: that one must stay as it was
      return items.filter((m) => m[2] !== "107").map((m) => `<p id="${m[1]}">Our users send their requests to module number ${m[2]}, and a single pipeline takes care of them.</p>`).reverse().join("\n");
    },
    scorer: async () => ({ score: 80, sentences: paras.map((text) => ({ text, score: 90 })) }),
    emit: () => {},
    limit: () => 2,
  });
  assert.equal(users.length, 3, "12 paragraphs in 3 calls");
  const blocks = out.split("\n\n");
  assert.equal(blocks.length, 12);
  blocks.forEach((b, i) => assert.ok(b.startsWith(i === 7 ? "Moreover" : "Our users") && b.includes(String(100 + i)), `${i}: ${b}`));
});

test("which model writes and which one checks", () => {
  const listed = ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  assert.deepEqual(tiers("gemini-flash-latest", listed, "write"), [["gemini-flash-latest", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview"], ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]]);
  assert.deepEqual(tiers("gemini-flash-latest", listed, "check")[0], ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
  assert.deepEqual(tiers("gemini-3.1-pro-preview", listed, "check")[0], ["gemini-3.1-pro-preview"], "a model picked on purpose does everything");
  assert.deepEqual(tiers("gemini-3.5-flash-lite", listed, "write")[0][0], "gemini-3.5-flash-lite");
});

test("only free text families are ever used as a fallback", async () => {
  const g = new Google({ ...FREE }, writer);
  const ids = await g.run(() => listModels("k"));
  assert.deepEqual(ids.sort(), Object.keys(FREE).sort());
});

test("a busy minute: another Flash model first, a short wait before a lighter one", () => {
  const listed = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  const now = 1_000_000;
  rest("k", "gemini-flash-latest", "minute", 30, now);
  assert.deepEqual(pick("k", "gemini-flash-latest", listed, "write", now), { model: "gemini-3.8-flash", instead: undefined });
  rest("k", "gemini-3.8-flash", "minute", 12, now);
  rest("k", "gemini-3.6-flash", "minute", 20, now);
  assert.deepEqual(pick("k", "gemini-flash-latest", listed, "write", now), { wait: 12 });
  for (const m of ["gemini-flash-latest", "gemini-3.8-flash", "gemini-3.6-flash"]) rest("k", m, "day", 9000, now);
  assert.deepEqual(pick("k", "gemini-flash-latest", listed, "write", now), { model: "gemini-3.5-flash-lite", instead: "gemini-flash-latest" });
  rest("k", "gemini-3.5-flash-lite", "day", 8000, now);
  assert.deepEqual(pick("k", "gemini-flash-latest", listed, "write", now), { used: true, resetIn: 8000 });
  assert.ok("model" in pick("k", "gemini-flash-latest", listed, "write", now + 8001 * 1000), "the limit renewed");
  assert.ok("model" in pick("other key", "gemini-flash-latest", listed, "write", now), "limits belong to a key");
});

test("an overloaded model is replaced, and a late limit doesn't undo a daily one", async () => {
  let n = 0;
  const g = new Google({ ...FREE }, (_s, _u, model) => (model === "gemini-3.8-flash" && n++ < 5 ? json(503, { error: { code: 503, message: "overloaded" } }) : "ok"));
  assert.equal(await g.run(() => makeChat(provider())({ system: "", user: "", maxTokens: 10 })), "ok");
  assert.equal(g.used["gemini-3.6-flash"], 1);
  rest("k", "m", "day", 9000, 0);
  rest("k", "m", "minute", 5, 0);
  assert.ok("used" in pick("k", "m", [], "write", 10_000));
});

test("daily and per-minute limits are told apart, whatever wait Google names", async () => {
  const chat = (id: string, delay: string) =>
    new Google({ only: 9 }, () => json(429, limitBody("only", id, delay)), "only").run(() => makeChat(provider("only"))({ system: "", user: "", maxTokens: 10 })).catch((e) => e as EngineError);
  const day = (await chat(DAY, "34s")) as EngineError;
  assert.equal(day.code, "quota");
  assert.ok(day.retryAfter! > 60, "renews at midnight in California, not in 34 s");
  forgetLimits();
  const long = (await chat("Something", "53164s")) as EngineError;
  assert.equal(long.code, "quota");
  forgetLimits();
  const minute = (await chat("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "21s")) as EngineError;
  assert.equal(minute.code, "rate_limit");
  assert.equal(minute.retryAfter, 21);
});

test("a model that doesn't exist: replaced in a run, reported by the Test button", async () => {
  const g = new Google({ ...FREE }, () => "ok");
  assert.equal(await g.run(() => makeChat(provider("gemini-9.9-flash"))({ system: "", user: "", maxTokens: 10 })), "ok");
  forgetLimits();
  await assert.rejects(
    g.run(() => makeChat(provider("gemini-9.9-flash"), { strict: true })({ system: "", user: "", maxTokens: 10 })),
    (e: unknown) => e instanceof EngineError && e.code === "bad_request",
  );
});

test("an error in the middle of a stream starts the part again instead of cutting it short", async () => {
  let n = 0;
  const g = new Google({ ...FREE }, () =>
    n++
      ? "whole answer"
      : new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "half" }] } }] })}\n\ndata: ${JSON.stringify({ error: { code: 503, message: "overloaded" } })}\n\n`, { status: 200 }),
  );
  let shown = "";
  const out = await g.run(() => makeChat(provider())({ system: "", user: "", maxTokens: 10, onText: (d) => (shown += d), reset: () => (shown = "") }));
  assert.equal(out, "whole answer");
  assert.equal(shown, "whole answer");
});

test("the daily limit renews at midnight in California", () => {
  assert.equal(secondsToReset(Date.parse("2026-12-02T17:13:56Z")), 53_164); // the wait a real key was given
  assert.equal(secondsToReset(Date.parse("2026-07-01T06:59:00Z")), 60);
});
