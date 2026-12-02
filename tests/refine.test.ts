import { test } from "node:test";
import assert from "node:assert/strict";
import { patient, refine, type Scored } from "../src/engine/pipeline";
import { DEFAULT_OPTIONS, DEFAULT_PROVIDER, EngineError, chunkConcurrency, GEMINI, type PipelineEvent } from "../src/engine/types";
import { buildRewriteSystem, MODE_GUIDES } from "../src/engine/prompts";

const brief = { lang: "en" as const, register: "academic", domain: "software", keep: [], terminology: [] };

test("thesis mode exists and reaches the system prompt", () => {
  assert.ok(MODE_GUIDES.thesis.includes("graduation report"));
  const sys = buildRewriteSystem({ ...DEFAULT_OPTIONS, mode: "thesis" }, brief);
  assert.ok(sys.includes("PFE"));
  assert.ok(sys.includes("AI detectors"));
});

test("chunk concurrency: cloud models in parallel, local one at a time", () => {
  assert.equal(chunkConcurrency({ kind: "anthropic", baseUrl: "" }), 3);
  assert.equal(chunkConcurrency({ kind: "openai", baseUrl: GEMINI.baseUrl }), 2);
  assert.equal(chunkConcurrency({ kind: "openai", baseUrl: "http://127.0.0.1:11434/v1" }), 1);
});

test("patient chat waits out a rate limit and retries", async () => {
  let calls = 0;
  const waits: number[] = [];
  let limited = false;
  const chat = patient(
    async () => {
      calls++;
      if (calls === 1) throw new EngineError("rate_limit", "slow down", 0.001);
      return "ok";
    },
    { onWait: (s) => waits.push(s), onLimit: () => (limited = true) },
  );
  // the minimum wait is 5 s; shorten it for the test by faking timers is overkill — just check the bookkeeping
  const t0 = Date.now();
  const p = chat({ system: "", user: "", maxTokens: 10 });
  // let the first failure happen, then resolve quickly by racing a timeout guard
  const r = await Promise.race([p, new Promise<string>((res) => setTimeout(() => res("timeout"), 5600))]);
  assert.equal(r, "ok");
  assert.equal(calls, 2);
  assert.equal(limited, true);
  assert.deepEqual(waits, [5]);
  assert.ok(Date.now() - t0 >= 4900);
});

test("patient chat does not retry a bad key", async () => {
  let calls = 0;
  const chat = patient(async () => {
    calls++;
    throw new EngineError("auth", "bad key");
  });
  await assert.rejects(chat({ system: "", user: "", maxTokens: 10 }), /bad key/);
  assert.equal(calls, 1);
});

test("refine rewrites only flagged prose paragraphs and keeps their facts", async () => {
  const p1 = "Moreover, the system leverages a robust pipeline that processes 1200 requests per second in our tests.";
  const p2 = "# Results";
  const p3 = "We measured latency on two phones and the slower one stayed under 80 ms most of the time.";
  const text = [p1, p2, p3].join("\n\n");
  const prompts: string[] = [];
  const chat = async (req: { user: string }) => {
    prompts.push(req.user);
    return "In our tests the pipeline handled 1200 requests per second, which was more than we needed for the demo.";
  };
  let scored = 0;
  const scorer = async (t: string): Promise<Scored> => {
    scored++;
    return scored === 1
      ? { score: 55, sentences: [{ text: p1, score: 88, reason: "stock connector" }, { text: p3, score: 12 }] }
      : { score: 10, sentences: [] };
  };
  const events: PipelineEvent[] = [];
  const out = await refine({
    text,
    options: { ...DEFAULT_OPTIONS, target: 15, refineRounds: 2 },
    brief,
    provider: { ...DEFAULT_PROVIDER, apiKey: "x" },
    chat,
    scorer,
    emit: (e) => events.push(e),
    limit: () => 2,
  });
  const blocks = out.split("\n\n");
  assert.equal(blocks.length, 3);
  assert.ok(blocks[0].startsWith("In our tests"), "flagged paragraph rewritten");
  assert.equal(blocks[1], p2, "heading untouched");
  assert.equal(blocks[2], p3, "unflagged paragraph untouched");
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes("stock connector"));
  assert.equal(scored, 2, "stops once the score is under the target");
  assert.ok(events.some((e) => e.stage === "refining" && e.score === 55));
});

test("refine rejects a rewrite that loses a number", async () => {
  const p1 = "Furthermore, it is important to note that the model reached 93.4% accuracy on the test set we built.";
  const chat = async () => "The model did really well on the test set that we built for this project, better than expected.";
  const scorer = async (): Promise<Scored> => ({ score: 70, sentences: [{ text: p1, score: 90 }] });
  const out = await refine({
    text: p1,
    options: { ...DEFAULT_OPTIONS, target: 15, refineRounds: 1 },
    brief,
    provider: { ...DEFAULT_PROVIDER, apiKey: "x" },
    chat,
    scorer,
    emit: () => {},
    limit: () => 1,
  });
  assert.equal(out, p1);
});
