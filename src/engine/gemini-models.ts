// Which Gemini model answers next.
//
// Google counts its free limits per model (and per project), so one used-up model says nothing about the
// others on the same key. The Flash models write well but a free key gets few requests a day on each; the
// Flash-Lite models get many more. So Flash does the writing, Flash-Lite does the helper calls (analysis, meaning check,
// repair, polish, rating), and a model that hits its limit rests while the next one takes over.
import { GEMINI } from "./types";

/** "write": the text the user keeps. "check": everything around it. */
export type Role = "write" | "check";

/** Used until Google's own list for the key has been read (or when it can't be). */
const KNOWN = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash-preview",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

// Only the families with a free tier: a fallback must never land on a model that costs a paid key much more.
const FLASH = /^gemini-(\d+(?:\.\d+)?)-(?:flash|hydrogen)(?:-preview(?:-\d\d-\d{2,4})?)?$/;
const LITE = /^gemini-(\d+(?:\.\d+)?)-flash-lite(?:-preview(?:-\d\d-\d{2,4})?)?$/;

const version = (id: string) => Number((FLASH.exec(id) ?? LITE.exec(id))?.[1] ?? 0);
const newestFirst = (a: string, b: string) => version(b) - version(a) || a.length - b.length;

/** The models to try for a role, best first, in tiers: a tier is left only when all of it is used up for the day. */
export function tiers(chosen: string, listed: string[], role: Role): string[][] {
  const flash = listed.filter((m) => FLASH.test(m)).sort(newestFirst);
  const lite = listed.filter((m) => LITE.test(m)).sort(newestFirst);
  const uniq = (a: string[]) => [...new Set(a)];
  const isLite = LITE.test(chosen) || chosen === "gemini-flash-lite-latest";
  const isFlash = FLASH.test(chosen) || chosen === "gemini-flash-latest";
  let order: string[][];
  if (isLite) order = [uniq([chosen, ...lite]), flash];
  else if (!isFlash) order = [[chosen], flash, lite]; // a model picked on purpose does everything
  else order = role === "write" ? [uniq([chosen, ...flash]), lite] : [lite, uniq([chosen, ...flash])];
  return order.filter((t) => t.length);
}

type Why = "minute" | "day" | "busy" | "gone";
interface Rest {
  until: number;
  why: Why;
  /** overloaded answers in a row */
  n: number;
}
const resting = new Map<string, Rest>();
const slot = (key: string, model: string) => `${key}|${model}`;

/** Longer than this is not worth waiting for inside a run: use another model. */
const WORTH_WAITING = 70;

/** Seconds until Google's daily limits renew: midnight in California. */
export function secondsToReset(now = Date.now()): number {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(now);
  const n = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return 86_400 - (n("hour") * 3600 + n("minute") * 60 + n("second"));
}

/** This model can't be used for a while. */
export function rest(key: string, model: string, why: Why, seconds?: number, now = Date.now()) {
  const id = slot(key, model);
  const old = resting.get(id);
  if (old && old.until > now && (old.why === "day" || old.why === "gone") && why !== "day" && why !== "gone") return;
  const n = why === "busy" ? (old?.why === "busy" ? old.n : 0) + 1 : 0;
  // overloaded: 15 s, 45 s, then it is left alone for five minutes
  const s = why === "day" ? (seconds ?? secondsToReset(now)) : why === "gone" ? 6 * 3600 : why === "busy" ? [15, 45, 300][Math.min(n, 3) - 1] : Math.max(2, seconds ?? 20);
  resting.set(id, { until: now + s * 1000, why, n });
}

/** It answered, so it is no longer overloaded (a limit stays: another request may have been sent before it was hit). */
export function answered(key: string, model: string) {
  const id = slot(key, model);
  if (resting.get(id)?.why === "busy") resting.delete(id);
}

/** For tests, and when the user asks for a fresh start. */
export function forgetLimits() {
  resting.clear();
  lists.clear();
}

export type Pick = { model: string; instead?: string } | { wait: number } | { used: true; resetIn?: number };

/** The model for the next request, or how long to wait for one, or that none is left (resetIn: until the day's limits renew). */
export function pick(key: string, chosen: string, listed: string[], role: Role, now = Date.now()): Pick {
  let reset = Infinity;
  let later = Infinity;
  const order = tiers(chosen, listed, role);
  for (const tier of order) {
    let soonest = Infinity;
    for (const model of tier) {
      const r = resting.get(slot(key, model));
      if (!r || r.until <= now) {
        const first = resting.get(slot(key, order[0][0]));
        const replaced = model !== order[0][0] && first && first.until > now && (first.why === "day" || first.why === "gone");
        return { model, instead: replaced ? order[0][0] : undefined };
      }
      const left = (r.until - now) / 1000;
      if (left <= WORTH_WAITING) soonest = Math.min(soonest, left);
      else if (r.why === "day") reset = Math.min(reset, left);
      else if (r.why !== "gone") later = Math.min(later, left);
    }
    if (soonest < Infinity) return { wait: Math.max(1, Math.ceil(soonest)) };
  }
  if (later < Infinity) return { wait: Math.min(60, Math.ceil(later)) }; // overloaded, not used up
  return { used: true, resetIn: reset < Infinity ? Math.ceil(reset) : undefined };
}

const lists = new Map<string, { at: number; ids: Promise<string[]> }>();
const ASK_AGAIN = 10 * 60 * 1000;

/** The free-tier text models this key can use (one free request, once per session; a failed one is repeated later). */
export function listModels(key: string): Promise<string[]> {
  const old = lists.get(key);
  if (old && Date.now() - old.at < ASK_AGAIN) return old.ids;
  const entry = { at: Date.now(), ids: Promise.resolve(KNOWN) };
  entry.ids = fetchList(key).then(
    (ids) => ((entry.at = Infinity), ids),
    () => KNOWN,
  );
  lists.set(key, entry);
  return entry.ids;
}

async function fetchList(key: string): Promise<string[]> {
  const ac = new AbortController();
  const id = setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch(`${GEMINI.baseUrl.replace(/\/openai$/, "")}/models?pageSize=1000`, { headers: { "x-goog-api-key": key }, signal: ac.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = (await r.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] };
    const ids = (d.models ?? [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => String(m.name ?? "").replace(/^models\//, ""))
      .filter((m) => FLASH.test(m) || LITE.test(m));
    return ids.length ? ids : KNOWN;
  } finally {
    clearTimeout(id);
  }
}
