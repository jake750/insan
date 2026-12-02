import { test } from "node:test";
import assert from "node:assert/strict";
import { copiedShare, keepHeadings, runPipeline } from "../src/engine/pipeline";
import { DEFAULT_OPTIONS, DEFAULT_PROVIDER } from "../src/engine/types";

const SRC = "# Introduction générale\n\nPremier paragraphe du texte.\n\nDeuxième paragraphe.\n\n# Architecture\n\nTroisième paragraphe.\n\n# Références";

test("keepHeadings puts dropped headings back where they were", () => {
  const out = keepHeadings(SRC, "Un.\n\nDeux.\n\nTrois.", false);
  assert.equal(out, "# Introduction générale\n\nUn.\n\nDeux.\n\n# Architecture\n\nTrois.\n\n# Références");
});

test("keepHeadings repairs a heading that lost its # or its blank line", () => {
  const out = keepHeadings(SRC, "**Introduction générale**\n\nUn.\n\nDeux.\n\n# Architecture\nTrois.", false);
  assert.equal(out, "# Introduction générale\n\nUn.\n\nDeux.\n\n# Architecture\n\nTrois.\n\n# Références");
});

test("keepHeadings: reworded headings stay in normal modes and are undone when exact", () => {
  const reworded = "# Entrée en matière\n\nUn.\n\nDeux.\n\n# Conception\n\nTrois.\n\n# Sources";
  assert.equal(keepHeadings(SRC, reworded, false), reworded);
  assert.match(keepHeadings(SRC, reworded, true), /^# Introduction générale\n\nUn\.[\s\S]*# Architecture[\s\S]*# Références$/);
});

test("keepHeadings leaves the text alone when paragraphs don't match", () => {
  const merged = "Un deux.\n\nTrois.";
  assert.equal(keepHeadings(SRC, merged, true), merged);
});

const LONG =
  "The system handles orders from three different warehouses every single day. It was built because the manual process produced too many errors. Each order is checked twice before the team ships it to the customer.";

test("copiedShare: 1 for an echo, 0 for a rewrite", () => {
  assert.equal(copiedShare(LONG, LONG), 1);
  assert.equal(copiedShare(LONG, "Orders come in daily from three warehouses, and we check each one twice."), 0);
});

test("the pipeline asks again when the model copies the source, and keeps the rewrite", async () => {
  const real = globalThis.fetch;
  const rewrite = "Orders reach us daily from three warehouses. By hand we made too many mistakes, so we built this. Nothing ships before two checks.";
  let calls = 0;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    calls++;
    const body = String(init?.body ?? "");
    const text = body.includes("your last reply repeated the source") ? rewrite : LONG;
    const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
    return new Response(chunk, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const r = await runPipeline({
      input: LONG,
      options: { ...DEFAULT_OPTIONS, verify: false, polish: false, target: 0 },
      provider: { ...DEFAULT_PROVIDER, kind: "openai", baseUrl: "http://127.0.0.1:11434/v1", model: "x" },
    });
    assert.equal(r.output, rewrite);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = real;
  }
});
