// The multi-pass pipeline: analyse → rewrite (chunked, streamed) → verify → repair.
import {
  ANALYZE_SYSTEM,
  POLISH_SYSTEM,
  buildPolishUser,
  REPAIR_SYSTEM,
  VERIFY_SYSTEM,
  buildAlternativesSystem,
  buildAlternativesUser,
  buildAnalyzeUser,
  buildRepairUser,
  buildRewriteSystem,
  buildRewriteUser,
  buildRefineManyUser,
  buildRefineUser,
  buildVerifyUser,
  COPIED_NOTE,
  REFINE_MANY_TASK,
  REFINE_TASK,
} from "./prompts";
import { makeChat, parseJsonReply, stripThinking, type Chat, type ChatRequest } from "./providers";
import { styleIssues } from "./style";
import { chunkBlocks, detectLang, missingItems, mustKeep, protect, splitBlocks, unprotect, wordCount } from "./text";
import {
  EngineError,
  type ChunkResult,
  type DocBrief,
  type Lang,
  type PipelineEvent,
  chunkConcurrency,
  chunkWords,
  isGemini,
  type ProviderConfig,
  type RewriteOptions,
  type VerifyIssue,
} from "./types";

export interface PipelineResult {
  output: string;
  brief: DocBrief;
  chunks: ChunkResult[];
}

/** What a detector says about a text: overall score and per-sentence scores (0–100). */
export interface Scored {
  score: number;
  sentences: { text: string; score: number; reason?: string }[];
}
export type Scorer = (text: string, signal?: AbortSignal) => Promise<Scored>;

/** Finished chunks of earlier runs, so "Continue" after a failure resumes instead of starting over. */
export type ChunkCache = Map<string, FinishedChunk>;
export interface FinishedChunk {
  rewritten: string;
  result: ChunkResult;
}

/** Errors no helper call may swallow: the user stopped, or the key is bad. */
const fatal = (e: unknown) => e instanceof EngineError && (e.code === "aborted" || e.code === "auth");

interface RunArgs {
  input: string;
  options: RewriteOptions;
  provider: ProviderConfig;
  signal?: AbortSignal;
  onEvent?: (e: PipelineEvent) => void;
  cache?: ChunkCache;
  /** scores the finished text for the refine pass (options.target); omitted = no refine pass */
  scorer?: Scorer;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const id = setTimeout(res, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(id);
      rej(new EngineError("aborted", "Stopped."));
    }, { once: true });
  });

/**
 * A chat that waits out rate limits and brief outages instead of failing a 40-page report at page 31.
 * Rate limit: wait what the provider asks (5–65 s), up to 8 times. Overloaded/network: back off 3, 6, 12 s.
 * A daily limit ("quota") is not worth waiting for here: it ends the run, and what is finished is kept.
 */
export function patient(chat: Chat, opts: { signal?: AbortSignal; onWait?: (sec: number) => void; onLimit?: () => void } = {}) {
  return async (req: ChatRequest): Promise<string> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await chat(req);
      } catch (e) {
        if (!(e instanceof EngineError) || opts.signal?.aborted) throw e;
        const max = e.code === "rate_limit" ? 8 : e.code === "overloaded" ? 3 : e.code === "network" ? 2 : 0;
        if (attempt >= max) throw e;
        if (e.code === "rate_limit") opts.onLimit?.();
        const wait = e.code === "rate_limit" ? Math.min(65, Math.max(5, e.retryAfter ?? 20)) : 3 * 2 ** attempt;
        opts.onWait?.(wait);
        await sleep(wait * 1000, opts.signal);
        req.reset?.();
      }
    }
  };
}

const LENGTH_FACTOR: Partial<Record<RewriteOptions["mode"], number>> = { expand: 2, storytelling: 1.5, creative: 1.3, conversational: 1.2, shorten: 0.8 };

function tokenBudget(words: number, provider: ProviderConfig, mode: RewriteOptions["mode"]): number {
  const est = Math.ceil(words * 2.6 * (LENGTH_FACTOR[mode] ?? 1.15)) + 400;
  // Claude models think adaptively and thinking counts toward max_tokens, so leave headroom.
  return provider.kind === "anthropic" ? Math.min(64000, Math.max(16000, est * 3)) : Math.max(1200, est);
}

/** Clean model chatter that sometimes wraps the rewrite. */
function cleanRewrite(s: string): string {
  let t = stripThinking(s).trim();
  t = t.replace(/^<\/?(source|rewrite|output)>\s*/i, "").replace(/\s*<\/(source|rewrite|output)>$/i, "");
  t = t.replace(/^(here is|here's|voici|إليك)[^\n]{0,80}:\s*\n+/i, "");
  return t.trim();
}

const HEADING = /^\s*#{1,6}\s[^\n]*$/;
const bare = (b: string) => b.replace(/[#*_:]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Headings are structure: models sometimes drop them, lose the "#" or reword them. When the paragraphs
 * still match one to one, the source's own headings are put back in place (`exact` also undoes rewording).
 */
export function keepHeadings(source: string, rewritten: string, exact: boolean): string {
  const src = splitBlocks(source);
  const heads = src.filter((b) => HEADING.test(b));
  if (!heads.length || src.some((b) => /^\s*#{1,6}\s/.test(b) && b.trim().includes("\n"))) return rewritten;
  const names = new Set(heads.map(bare));
  const out = splitBlocks(rewritten.replace(/^([ \t]*#{1,6}[ \t][^\n]*)\n(?!\s*\n)/gm, "$1\n\n"));
  const isHead = (b: string) => HEADING.test(b) || names.has(bare(b));
  if (!exact && out.filter((b) => HEADING.test(b)).length === heads.length) return rewritten;
  const prose = out.filter((b) => !isHead(b));
  if (prose.length !== src.length - heads.length) return rewritten; // can't tell where they belong
  let k = 0;
  return src.map((b) => (HEADING.test(b) ? b : prose[k++])).join("\n\n");
}

/** Share of the source's words that sit in sentences copied over unchanged (headings and short lines don't count). */
export function copiedShare(source: string, rewritten: string): number {
  const norm = (x: string) => x.replace(/\s+/g, " ").trim().toLowerCase();
  const out = norm(rewritten);
  let total = 0;
  let same = 0;
  for (const b of splitBlocks(source)) {
    if (!isProse(b)) continue;
    for (const st of b.split(/(?<=[.!?؟…])\s+/)) {
      const n = wordCount(st);
      if (n < 6) continue;
      total += n;
      if (out.includes(norm(st))) same += n;
    }
  }
  return total >= 25 ? same / total : 0;
}

/** Keep a polished chunk only if it kept every placeholder and paragraph, did not shrink or balloon, and has fewer tells. */
export function acceptPolish(before: string, after: string, placeholders: string[], beforeWeight: number, lang: Lang, map: Map<string, string>, keepParagraphs = true): boolean {
  if (placeholders.some((p) => !after.includes(p))) return false;
  if (keepParagraphs && splitBlocks(after).length !== splitBlocks(before).length) return false;
  const ratio = wordCount(after) / Math.max(1, wordCount(before));
  if (ratio < 0.75 || ratio > 1.35) return false;
  return styleIssues(unprotect(after, map), lang).weight < beforeWeight;
}

async function analyze(chat: Chat, text: string, signal?: AbortSignal): Promise<Partial<DocBrief> | null> {
  const sample = text.split(/\s+/).slice(0, 2500).join(" ");
  try {
    const raw = await chat({ system: ANALYZE_SYSTEM, user: buildAnalyzeUser(sample), maxTokens: 6000, signal, role: "check" });
    return parseJsonReply<Partial<DocBrief>>(raw);
  } catch (e) {
    if (e instanceof EngineError && e.code !== "bad_request" && e.code !== "unknown") throw e;
    return null; // analysis is best-effort
  }
}

export async function runPipeline({ input, options, provider, signal: outer, onEvent, cache, scorer }: RunArgs): Promise<PipelineResult> {
  // one controller for the whole run: a failed chunk stops the chunks running beside it
  const ctl = new AbortController();
  const signal = ctl.signal;
  if (outer?.aborted) ctl.abort();
  outer?.addEventListener("abort", () => ctl.abort(), { once: true });

  let limit = chunkConcurrency(provider);
  const emit = (e: PipelineEvent) => onEvent?.(e);
  const chat = patient(makeChat(provider, { onModel: (model) => emit({ stage: "rewriting", model }) }), {
    signal,
    onWait: (sec) => emit({ stage: "rewriting", waitSec: sec }),
    onLimit: () => (limit = 1), // the provider is saturated: one chunk at a time from now on
  });
  const lang = detectLang(input);
  const prot = protect(input, options.locked);
  const totalWords = wordCount(input);

  // 1 — Analyse
  let brief: DocBrief = { lang, register: "as in source", domain: "general", keep: [], terminology: [] };
  if (totalWords >= 60) {
    emit({ stage: "analyzing" });
    const a = await analyze(chat, prot.text, signal);
    if (a) {
      brief = {
        lang,
        register: String(a.register ?? brief.register).slice(0, 80),
        domain: String(a.domain ?? brief.domain).slice(0, 80),
        // only keep items that really occur in the source, so a hallucinated list can't distort the rewrite
        keep: (Array.isArray(a.keep) ? a.keep : []).map(String).filter((k) => k.length > 1 && input.includes(k)).slice(0, 40),
        terminology: (Array.isArray(a.terminology) ? a.terminology : []).map(String).slice(0, 10),
      };
    }
  }

  // 2 — Chunk
  const maxWords = chunkWords(provider);
  const chunks = chunkBlocks(splitBlocks(prot.text), maxWords).map((c) => c.join("\n\n"));
  const system = buildRewriteSystem(options, brief);
  // not the provider (a run may be finished with another one) and not the target (it only shapes the refine pass)
  const { target: _t, refineRounds: _r, ...shaping } = options;
  const cacheKey = (chunk: string) => `${JSON.stringify(shaping)}|${chunk}`;
  const final: (string | null)[] = chunks.map(() => null);
  const partial: string[] = chunks.map(() => "");
  const results: (ChunkResult | null)[] = chunks.map(() => null);
  let finished = 0;

  // the live text: finished chunks plus whatever is being written, in document order (throttled: long reports)
  const show = () => unprotect(chunks.map((_, i) => final[i] ?? partial[i]).filter(Boolean).join("\n\n"), prot.map);
  let lastShow = 0;
  const live = (stage: PipelineEvent["stage"], i: number, force = false, extra: Partial<PipelineEvent> = {}) => {
    const now = Date.now();
    if (!force && now - lastShow < 90) return;
    lastShow = now;
    emit({ stage, chunk: i, totalChunks: chunks.length, done: finished, text: show(), ...extra });
  };
  emit({ stage: "rewriting", brief, chunk: 0, totalChunks: chunks.length, done: 0 });

  const runChunk = async (i: number) => {
    const chunk = chunks[i];
    const cached = cache?.get(cacheKey(chunk));
    if (cached) {
      final[i] = cached.rewritten;
      results[i] = { ...cached.result, index: i };
      return;
    }
    const placeholders = [...chunk.matchAll(/⟦P\d+⟧/g)].map((m) => m[0]);
    // a chunk that is only protected material (e.g. a code block) is copied through untouched
    if (!/\p{L}{2,}/u.test(chunk.replace(/⟦P\d+⟧/g, ""))) {
      final[i] = chunk;
      results[i] = { index: i, original: unprotect(chunk, prot.map), rewritten: unprotect(chunk, prot.map), issues: [], repaired: false };
      return;
    }
    // continuity: the rewritten tail of the previous chunk when it is ready, otherwise the source's own tail
    const prevDone = i > 0 ? final[i - 1] : null;
    const previous = i === 0 ? "" : (prevDone ?? chunks[i - 1]).split(/\n\n/).slice(-2).join("\n\n");
    live("rewriting", i, true);

    const tidy = (x: string) => {
      const t = cleanRewrite(x);
      return options.keepFormatting && t ? keepHeadings(chunk, t, options.mode === "thesis") : t;
    };
    const ask = async (note = "") =>
      tidy(
        await chat({
          system,
          user: buildRewriteUser(chunk, previous, i > 0, i > 0 && !prevDone) + note,
          maxTokens: tokenBudget(wordCount(chunk), provider, options.mode),
          signal,
          reset: () => (partial[i] = ""),
          onText: (d) => {
            partial[i] += d;
            live("rewriting", i);
          },
        }),
      );
    let rewritten = await ask();
    // some models hand the text back as it was: say so once and ask again, keep whichever copied less
    if (rewritten && options.intensity >= 2) {
      const copied = copiedShare(chunk, rewritten);
      if (copied >= 0.6) {
        partial[i] = "";
        const again = await ask("\n\n" + COPIED_NOTE);
        if (again && placeholders.every((p) => again.includes(p)) && copiedShare(chunk, again) < copied) rewritten = again;
      }
    }
    partial[i] = rewritten;
    if (!rewritten) throw new EngineError("unknown", "The model returned an empty response.");

    // 3 — Verify (local checks always; LLM check when enabled)
    const origPlain = unprotect(chunk, prot.map);
    const keepItems = mustKeep(origPlain, [...brief.keep, ...options.locked]).map((s) => s);
    const localMissing = () =>
      missingItems(unprotect(rewritten, prot.map), keepItems, []).concat(placeholders.filter((p) => !rewritten.includes(p)).map((p) => prot.map.get(p) ?? p));
    // structural check: one output paragraph per source paragraph when formatting is kept
    const paraIssue = (): VerifyIssue[] => {
      if (!options.keepFormatting) return [];
      const want = splitBlocks(chunk).length;
      const got = splitBlocks(rewritten).length;
      return want === got ? [] : [{ kind: "lost", detail: `The source has ${want} paragraphs but the rewrite has ${got}. Keep exactly one paragraph per source paragraph, in order, and keep each paragraph's content in it.` }];
    };
    let issues: VerifyIssue[] = [
      ...localMissing().map((m) => ({ kind: "protected" as const, detail: `"${m.slice(0, 80)}" must appear unchanged` })),
      ...paraIssue(),
    ];

    if (options.verify) {
      live("verifying", i, true);
      const v = await chat({
        system: VERIFY_SYSTEM,
        user: buildVerifyUser(origPlain, unprotect(rewritten, prot.map), keepItems),
        maxTokens: provider.kind === "anthropic" ? 12000 : 1500,
        signal,
        role: "check",
      }).catch((e) => {
        if (fatal(e)) throw e;
        return "";
      });
      const parsed = parseJsonReply<{ issues?: VerifyIssue[] }>(v);
      const llmIssues = (parsed?.issues ?? []).filter((x) => x && x.detail && ["added", "lost", "changed", "protected"].includes(x.kind));
      issues = [...issues, ...llmIssues];
    }

    let repaired = false;
    let repairs: VerifyIssue[] = [];
    if (issues.length) {
      live("repairing", i, true, { issues });
      const fixed = tidy(
        await chat({
          system: REPAIR_SYSTEM + " Keep tokens like ⟦P0⟧ exactly as they are.",
          user: buildRepairUser(chunk, rewritten, issues),
          maxTokens: tokenBudget(wordCount(chunk), provider, options.mode),
          signal,
          role: "check",
        }).catch((e) => {
          if (fatal(e)) throw e;
          return ""; // the rewrite is there: keep it and report what could not be repaired
        }),
      );
      const found = issues;
      const missBefore = localMissing();
      const paraBefore = paraIssue().length > 0;
      if (fixed) {
        rewritten = fixed;
        repaired = true;
      }
      // whatever is still missing after repair is reported, not hidden
      issues = [
        ...(repaired ? [] : found.filter((x) => x.kind !== "protected" && !x.detail.startsWith("The source has"))),
        ...localMissing().map((m) => ({ kind: "protected" as const, detail: m.slice(0, 120) })),
        ...paraIssue().map(() => ({ kind: "structure" as const, detail: "" })),
      ];
      if (repaired) {
        // what the repair really fixed: restored items, plus the model-found drift (and paragraph fix) that is gone
        const missAfter = new Set(localMissing());
        const paraFixed = paraBefore && !paraIssue().length;
        repairs = [
          ...missBefore.filter((m) => !missAfter.has(m)).map((m) => ({ kind: "protected" as const, detail: m.slice(0, 120) })),
          ...found
            .filter((x) => x.kind !== "protected" && (!x.detail.startsWith("The source has") || paraFixed))
            .map((x) => (x.detail.startsWith("The source has") ? { kind: "structure" as const, detail: "" } : x)),
        ];
      }
    }

    // 4 — Polish last, so nothing undoes it: name the tells that survived and fix only those
    // (up to two rounds; a round is kept only if it loses no protected item and lowers the tells)
    if (options.polish) {
      for (let round = 0; round < 2; round++) {
        const style = styleIssues(unprotect(rewritten, prot.map), lang);
        if (!style.issues.length) break;
        partial[i] = rewritten;
        live("polishing", i, true);
        const polished = tidy(
          await chat({
            system: POLISH_SYSTEM,
            user: buildPolishUser(rewritten, style.issues),
            maxTokens: tokenBudget(wordCount(chunk), provider, options.mode),
            signal,
            role: "check",
          }).catch((e) => {
            if (fatal(e)) throw e;
            return ""; // polishing is best-effort
          }),
        );
        if (!polished || !acceptPolish(rewritten, polished, placeholders, style.weight, lang, prot.map, options.keepFormatting)) break;
        const before = localMissing().length;
        const prev = rewritten;
        rewritten = polished;
        if (localMissing().length > before) {
          rewritten = prev;
          break;
        }
      }
    }

    final[i] = rewritten;
    const missingNow = new Set(localMissing());
    const kept = keepItems.filter((k) => !missingNow.has(k));
    results[i] = { index: i, original: origPlain, rewritten: unprotect(rewritten, prot.map), issues, repaired, fixed: repairs, kept };
    cache?.set(cacheKey(chunk), { rewritten, result: results[i]! });
  };

  // run the chunks with up to `limit` at a time (limit drops to 1 after a rate-limit answer)
  await new Promise<void>((resolve, reject) => {
    let next = 0;
    let active = 0;
    let failed: unknown = null;
    const pump = () => {
      if (failed) {
        // the parts already being written were allowed to finish
        if (!active) reject(failed);
        return;
      }
      if (finished === chunks.length) return resolve();
      while (active < limit && next < chunks.length) {
        const i = next++;
        active++;
        runChunk(i).then(
          () => {
            active--;
            finished++;
            live("rewriting", i, true, { issues: results[i]?.issues });
            pump();
          },
          (e) => {
            active--;
            if (!failed) {
              failed = signal.aborted && outer?.aborted ? new EngineError("aborted", "Stopped.") : e;
              // used up for today: no new parts, but nothing under way is thrown away
              if (!(e instanceof EngineError && e.code === "quota")) {
                ctl.abort();
                return reject(failed);
              }
            }
            pump();
          },
        );
      }
    };
    pump();
  });

  let output = unprotect(final.join("\n\n"), prot.map);

  // 5 — Refine: rewrite again the paragraphs a detector still flags, until the text is under the target
  if (scorer && options.target > 0) {
    output = await refine({ text: output, options, brief, provider, chat, scorer, signal, emit, limit: () => limit });
  }

  emit({ stage: "done", text: output, brief, totalChunks: chunks.length, done: chunks.length });
  return { output, brief, chunks: results.filter((r): r is ChunkResult => !!r) };
}

/** Paragraphs that are structure, not prose: headings, tables, code, block quotes. They are never refined. */
const isProse = (block: string) => !/^\s*(#|\||```|>|⟦P\d+⟧\s*$)/.test(block) && wordCount(block) >= 8;

/**
 * The refine pass. Scores the text, picks the paragraphs whose sentences still read as machine-written
 * (above max(35, target + 20)), and rewrites just those with the reasons the detector gave. Each new
 * paragraph is kept only if it lost no number, name, quote or protected item and did not shrink or balloon.
 * Stops when the score is at or under the target, or after `refineRounds` rounds.
 */
export async function refine(args: {
  text: string;
  options: RewriteOptions;
  brief: DocBrief;
  provider: ProviderConfig;
  chat: Chat;
  scorer: Scorer;
  signal?: AbortSignal;
  emit: (e: PipelineEvent) => void;
  limit: () => number;
}): Promise<string> {
  const { options, brief, provider, chat, scorer, signal, emit } = args;
  let text = args.text;
  const base = buildRewriteSystem({ ...options, intensity: Math.max(4, options.intensity), keepFormatting: true }, brief) + "\n";
  // strong models take several paragraphs per request: a free key has few of those a day
  const perCall = provider.kind === "anthropic" || isGemini(provider.baseUrl) ? 5 : 1;
  const flagAt = Math.max(35, options.target + 20);
  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  for (let round = 1; round <= Math.max(1, options.refineRounds); round++) {
    emit({ stage: "refining", round, text });
    const scored = await scorer(text, signal).catch((e) => {
      if (fatal(e)) throw e;
      return null; // no score, no refine
    });
    if (!scored) break;
    emit({ stage: "refining", round, score: scored.score, text });
    if (scored.score <= options.target) break;
    const blocks = splitBlocks(text);
    const hot = scored.sentences.filter((s) => s.score >= flagAt);
    if (!hot.length) break;
    // which paragraphs hold flagged sentences, hottest first (at most 60 per round)
    const work = blocks
      .map((b, i) => ({ i, flagged: hot.filter((h) => norm(b).includes(norm(h.text))) }))
      .filter((w) => w.flagged.length && isProse(blocks[w.i]))
      .sort((a, b) => Math.max(...b.flagged.map((f) => f.score)) - Math.max(...a.flagged.map((f) => f.score)))
      .slice(0, 60);
    if (!work.length) break;
    const batches: (typeof work)[] = [];
    let size = 0;
    for (const w of work) {
      const n = wordCount(blocks[w.i]);
      const last = batches[batches.length - 1];
      if (last && last.length < perCall && size + n <= 600) {
        last.push(w);
        size += n;
      } else {
        batches.push([w]);
        size = n;
      }
    }
    let next = 0;
    let done = 0;
    let usedUp = false;
    const accept = (w: (typeof work)[number], prot: ReturnType<typeof protect>, raw: string) => {
      const original = blocks[w.i];
      const out = cleanRewrite(raw).replace(/\s*\n\s*\n\s*/g, " ").trim();
      if (!out || [...prot.text.matchAll(/⟦P\d+⟧/g)].some((m) => !out.includes(m[0]))) return;
      const plain = unprotect(out, prot.map);
      const ratio = wordCount(plain) / Math.max(1, wordCount(original));
      if (ratio < 0.7 || ratio > 1.45) return;
      if (missingItems(plain, mustKeep(original, [...brief.keep, ...options.locked]), []).length) return;
      blocks[w.i] = plain;
    };
    const run = async (batch: typeof work) => {
      const items = batch.map((w) => ({ w, prot: protect(blocks[w.i], options.locked) }));
      const many = items.length > 1;
      const asked = items.map(({ w, prot }) => ({ paragraph: prot.text, flagged: w.flagged, before: blocks[w.i - 1] ?? "", after: blocks[w.i + 1] ?? "" }));
      const raw = await chat({
        system: base + (many ? REFINE_MANY_TASK : REFINE_TASK),
        user: many ? buildRefineManyUser(asked) : buildRefineUser(asked[0].paragraph, asked[0].flagged, asked[0].before, asked[0].after),
        maxTokens: tokenBudget(batch.reduce((a, w) => a + wordCount(blocks[w.i]), 0), provider, options.mode),
        signal,
      }).catch((e) => {
        if (fatal(e)) throw e;
        if (e instanceof EngineError && e.code === "quota") usedUp = true; // nothing more to be had today
        return "";
      });
      done += batch.length;
      const parts = many ? parseMany(raw) : null;
      items.forEach(({ w, prot }, k) => accept(w, prot, parts ? (parts.get(k + 1) ?? "") : raw));
      emit({ stage: "refining", round, score: scored.score, chunk: done, totalChunks: work.length, text: blocks.join("\n\n") });
    };
    await new Promise<void>((resolve, reject) => {
      let active = 0;
      let failed = false;
      const pump = () => {
        if (failed) return;
        if ((usedUp || next >= batches.length) && active === 0) return resolve();
        while (!usedUp && active < args.limit() && next < batches.length) {
          const b = batches[next++];
          active++;
          run(b).then(
            () => {
              active--;
              pump();
            },
            (e) => {
              failed = true;
              reject(e);
            },
          );
        }
      };
      pump();
    });
    text = blocks.join("\n\n");
    if (usedUp) break;
  }
  return text;
}

/** The paragraphs of a reply to buildRefineManyUser, by number. */
function parseMany(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of stripThinking(raw).matchAll(/<p\s+id="?(\d+)"?\s*>([\s\S]*?)<\/p>/gi)) out.set(Number(m[1]), m[2].trim());
  return out;
}

/** Three alternatives for one sentence or paragraph, in context. */
export async function alternatives(args: {
  target: string;
  before: string;
  after: string;
  unit: "sentence" | "paragraph";
  options: RewriteOptions;
  provider: ProviderConfig;
  brief: DocBrief | null;
  signal?: AbortSignal;
}): Promise<string[]> {
  const chat = makeChat(args.provider);
  const prot = protect(args.target, args.options.locked);
  const brief = args.brief ?? { lang: detectLang(args.target + args.before), register: "as in source", domain: "general", keep: [], terminology: [] };
  const raw = await chat({
    system: buildAlternativesSystem(args.options, brief, args.unit),
    user: buildAlternativesUser(prot.text, args.before, args.after),
    maxTokens: args.provider.kind === "anthropic" ? 12000 : 1500,
    signal: args.signal,
  });
  const parsed = parseJsonReply<{ alternatives?: string[] }>(raw);
  let list = parsed?.alternatives?.filter((s) => typeof s === "string" && s.trim()) ?? [];
  if (!list.length) {
    // fallback for models that ignore the JSON instruction: numbered lines
    list = stripThinking(raw)
      .split(/\n+/)
      .map((l) => l.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").trim())
      .filter((l) => l.length > 3);
  }
  return list.slice(0, 3).map((s) => unprotect(s.trim(), prot.map));
}
