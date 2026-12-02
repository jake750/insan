"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { analyzeText } from "../analysis/metrics";
import { ADAPTERS, type DetectionResult } from "../detection";
import { detectLocal } from "../detection/local";
import { finishProcessText, getProcessText, haptic, hideSplash, isNative, keepAwake, nativeCopy, nativeSave, onSharedText, shareText, themeSystemBars } from "../native";
import { writeDocx } from "../engine/docx";
import { secondsToReset } from "../engine/gemini-models";
import type { Scorer } from "../engine/pipeline";
import { Onboarding } from "./Onboarding";
import { XSTRINGS } from "./strings-x";
import { DetectReport, reasonText } from "./detect/DetectReport";
import { ScoreCard, ScorePill } from "./detect/ScoreCard";
import { DSTRINGS } from "./detect/strings";
import { useDetection } from "./detect/useDetection";
import { Sheet } from "./Sheet";
import { buildDoc, docText, findSeg, replaceParagraph, updateSeg, type Doc } from "../engine/doc";
import { alternatives, runPipeline } from "../engine/pipeline";
import { detectLang, wordCount } from "../engine/text";
import { EngineError, MODES, chunkConcurrency, chunkWords, isGemini, isLocalEndpoint, type DocBrief, type Mode, type PipelineStage, type VerifyIssue } from "../engine/types";
import { CommandPalette, type Command } from "./CommandPalette";
import { Dialog } from "./Dialog";
import { copyText, download, esc, exportDocx, exportPdf, exportText, importDocument } from "./files";
import { addHistory, type HistoryItem } from "./history";
import { HistoryDialog } from "./HistoryDialog";
import { clearJob, loadJob, PartCache, saveJob, type FileInfo, type Job } from "./job";
import { MODE_HINTS, MODE_LABELS, STRINGS, fmt, type Strings, type UILang } from "./i18n";

/** Short label for one meaning-check finding; a protected item is "restored" once fixed, "missing" while not. */
function issueLabel(t: Strings, kind: VerifyIssue["kind"], fixed: boolean): string {
  if (kind === "protected") return fixed ? t.issueRestored : t.issueMissing;
  return { added: t.issueAdded, lost: t.issueLost, changed: t.issueChanged, structure: t.issueParas }[kind];
}
import {
  IconAlert,
  IconCheck,
  IconCommand,
  IconCopy,
  IconDiff,
  IconDownload,
  IconEdit,
  IconFile,
  IconHistory,
  IconInstall,
  IconLock,
  IconOffline,
  IconScan,
  IconShare,
  IconMoon,
  IconRedo,
  IconRevert,
  IconSettings,
  IconSliders,
  IconSpark,
  IconStop,
  IconSun,
  IconTrash,
  IconUndo,
  IconUpload,
  IconX,
  Logo,
  PulseLine,
} from "./Icons";
import { InputEditor } from "./InputEditor";
import { OutputView } from "./OutputView";
import { ReportPanel } from "./Report";
import { SAMPLES } from "./samples";
import { SettingsDialog } from "./SettingsDialog";
import { keyFor, useStore } from "./store";
import { TunePanel } from "./TunePanel";
import { UpdateBanner } from "./UpdateBanner";

type Pop =
  | { kind: "seg"; id: string; rect: DOMRect }
  | { kind: "para"; p: number; rect: DOMRect }
  | { kind: "sel"; ids: string[]; rect: DOMRect };

interface RunState {
  stage: PipelineStage;
  chunk: number;
  total: number;
  /** chunks finished (they run in parallel) */
  done: number;
  started: number;
  /** when the first chunk finished, for the time-left estimate */
  firstDoneAt?: number;
  waitUntil?: number;
  round?: number;
  score?: number;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl";

export default function App() {
  const store = useStore();
  const { options, setOptions, uiLang, theme, provider, keys, hydrated } = store;
  const t = STRINGS[uiLang];
  const d = DSTRINGS[uiLang];
  const x = XSTRINGS[uiLang];

  const [input, setInput] = useState("");
  const [doc, setDoc] = useState<Doc | null>(null);
  const [past, setPast] = useState<Doc[]>([]);
  const [future, setFuture] = useState<Doc[]>([]);
  const [streaming, setStreaming] = useState<string | null>(null);
  const [run, setRun] = useState<RunState | null>(null);
  const [error, setError] = useState<EngineError | null>(null);
  const [retryIn, setRetryIn] = useState(0);
  const [brief, setBrief] = useState<DocBrief | null>(null);
  const [verdict, setVerdict] = useState<"ok" | "repaired" | "warn" | null>(null);
  const [meaning, setMeaning] = useState<{ fixed: VerifyIssue[]; left: VerifyIssue[]; kept: string[]; full: boolean } | null>(null);
  const [meaningOpen, setMeaningOpen] = useState(false);
  const [view, setView] = useState<"clean" | "diff">("clean");
  const [editing, setEditing] = useState<string | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [alts, setAlts] = useState<string[] | "loading" | { error: string } | null>(null);
  const [dialog, setDialog] = useState<"settings" | "history" | "palette" | "shortcuts" | null>(null);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [tab, setTab] = useState<"input" | "output" | "diff">("input");
  // opened from another app's text-selection menu (Android): rewrite the selection, then hand it back
  const [proc, setProc] = useState<{ readOnly: boolean } | null>(null);
  const procRan = useRef(false);
  const [showHeat, setShowHeat] = useState(true);
  const [reportOpen, setReportOpen] = useState(false);
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [rehum, setRehum] = useState<{ n: number; total: number } | null>(null);
  const [installEvt, setInstallEvt] = useState<(Event & { prompt: () => Promise<void> }) | null>(null);
  const [iosGuide, setIosGuide] = useState(false);
  const [online, setOnline] = useState(true);
  const [mobile, setMobile] = useState(false);
  const [showAi, setShowAi] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<FileInfo | null>(null);
  const [importing, setImporting] = useState<{ name: string; p?: number; n?: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const chunkCache = useRef(new PartCache());
  /** an unfinished long rewrite from an earlier session (or stopped a moment ago) */
  const [saved, setSaved] = useState<Job | null>(null);
  /** when today's limit renews, after a run it stopped; and the text of that run */
  const [resumeAt, setResumeAt] = useState(0);
  const ranInput = useRef("");
  const continueRun = useRef(false);
  const dragDepth = useRef(0);

  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const streamRef = useRef("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const outRef = useRef<HTMLDivElement>(null);

  /* ---------- boot: settings, theme, language, service worker ---------- */
  useEffect(() => {
    store.hydrate();
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) navigator.serviceWorker
        .register("/sw.js")
        .then(() => navigator.serviceWorker.ready)
        .then((reg) => reg.active?.postMessage({ warm: performance.getEntriesByType("resource").map((r) => r.name) }))
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!hydrated) return;
    hideSplash();
    // text shared into the app: PWA share target (?text=) or Android "Share → Insan"
    const q = new URLSearchParams(location.search);
    const shared = [q.get("title"), q.get("text"), q.get("url")].filter(Boolean).join("\n\n");
    if (shared) {
      setInput(shared);
      setTab("input");
      toast(DSTRINGS[useStore.getState().uiLang].sharedIn);
    }
    if (q.get("action") === "new") setInput("");
    if (q.get("action") === "check") pendingCheck.current = true;
    if (q.toString()) history.replaceState(null, "", location.pathname);
    void getProcessText().then((p) => {
      if (!p) return;
      setInput(p.text);
      setTab("output");
      setProc({ readOnly: p.readOnly });
    });
    void loadJob().then((r) => {
      if (!r) return;
      chunkCache.current.restore(r.parts);
      setSaved(r.job);
      setTab("output"); // on a phone the notice with Continue is there
    });
    let off = () => {};
    onSharedText((txt) => {
      setInput(txt);
      setTab("input");
      toast(DSTRINGS[useStore.getState().uiLang].sharedIn);
    }).then((f) => (off = f));
    return () => off();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);
  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvt(e as Event & { prompt: () => Promise<void> });
    };
    const onInstalled = () => setInstallEvt(null);
    const net = () => setOnline(navigator.onLine);
    const mq = matchMedia("(max-width: 767px)");
    const mob = () => setMobile(mq.matches);
    net();
    mob();
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("online", net);
    window.addEventListener("offline", net);
    mq.addEventListener("change", mob);
    // keep the bottom action bar above the on-screen keyboard
    const vv = window.visualViewport;
    const kb = () => vv && document.documentElement.style.setProperty("--kb", `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`);
    vv?.addEventListener("resize", kb);
    vv?.addEventListener("scroll", kb);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      window.removeEventListener("online", net);
      window.removeEventListener("offline", net);
      mq.removeEventListener("change", mob);
      vv?.removeEventListener("resize", kb);
      vv?.removeEventListener("scroll", kb);
    };
  }, []);
  useEffect(() => {
    const el = document.documentElement;
    if (theme === "system") el.removeAttribute("data-theme");
    else el.setAttribute("data-theme", theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = uiLang;
    document.documentElement.dir = "ltr"; // Arabic switches the language only, not the layout
    document.title = { ar: "إنسان — أنسنة النصوص", fr: "Insan — humanisez vos textes", en: "Insan — humanize your writing" }[uiLang];
  }, [uiLang]);

  // Keep the unsent draft for this tab only (sessionStorage dies with the tab; panic wipe clears it too).
  useEffect(() => {
    try {
      const d = sessionStorage.getItem("insan.draft");
      if (d) setInput(d);
    } catch {}
  }, []);
  useEffect(() => {
    const id = setTimeout(() => {
      try {
        if (input) sessionStorage.setItem("insan.draft", input);
        else sessionStorage.removeItem("insan.draft");
      } catch {}
    }, 400);
    return () => clearTimeout(id);
  }, [input]);

  const toast = useCallback((text: string, ms = 2600) => {
    const id = Date.now() + Math.random();
    setToasts((ts) => [...ts, { id, text }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), ms);
  }, []);

  /* ---------- derived ---------- */
  const lang = useMemo(() => detectLang(input || (doc ? docText(doc) : "")), [input, doc]);
  const outputText = useMemo(() => (doc ? docText(doc) : ""), [doc]);
  const deferredInput = useDeferredValue(input);
  const before = useMemo(() => (deferredInput.trim() ? analyzeText(deferredInput, detectLang(deferredInput)) : null), [deferredInput]);
  const after = useMemo(() => (outputText.trim() && streaming === null ? analyzeText(outputText, lang) : null), [outputText, streaming, lang]);
  const words = before?.words ?? 0;
  const det = useDetection(input, outputText, lang, streaming !== null);
  const pendingCheck = useRef(false);
  const sourceLabel = useCallback((id: string) => (id === "local" ? d.src_local : id === "llm" ? d.src_llm : ADAPTERS.find((a) => a.id === id)?.label ?? id), [d]);
  // map scored sentences onto the output's sentence segments
  const heat = useMemo(() => {
    if (!showHeat || !doc || !det.outRes) return null;
    const norm = (x: string) => x.replace(/\s+/g, " ").trim();
    const byText = new Map(det.outRes.sentences.map((s) => [norm(s.text), s]));
    const m = new Map<string, { score: number; tip: string }>();
    for (const seg of doc.flat()) {
      const hit = byText.get(norm(seg.text));
      if (hit) m.set(seg.id, { score: hit.score, tip: [fmt(d.sentenceScore, { s: hit.score }), ...hit.reasons.slice(0, 2).map((x) => reasonText(d, x))].join(" · ") });
    }
    return m;
  }, [showHeat, doc, det.outRes, d]);
  const inHeat = useMemo(() => (showHeat && det.inRes && !busyRef.current ? det.inRes.sentences.map((s) => ({ start: s.start, end: s.end, score: s.score })) : null), [showHeat, det.inRes]);
  const busy = run !== null || rehum !== null;
  busyRef.current = busy;
  const remoteNeedsKey = provider.kind === "anthropic" || !isLocalEndpoint(provider.baseUrl);
  const hasModel = !remoteNeedsKey || !!keyFor(keys, provider).trim();
  // on a phone the first screen is the editor: without a model, open on the free-key setup instead
  useEffect(() => {
    if (hydrated && !hasModel && mobile) setTab("output");
  }, [hydrated, hasModel, mobile]);
  const parts = Math.ceil(words / chunkWords(provider));
  // the imported Word file can take the rewrite back only while the text is still the one it produced
  const sameLayout = !!file?.docx && input === file.docx.input;

  /** "09:00", or "Thursday 09:00" when it isn't today */
  const clock = useCallback(
    (at: number) => {
      const sameDay = new Date(at).toDateString() === new Date().toDateString();
      return new Intl.DateTimeFormat(`${uiLang}-u-nu-latn`, { weekday: sameDay ? undefined : "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
    },
    [uiLang],
  );
  const errText = useCallback(
    (e: unknown) => {
      if (e instanceof EngineError) {
        const key = `err_${e.code}` as keyof typeof t;
        return fmt(t[key] ?? t.err_unknown, { m: e.message, s: e.retryAfter ?? 30, t: clock(Date.now() + (e.retryAfter ?? secondsToReset()) * 1000) });
      }
      return fmt(t.err_unknown, { m: e instanceof Error ? e.message : String(e) });
    },
    [t, clock],
  );

  /* ---------- doc history (undo / redo) ---------- */
  const commit = useCallback(
    (next: Doc) => {
      setPast((p) => (doc ? [...p, doc].slice(-200) : p));
      setFuture([]);
      setDoc(next);
    },
    [doc],
  );
  const undo = useCallback(() => {
    if (!past.length) return;
    setFuture((f) => (doc ? [doc, ...f] : f));
    setDoc(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
  }, [past, doc]);
  const redo = useCallback(() => {
    if (!future.length) return;
    setPast((p) => (doc ? [...p, doc] : p));
    setDoc(future[0]);
    setFuture((f) => f.slice(1));
  }, [future, doc]);

  /* ---------- the rewrite ---------- */
  const humanize = useCallback(async () => {
    if (busy || !input.trim()) return;
    if (!hasModel) {
      setTab("output"); // the free-key setup lives there
      document.getElementById("quick-key")?.focus();
      return;
    }
    setError(null);
    setPop(null);
    setEditing(null);
    setVerdict(null);
    setMeaning(null);
    setMeaningOpen(false);
    setTab("output");
    const ac = new AbortController();
    abortRef.current = ac;
    streamRef.current = "";
    setStreaming("");
    setResumeAt(0);
    setRetryIn(0);
    ranInput.current = input;
    const started = Date.now();
    setRun({ stage: "analyzing", chunk: 0, total: 1, done: 0, started });
    void keepAwake(true);
    const providerCfg = store.providerConfig();
    const opts = store.rewriteOptions();
    // the refine pass needs a judge call per ~100 sentences: worth it on cloud models, too slow on a local one
    const refineOn = opts.target > 0 && !isLocalEndpoint(providerCfg.kind === "anthropic" ? "" : providerCfg.baseUrl);
    const scorer: Scorer = async (text, signal) => {
      const r = await det.score(text, signal);
      return { score: r.score, sentences: r.sentences.map((s) => ({ text: s.text, score: s.score, reason: s.reasons[0] ? reasonText(d, s.reasons[0]) : undefined })) };
    };
    // a new text or new settings make earlier finished chunks useless; a retry of the same run reuses them
    if (chunkCache.current.size > 400) chunkCache.current.clear();
    // a long text: every finished part is kept on this device until the whole is done
    // (a short one never touches the unfinished long one)
    const long = wordCount(input) > chunkWords(providerCfg);
    const job: Job = { savedAt: started, input, file: file ? { ...file, docx: sameLayout ? file.docx : undefined } : null, done: 0, total: parts };
    if (long) {
      setSaved(null);
      void saveJob(job);
    }
    const told = new Set<string>();
    try {
      const res = await runPipeline({
        input,
        options: refineOn ? opts : { ...opts, target: 0 },
        provider: providerCfg,
        signal: ac.signal,
        cache: long ? chunkCache.current : undefined,
        scorer: refineOn ? scorer : undefined,
        onEvent: (e) => {
          if (e.text !== undefined) {
            streamRef.current = e.text;
            setStreaming(e.text);
          }
          if (e.brief) setBrief(e.brief);
          job.total = e.stage === "refining" ? job.total : (e.totalChunks ?? job.total);
          if (e.model && !told.has(e.model)) {
            told.add(e.model);
            toast(fmt(x.modelSwitch, { m: e.model }), 6000);
          }
          if (e.done !== undefined && e.done > job.done) {
            job.done = e.done;
            if (long) void saveJob({ ...job });
          }
          setRun((r) => {
            const base = r ?? { stage: e.stage, chunk: 0, total: 1, done: 0, started };
            const done = e.done ?? base.done;
            return {
              ...base,
              stage: e.waitSec || e.model ? base.stage : e.stage,
              chunk: e.chunk ?? base.chunk,
              total: e.stage === "refining" ? base.total : e.totalChunks ?? base.total,
              done,
              firstDoneAt: base.firstDoneAt ?? (done > 0 ? Date.now() : undefined),
              waitUntil: e.waitSec ? Date.now() + e.waitSec * 1000 : e.stage === base.stage && !e.text ? base.waitUntil : undefined,
              round: e.round ?? base.round,
              score: e.score ?? base.score,
            };
          });
        },
      });
      commit(buildDoc(input, res.output));
      setLocked(new Set());
      // kept only to resume a failed run; "Regenerate" must write a fresh version
      if (long) {
        chunkCache.current.clear();
        void clearJob();
      }
      haptic("success");
      if (document.visibilityState === "hidden") {
        const prev = document.title;
        document.title = `✓ ${x.notifyDone}`;
        const back = () => {
          document.title = prev;
          document.removeEventListener("visibilitychange", back);
        };
        document.addEventListener("visibilitychange", back);
      }
      // after a refine pass, show the same kind of score it aimed at (judge + detectors), not only the local one
      if (refineOn) det.run({ output: res.output }, { judge: true }); // only the result: a report's input would cost as many calls again
      else if (useStore.getState().detect.autoCheck && det.hasRemote()) det.run({ input, output: res.output });
      const left = res.chunks.flatMap((c) => c.issues);
      const fixed = res.chunks.flatMap((c) => c.fixed ?? []);
      setMeaning({ fixed, left, kept: [...new Set(res.chunks.flatMap((c) => c.kept ?? []))], full: options.verify });
      setVerdict(left.length ? "warn" : fixed.length ? "repaired" : "ok");
      if (useStore.getState().saveHistory) addHistory({ input, output: res.output, mode: options.mode, lang, scoreIn: detectLocal(input, lang).score, scoreOut: detectLocal(res.output, lang).score }).catch(() => {});
    } catch (e) {
      const err = e instanceof EngineError ? e : new EngineError("unknown", e instanceof Error ? e.message : String(e));
      if (streamRef.current.trim()) commit(buildDoc(input, streamRef.current)); // keep what was written
      setError(err);
      if (err.code === "rate_limit") setRetryIn(err.retryAfter ?? 30);
      if (err.code === "quota") {
        job.resumeAt = Date.now() + (err.retryAfter ?? secondsToReset()) * 1000;
        setResumeAt(job.resumeAt);
      }
      if (long) {
        void saveJob({ ...job });
        setSaved({ ...job });
      }
    } finally {
      setStreaming(null);
      setRun(null);
      abortRef.current = null;
      void keepAwake(false);
    }
  }, [busy, input, file, sameLayout, parts, hasModel, options, store, commit, lang, det, d, x, toast]);

  // stopped by a daily limit: carry on by itself once it renews, if Insan is still open on the same text
  useEffect(() => {
    if (!resumeAt || error?.code !== "quota") return;
    const id = setInterval(() => {
      if (Date.now() > resumeAt + 20_000 && !busyRef.current && input === ranInput.current) void humanize();
    }, 15_000);
    return () => clearInterval(id);
  }, [resumeAt, error, input, humanize]);

  /** Continue the rewrite of an earlier session: its text and file come back first. */
  const continueSaved = () => {
    if (!saved) return;
    if (input === saved.input) return void humanize();
    continueRun.current = true;
    setInput(saved.input);
    setFile(saved.file);
  };
  useEffect(() => {
    if (!continueRun.current || !input.trim()) return;
    continueRun.current = false;
    void humanize();
  }, [input, humanize]);
  const discardSaved = () => {
    setSaved(null);
    chunkCache.current.clear();
    void clearJob();
  };

  // a clock for the time-left estimate and the rate-limit countdown, only while a run is going
  useEffect(() => {
    if (!run) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [run !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // selection from another app: start right away, no extra tap
  useEffect(() => {
    if (!proc || procRan.current || !input.trim()) return;
    procRan.current = true;
    void humanize();
  }, [proc, input, humanize]);

  // follow the live stream, unless the reader has scrolled up to read
  useEffect(() => {
    const el = outRef.current;
    if (streaming === null || !el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [streaming]);

  useEffect(() => {
    if (retryIn <= 0) return;
    const id = setTimeout(() => setRetryIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [retryIn]);

  /* ---------- sentence & paragraph actions ---------- */
  const loadAlts = useCallback(
    async (unit: "sentence" | "paragraph", target: string, beforeText: string, afterText: string) => {
      setAlts("loading");
      try {
        const list = await alternatives({ target, before: beforeText, after: afterText, unit, options: store.rewriteOptions(), provider: store.providerConfig(), brief });
        setAlts(list.length ? list : { error: t.err_unknown.replace("{m}", "no alternatives") });
      } catch (e) {
        setAlts({ error: errText(e) });
      }
    },
    [options, store, brief, errText, t],
  );

  const context = useCallback(
    (ids: string[]) => {
      if (!doc) return { target: "", before: "", after: "" };
      const flat = doc.flat();
      const i0 = flat.findIndex((s) => s.id === ids[0]);
      const i1 = flat.findIndex((s) => s.id === ids[ids.length - 1]);
      return {
        target: flat.slice(i0, i1 + 1).map((s) => s.text).join(" "),
        before: flat.slice(Math.max(0, i0 - 4), i0).map((s) => s.text).join(" "),
        after: flat.slice(i1 + 1, i1 + 5).map((s) => s.text).join(" "),
      };
    },
    [doc],
  );

  const onSeg = useCallback((id: string, el: HTMLElement) => {
    setAlts(null);
    setPop({ kind: "seg", id, rect: el.getBoundingClientRect() });
  }, []);
  const onParaVariants = useCallback(
    (p: number, el: HTMLElement) => {
      if (!doc) return;
      setPop({ kind: "para", p, rect: el.getBoundingClientRect() });
      const paraText = doc[p].map((s, i) => s.text + (i < doc[p].length - 1 ? s.sep || " " : "")).join("");
      const prev = doc[p - 1]?.map((s) => s.text).join(" ") ?? "";
      const next = doc[p + 1]?.map((s) => s.text).join(" ") ?? "";
      loadAlts("paragraph", paraText, prev, next);
    },
    [doc, loadAlts],
  );

  // selection inside the output → "Regenerate selection"
  useEffect(() => {
    const onUp = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !outRef.current || !doc || busy) return;
      const a = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest("[data-seg]");
      const b = (sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode?.parentElement)?.closest("[data-seg]");
      if (!a || !b || !outRef.current.contains(a)) return;
      const flat = doc.flat().map((s) => s.id);
      let i = flat.indexOf(a.getAttribute("data-seg")!);
      let j = flat.indexOf(b.getAttribute("data-seg")!);
      if (i < 0 || j < 0) return;
      if (i > j) [i, j] = [j, i];
      setAlts(null);
      setPop({ kind: "sel", ids: flat.slice(i, j + 1), rect: sel.getRangeAt(0).getBoundingClientRect() });
    };
    document.addEventListener("mouseup", onUp);
    document.addEventListener("touchend", onUp);
    return () => {
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchend", onUp);
    };
  }, [doc, busy]);

  const applyToSegs = (ids: string[], text: string) => {
    if (!doc) return;
    const first = findSeg(doc, ids[0]);
    if (!first) return;
    const set = new Set(ids.slice(1));
    const origs = doc.flat().filter((s) => ids.includes(s.id)).map((s) => s.orig).filter(Boolean).join(" ");
    const lastSep = doc.flat().find((s) => s.id === ids[ids.length - 1])?.sep ?? first.seg.sep;
    const next = doc.map((para) => para.filter((s) => !set.has(s.id)).map((s) => (s.id === ids[0] ? { ...s, text, orig: origs || s.orig, sep: lastSep, status: "edited" as const } : s)));
    commit(next);
  };

  /* ---------- AI score ---------- */
  const checkAi = useCallback(() => {
    if (!input.trim() && !outputText.trim()) return;
    haptic();
    det.run({ input, output: outputText });
  }, [det, input, outputText]);
  useEffect(() => {
    if (pendingCheck.current && hydrated && input.trim()) {
      pendingCheck.current = false;
      checkAi();
      if (mobile) setReportOpen(true);
    }
  }, [hydrated, input, checkAi, mobile]);

  /** Rewrite one sentence: ask for alternatives, keep the one the local detector finds least AI-like. */
  const rewriteOne = useCallback(
    async (id: string, cur: Doc): Promise<string | null> => {
      const flat = cur.flat();
      const i = flat.findIndex((x) => x.id === id);
      if (i < 0) return null;
      const list = await alternatives({
        target: flat[i].text,
        before: flat.slice(Math.max(0, i - 4), i).map((x) => x.text).join(" "),
        after: flat.slice(i + 1, i + 5).map((x) => x.text).join(" "),
        unit: "sentence",
        options: { ...store.rewriteOptions(), intensity: Math.max(4, options.intensity) },
        provider: store.providerConfig(),
        brief,
      });
      if (!list.length) return null;
      const scored = list.map((a) => ({ a, s: detectLocal(a, lang).sentences.reduce((m, x) => Math.max(m, x.score), 0) }));
      return scored.sort((x, y) => x.s - y.s)[0].a;
    },
    [options, store, brief, lang],
  );

  const rehumanizeFlagged = useCallback(async () => {
    if (!doc || busy || !heat) return;
    const th = useStore.getState().detect.threshold;
    const ids = doc.flat().filter((x) => (heat.get(x.id)?.score ?? 0) >= th && !locked.has(x.id)).map((x) => x.id);
    if (!ids.length) return toast(fmt(d.nothingFlagged, { t: th }));
    if (!hasModel) return setDialog("settings");
    setReportOpen(false);
    let cur = doc;
    let done = 0;
    try {
      for (let k = 0; k < ids.length; k++) {
        setRehum({ n: k + 1, total: ids.length });
        const alt = await rewriteOne(ids[k], cur);
        if (alt) {
          cur = updateSeg(cur, ids[k], { text: alt, status: "edited" });
          done++;
        }
      }
    } catch (e) {
      setError(e instanceof EngineError ? e : new EngineError("unknown", e instanceof Error ? e.message : String(e)));
    } finally {
      setRehum(null);
    }
    if (done) {
      commit(cur);
      const out = docText(cur);
      if (det.hasRemote()) det.run({ input, output: out });
      haptic("success");
      toast(fmt(d.rehumanized, { n: done }));
    }
  }, [doc, busy, heat, locked, hasModel, rewriteOne, commit, det, input, d, toast]);

  const reportHtml = (r: DetectionResult | null, label: string) => {
    if (!r) return "";
    const st = d;
    const rows = r.sources.map((x) => `<tr><td>${esc(sourceLabel(x.id))}</td><td>${x.score === null ? esc(st.failed) : `${x.score}%`}</td></tr>`).join("");
    const flagged = r.sentences.filter((x) => x.score >= store.detect.threshold).slice(0, 15).map((x) => `<li>${x.score}% — ${esc(x.text)}</li>`).join("");
    return `<h3>${esc(label)}: ${r.score}% (${esc(st[`band_${r.band}`])})</h3><table>${rows}</table>${flagged ? `<p><b>${esc(st.flagged)}</b></p><ol>${flagged}</ol>` : ""}`;
  };
  const exportReport = () => {
    const text = outputText || input;
    if (!text) return toast(t.nothingToExport);
    const body = `<section class="report" dir="${uiLang === "ar" ? "rtl" : "ltr"}"><h2>${esc(d.reportTitle)}</h2>${reportHtml(det.inRes, d.input)}${outputText ? reportHtml(det.outRes, d.output) : ""}<p class="note">${esc(d.disclaimer)}</p></section>`;
    toast(t.pdfPrintHint);
    exportPdf(text, body);
  };
  const share = async () => {
    const text = outputText || input;
    if (!text) return toast(t.nothingToExport);
    const r = await shareText(text, t.appName);
    if (r === "unsupported") {
      await copyText(text);
      toast(t.copied);
    }
  };
  const install = async () => {
    if (installEvt) {
      await installEvt.prompt();
      setInstallEvt(null);
    } else setIosGuide(true);
  };
  const isIos = typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent) && !(navigator as Navigator & { standalone?: boolean }).standalone;
  const canInstall = !isNative() && (!!installEvt || isIos);

  /* ---------- files ---------- */
  const onFile = async (f: File | undefined) => {
    if (!f || importing) return;
    setImporting({ name: f.name });
    try {
      const r = await importDocument(f, (p, n) => setImporting({ name: f.name, p, n }));
      setInput(r.text);
      setFile({ name: f.name, kind: r.kind, pages: r.pages, kept: r.kept, docx: r.docx });
      setDoc(null);
      setPast([]);
      setFuture([]);
      setVerdict(null);
      setMeaning(null);
      setTab("input");
      haptic("success");
      toast(fmt(t.imported, { name: f.name }));
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      toast(m === "scanned" ? x.errScanned : m === "encrypted" ? x.errEncrypted : m === "doc" ? x.errDoc : m === "unsupported" ? x.errUnsupported : t.importFailed);
    } finally {
      setImporting(null);
    }
  };
  const baseName = (n: string) => n.replace(/\.[^.]+$/, "");
  /** Hand a finished file to the user: share sheet in the phone app, a normal download in the browser. */
  const saveBlob = async (blob: Blob, name: string) => {
    if (!(await nativeSave(blob, name, x.savedShare))) await download(blob, name);
  };
  const exportSameLayout = async () => {
    setExportOpen(false);
    if (!file?.docx || !outputText) return toast(t.nothingToExport);
    try {
      const blob = await writeDocx(file.docx, outputText);
      await saveBlob(blob, `${baseName(file.name)} - Insan.docx`);
      haptic("success");
    } catch {
      toast(t.importFailed);
    }
  };
  const doExport = async (kind: "txt" | "md" | "docx" | "pdf") => {
    setExportOpen(false);
    if (!outputText) return toast(t.nothingToExport);
    if (kind === "txt" || kind === "md") exportText(outputText, kind);
    else if (kind === "docx") await exportDocx(outputText);
    else {
      toast(t.pdfPrintHint);
      exportPdf(outputText);
    }
  };
  const copyOut = async () => {
    if (!outputText) return toast(t.nothingToExport);
    if (!(await nativeCopy(outputText))) await copyText(outputText);
    haptic();
    toast(t.copied);
  };

  /* ---------- keyboard ---------- */
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName);
    if (mod && e.key === "Enter") {
      e.preventDefault();
      busy ? stop() : humanize();
    } else if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      setDialog((d) => (d === "palette" ? null : "palette"));
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      setView((v) => (v === "diff" ? "clean" : "diff"));
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "c" && !inField) {
      e.preventDefault();
      copyOut();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      checkAi();
    } else if (mod && e.key === "/") {
      e.preventDefault();
      setDialog("shortcuts");
    } else if (mod && e.key === "," ) {
      e.preventDefault();
      setDialog("settings");
    } else if (!inField && mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (!inField && mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    } else if (e.key === "Escape") {
      if (pop) setPop(null);
      else if (busy) stop();
    } else if (e.altKey && /^Digit[1-9]$/.test(e.code)) {
      e.preventDefault();
      pickMode(MODES[Number(e.code.slice(5)) - 1]);
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /** Switch mode; the selected pill glides to its new place (View Transitions where the browser has them). */
  const pickMode = useCallback(
    (m: Mode) => {
      const go = () => flushSync(() => setOptions({ mode: m }));
      const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
      if (vt && !matchMedia("(prefers-reduced-motion: reduce)").matches) vt.call(document, go);
      else go();
      haptic();
    },
    [setOptions],
  );

  /* ---------- command palette ---------- */
  const setUi = (l: UILang) => store.set({ uiLang: l });
  const commands: Command[] = [
    { id: "run", label: t.humanize, hint: `${MOD} ↵`, run: humanize, disabled: busy || !input.trim() },
    { id: "regen", label: t.regenerateAll, run: humanize, disabled: busy || !doc || !input.trim() },
    { id: "stop", label: t.stop, hint: "Esc", run: stop, disabled: !busy },
    { id: "diff", label: view === "diff" ? t.clean : t.diff, hint: `${MOD} ⇧ D`, run: () => setView((v) => (v === "diff" ? "clean" : "diff")), disabled: !doc },
    { id: "copy", label: t.copy, hint: `${MOD} ⇧ C`, run: copyOut, disabled: !doc },
    { id: "undo", label: t.undo, hint: `${MOD} Z`, run: undo, disabled: !past.length },
    { id: "redo", label: t.redo, hint: `${MOD} ⇧ Z`, run: redo, disabled: !future.length },
    { id: "edit", label: t.editText, run: () => setEditing(outputText), disabled: !doc },
    ...(sameLayout && file ? [{ id: "x-same", label: `${t.export}: ${fmt(x.exportSameLayout, { name: file.name })}`, keywords: "word docx pfe rapport report مذكرة", run: exportSameLayout, disabled: !doc }] : []),
    { id: "x-txt", label: `${t.export}: ${t.exportTxt}`, run: () => doExport("txt"), disabled: !doc },
    { id: "x-md", label: `${t.export}: ${t.exportMd}`, run: () => doExport("md"), disabled: !doc },
    { id: "x-docx", label: `${t.export}: ${t.exportDocx}`, run: () => doExport("docx"), disabled: !doc },
    { id: "x-pdf", label: `${t.export}: ${t.exportPdf}`, run: () => doExport("pdf"), disabled: !doc },
    { id: "check", label: d.checkAi, hint: `${MOD} ⇧ A`, keywords: "ai detector score gptzero détecteur كاشف", run: checkAi, disabled: !input.trim() && !outputText },
    { id: "report", label: d.report, run: () => setReportOpen(true), disabled: !det.inRes && !det.outRes },
    { id: "rehum", label: d.rehumanize, run: rehumanizeFlagged, disabled: !doc || busy },
    { id: "heat", label: d.heatmap, run: () => setShowHeat((v) => !v) },
    { id: "share", label: d.share, run: share, disabled: !input && !outputText },
    ...(canInstall ? [{ id: "install", label: d.install, run: install }] : []),
    { id: "import", label: t.importFile, run: () => fileRef.current?.click() },
    { id: "tune", label: t.tune, run: () => setTuneOpen((o) => !o) },
    { id: "history", label: t.history, run: () => setDialog("history") },
    { id: "settings", label: t.settings, hint: `${MOD} ,`, run: () => setDialog("settings") },
    { id: "theme", label: t.toggleTheme, keywords: "dark light theme sombre clair", run: () => store.set({ theme: isDark ? "light" : "dark" }) },
    { id: "ui-en", label: `${t.switchLang}: English`, keywords: "english anglais language langue لغة", run: () => setUi("en") },
    { id: "ui-fr", label: `${t.switchLang}: Français`, keywords: "french francais language langue لغة فرنسية", run: () => setUi("fr") },
    { id: "ui-ar", label: `${t.switchLang}: العربية`, keywords: "arabic arabe language langue لغة", run: () => setUi("ar") },
    { id: "shortcuts", label: t.shortcuts, hint: `${MOD} /`, run: () => setDialog("shortcuts") },
    { id: "clear", label: t.clear, run: () => setInput(""), disabled: !input },
    ...MODES.map((m, i) => ({ id: `mode-${m}`, label: `${t.modes}: ${MODE_LABELS[uiLang][m]}`, hint: i < 9 ? `Alt ${i + 1}` : undefined, run: () => setOptions({ mode: m }) })),
    { id: "wipe", label: t.panicWipe, run: () => setDialog("settings") },
  ];

  const [systemDark, setSystemDark] = useState(false);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const h = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  const isDark = theme === "dark" || (theme === "system" && systemDark);
  useEffect(() => {
    themeSystemBars(isDark);
  }, [isDark]);

  /* ---------- popover placement ---------- */
  const popStyle = (rect: DOMRect): React.CSSProperties => {
    const w = Math.min(420, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, rect.left + rect.width / 2 - w / 2));
    const below = rect.bottom + 8;
    return below + 260 < window.innerHeight ? { left, top: below } : { left, bottom: window.innerHeight - rect.top + 8 };
  };

  const segInfo = pop?.kind === "seg" && doc ? findSeg(doc, pop.id) : null;

  /* ---------- render ---------- */
  const stageLabel: Record<PipelineStage, string> = {
    analyzing: t.stageAnalyzing,
    rewriting: t.stageRewriting,
    polishing: t.stagePolishing,
    verifying: t.stageVerifying,
    repairing: t.stageRepairing,
    refining: x.stageRefining,
    done: t.stageDone,
  };
  const stageOrder: PipelineStage[] = ["analyzing", "rewriting", "verifying", "polishing", "refining"];
  const refineShown = options.target > 0 && !(provider.kind === "openai" && isLocalEndpoint(provider.baseUrl));
  // time left: average time per finished chunk × chunks still to go (shown once a chunk has finished)
  const eta = (() => {
    if (!run || run.stage === "refining" || !run.firstDoneAt || run.done <= 0 || run.done >= run.total) return null;
    const per = (now - run.started) / run.done;
    const left = Math.max(0, per * (run.total - run.done));
    return left < 45000 ? x.etaSoon : fmt(x.eta, { m: Math.max(1, Math.round(left / 60000)) });
  })();
  const waitLeft = run?.waitUntil ? Math.max(0, Math.ceil((run.waitUntil - now) / 1000)) : 0;

  // Render only after settings are read from this browser (no server/client mismatch, no flash).
  if (!hydrated) return <div className="shell" aria-busy="true" />;

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label={t.appName}>
          <Logo draw busy={busy} />
          <span className="brand-name">
            {uiLang === "ar" ? "إنسان" : "Insan"}
            <span>{uiLang === "ar" ? "Insan" : "إنسان"}</span>
          </span>
        </a>
        <button className="btn hide-sm" onClick={() => setDialog("palette")} aria-label={t.commandPalette}>
          <IconCommand size={16} /> <span className="kbd">{MOD} K</span>
        </button>
        {canInstall && (
          <button className="btn hide-sm" onClick={install}>
            <IconInstall size={16} /> {d.install}
          </button>
        )}
        <button className="btn btn-icon" onClick={() => setDialog("history")} aria-label={t.history} title={t.history}>
          <IconHistory />
        </button>
        <button className="btn btn-icon" onClick={() => store.set({ theme: isDark ? "light" : "dark" })} aria-label={t.toggleTheme} title={t.toggleTheme}>
          {isDark ? <IconSun /> : <IconMoon />}
        </button>
        <select className="btn btn-line" style={{ paddingInline: 8 }} value={uiLang} onChange={(e) => setUi(e.target.value as UILang)} aria-label={t.switchLang}>
          <option value="en">EN</option>
          <option value="fr">FR</option>
          <option value="ar">ع</option>
        </select>
        <button className="btn btn-icon" onClick={() => setDialog("settings")} aria-label={t.settings} title={t.settings}>
          <IconSettings />
        </button>
      </header>
      {!online && (
        <div className="offline-bar" role="status">
          <IconOffline size={16} /> {d.offline}
        </div>
      )}
      {proc ? (
        <div className="update-bar proc-bar" role="region" aria-label={t.procTitle}>
          <Logo size={22} busy={busy} />
          <div className="update-text">
            <span>{busy ? t.procWorking : outputText.trim() ? (proc.readOnly ? t.procReadOnly : t.procReady) : t.procTitle}</span>
          </div>
          <div className="update-actions">
            {proc.readOnly ? (
              <button
                className="btn btn-primary"
                disabled={busy || !outputText.trim()}
                onClick={async () => {
                  if (!(await nativeCopy(outputText))) await copyText(outputText);
                  haptic("success");
                  void finishProcessText();
                }}
              >
                <IconCopy size={16} /> {t.procCopy}
              </button>
            ) : (
              <button
                className="btn btn-primary"
                disabled={busy || !outputText.trim()}
                onClick={() => {
                  haptic("success");
                  void finishProcessText(outputText);
                }}
              >
                <IconCheck size={16} /> {t.procReplace}
              </button>
            )}
            <button
              className="btn"
              onClick={() => {
                stop();
                void finishProcessText();
              }}
            >
              {t.procCancel}
            </button>
          </div>
        </div>
      ) : (
        <UpdateBanner t={t} />
      )}

      <div className="modebar">
        <div className="modes" role="toolbar" aria-label={t.modes}>
          {MODES.map((m) => (
            <button key={m} className="mode" aria-pressed={options.mode === m} title={MODE_HINTS[uiLang][m]} onClick={() => pickMode(m as Mode)}>
              {MODE_LABELS[uiLang][m]}
            </button>
          ))}
        </div>
        <label className="intensity">
          <span className="hide-sm">{t.lightTouch}</span>
          <input type="range" min={1} max={5} step={1} value={options.intensity} aria-label={t.intensity} aria-valuetext={`${options.intensity} / 5`} onChange={(e) => setOptions({ intensity: Number(e.target.value) })} />
          <span className="hide-sm">{t.fullRewrite}</span>
        </label>
        <button className={`btn ${tuneOpen ? "btn-line" : ""}`} aria-expanded={tuneOpen} onClick={() => setTuneOpen((o) => !o)}>
          <IconSliders size={16} /> {mobile ? d.options : t.tune}
        </button>
        {mobile && <ScorePill d={d} inRes={det.inRes} outRes={det.outRes} checking={det.checking} onOpen={() => setReportOpen(true)} />}
      </div>

      <main className={`workspace${tuneOpen ? " with-tune" : ""}`} data-tab={tab}>
        <div className="seg-ctl mobile-tabs" role="tablist">
          <button role="tab" aria-pressed={tab === "input"} aria-selected={tab === "input"} onClick={() => setTab("input")}>{t.original}</button>
          <button role="tab" aria-pressed={tab === "output"} aria-selected={tab === "output"} onClick={() => setTab("output")}>{t.rewrite}</button>
          <button role="tab" aria-pressed={tab === "diff"} aria-selected={tab === "diff"} onClick={() => setTab("diff")} disabled={!doc}>{d.diffTab}</button>
        </div>

        {/* ---------- input ---------- */}
        <section
          className="pane pane-input"
          aria-label={t.original}
          data-dragging={dragging || undefined}
          onDragEnter={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            dragDepth.current++;
            setDragging(true);
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDragLeave={() => {
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (!dragDepth.current) setDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            dragDepth.current = 0;
            setDragging(false);
            onFile(e.dataTransfer.files[0]);
          }}
        >
          {dragging && (
            <div className="drop-zone" aria-hidden="true">
              <div className="drop-card">
                <span className="drop-icon"><IconFile size={30} /></span>
                <strong>{x.dropTitle}</strong>
                <span>{x.dropBody}</span>
              </div>
            </div>
          )}
          <div className="pane-head">
            <div className="pane-title">{t.original}</div>
            <input ref={fileRef} type="file" hidden accept=".txt,.md,.markdown,.docx,.pdf,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
            <button className="btn" onClick={() => fileRef.current?.click()} title=".docx .pdf .txt .md" disabled={!!importing || busy}>
              <IconUpload size={16} /> <span className="hide-sm">{t.importFile}</span>
            </button>
            <button className="btn btn-icon" onClick={() => { setInput(""); setFile(null); inputRef.current?.focus(); }} disabled={!input} aria-label={t.clear} title={t.clear}>
              <IconTrash size={16} />
            </button>
          </div>
          {importing && (
            <div className="file-card" data-loading role="status">
              <span className="file-icon"><IconFile size={20} /></span>
              <div className="grow">
                <strong><bdi>{importing.n ? fmt(x.readingPages, { p: importing.p ?? 0, n: importing.n }) : fmt(x.reading, { name: importing.name })}</bdi></strong>
                <div className="file-bar"><i style={{ width: importing.n ? `${((importing.p ?? 0) / importing.n) * 100}%` : "35%" }} data-indeterminate={!importing.n || undefined} /></div>
              </div>
            </div>
          )}
          {file && !importing && input.trim() && (
            <div className="file-card" data-kind={file.kind}>
              <span className="file-icon" data-kind={file.kind}>{file.kind === "docx" ? "W" : file.kind === "pdf" ? "PDF" : <IconFile size={18} />}</span>
              <div className="grow">
                <strong><bdi>{file.name}</bdi></strong>
                <span className="file-meta">
                  {[file.pages ? fmt(x.filePages, { n: file.pages }) : "", fmt(x.fileWords, { w: words.toLocaleString(uiLang) })].filter(Boolean).join(" · ")}
                </span>
                {file.kept > 0 && <span className="file-meta">{fmt(x.fileKept, { n: file.kept })}</span>}
                {file.docx && <span className="file-meta" data-tone={sameLayout ? "ok" : "warn"}>{sameLayout ? x.fileLayout : x.fileEdited}</span>}
              </div>
              <button className="btn btn-icon" onClick={() => setFile(null)} aria-label={x.fileDetach} title={x.fileDetach}><IconX size={15} /></button>
            </div>
          )}
          {words > 1500 && (
            <div className="notice warn" role="note" dir="auto">
              {words > 20000 && !file ? fmt(t.veryLongText, { w: words.toLocaleString(uiLang) }) : chunkConcurrency(provider) > 1 ? fmt(x.importLong, { w: words.toLocaleString(uiLang), n: parts }) : fmt(t.longText, { n: parts })}
            </div>
          )}
          <div className="pane-body">
            <InputEditor ref={inputRef} value={input} onChange={setInput} lang={lang} placeholder={t.inputPlaceholder} hits={showAi ? before?.aiHits ?? null : null} heat={showAi ? null : inHeat} disabled={busy} label={t.original} />
            {!input && (
              <div style={{ position: "absolute", insetInline: 26, bottom: 22, zIndex: 2, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="help" style={{ margin: 0 }}>{t.tryASample}</span>
                {(["en", "fr", "ar"] as const).map((l) => (
                  <button key={l} className="btn btn-line" style={{ height: 28 }} onClick={() => setInput(SAMPLES[l])}>
                    {t[`sample${l[0].toUpperCase()}${l[1]}` as "sampleEn"]}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="pane-foot">
            <div className="stats" aria-live="polite">
              <span>{words.toLocaleString(uiLang)} {t.words}</span>
              <span className="hide-sm">{input.length.toLocaleString(uiLang)} {t.chars}</span>
              <span>{Math.max(words ? 1 : 0, Math.round(before?.readingMinutes ?? 0))} {t.minRead}</span>
            </div>
            {busy ? (
              <button className="btn btn-primary" onClick={stop}>
                <IconStop size={16} /> {t.stop} <span className="kbd hide-sm">Esc</span>
              </button>
            ) : (
              <button className="btn btn-primary" onClick={humanize} disabled={!input.trim()}>
                <IconSpark size={16} /> {t.humanize} <span className="kbd hide-sm">{MOD} ↵</span>
              </button>
            )}
          </div>
        </section>

        {/* ---------- output ---------- */}
        <section className="pane pane-output" aria-label={t.rewrite}>
          <div className="pane-head">
            <div className="pane-title">
              <span className="pane-title-text">{t.rewrite}</span>
              {verdict && meaning && !busy && (
                <button
                  className="chip meaning-chip"
                  data-v={verdict}
                  onClick={() => setMeaningOpen((o) => !o)}
                  aria-expanded={meaningOpen}
                  aria-controls="meaning-report"
                >
                  {verdict === "warn" ? <IconAlert size={13} /> : <IconCheck size={13} />}
                  <span>
                    {verdict === "warn"
                      ? fmt(t.meaningReview, { n: meaning.left.length })
                      : verdict === "repaired"
                        ? fmt(t.meaningFixedN, { n: meaning.fixed.length })
                        : t.meaningKept}
                  </span>
                </button>
              )}
            </div>
            <button className="btn btn-icon" onClick={undo} disabled={!past.length || busy} aria-label={t.undo} title={`${t.undo} (${MOD} Z)`}>
              <IconUndo size={17} />
            </button>
            <button className="btn btn-icon" onClick={redo} disabled={!future.length || busy} aria-label={t.redo} title={`${t.redo} (${MOD} ⇧ Z)`}>
              <IconRedo size={17} />
            </button>
            <button className={`btn btn-icon ${showHeat ? "btn-line" : ""}`} onClick={() => setShowHeat((v) => !v)} aria-pressed={showHeat} aria-label={d.heatmap} title={d.heatmapHint}>
              <IconScan size={16} />
            </button>
            <button className={`btn hide-sm ${view === "diff" ? "btn-line" : ""}`} onClick={() => setView(view === "diff" ? "clean" : "diff")} disabled={!doc || busy || editing !== null} aria-pressed={view === "diff"}>
              <IconDiff size={16} /> <span className="hide-sm">{t.diff}</span>
            </button>
            <button className="btn btn-icon" onClick={() => (editing === null ? setEditing(outputText) : (commit(buildDoc(input, editing)), setEditing(null)))} disabled={!doc || busy} aria-label={editing === null ? t.editText : t.doneEditing} title={editing === null ? t.editText : t.doneEditing} aria-pressed={editing !== null}>
              {editing === null ? <IconEdit size={16} /> : <IconCheck size={16} />}
            </button>
          </div>
          {meaningOpen && meaning && verdict && !busy && (
            <div id="meaning-report" className={`notice meaning-report ${verdict === "warn" ? "warn" : ""}`} role="region" aria-label={t.meaningTitle}>
              <div className="grow">
                {!meaning.fixed.length && !meaning.left.length && <p><strong>{meaning.full ? t.meaningNothing : t.meaningLocalOnly}</strong></p>}
                {meaning.fixed.length > 0 && (
                  <>
                    <p><strong>{t.meaningFixedHead}</strong></p>
                    <ul>{meaning.fixed.map((x, i) => <li key={i}><span className="chip">{issueLabel(t, x.kind, true)}</span> <bdi>{x.kind === "structure" ? t.issueStructure : x.detail}</bdi></li>)}</ul>
                  </>
                )}
                {meaning.left.length > 0 && (
                  <>
                    <p><strong>{t.meaningLeftHead}</strong></p>
                    <ul>{meaning.left.map((x, i) => <li key={i}><span className="chip">{issueLabel(t, x.kind, false)}</span> <bdi>{x.kind === "structure" ? t.issueStructure : x.detail}</bdi></li>)}</ul>
                  </>
                )}
                {meaning.kept.length > 0 && (
                  <p className="help">
                    {fmt(t.meaningKeptItems, { n: meaning.kept.length })} <bdi>{meaning.kept.slice(0, 12).join(" · ")}</bdi>
                    {meaning.kept.length > 12 ? " …" : ""}
                  </p>
                )}
                {meaning.full && meaning.fixed.length + meaning.left.length === 0 && <p className="help">{t.meaningHow}</p>}
              </div>
              <button className="btn btn-icon" onClick={() => setMeaningOpen(false)} aria-label={t.close}><IconX size={16} /></button>
            </div>
          )}
          {busy && run && (
            <>
              <div className="progress" aria-hidden="true">
                <i
                  style={{
                    width: `${
                      run.stage === "refining"
                        ? 100
                        : run.stage === "analyzing"
                          ? 4
                          : Math.min(99, ((run.done + 0.35 * Math.min(chunkConcurrency(provider), run.total - run.done)) / Math.max(1, run.total)) * 100)
                    }%`,
                  }}
                />
              </div>
              <div className="stages run-stages" role="status">
                {stageOrder
                  .filter((s) => (s !== "verifying" || options.verify) && (s !== "polishing" || options.polish) && (s !== "refining" || refineShown))
                  .map((s) => {
                    const cur = run.stage === "repairing" ? "verifying" : run.stage;
                    // with parallel chunks, rewriting/checking/polishing overlap: they all stay "active" until the last chunk is done
                    const chunkStage = s === "rewriting" || s === "verifying" || s === "polishing";
                    const inChunks = cur !== "analyzing" && cur !== "refining" && run.done < run.total;
                    const state =
                      s === cur || (chunkStage && inChunks && stageOrder.indexOf(s) <= stageOrder.indexOf(cur as PipelineStage))
                        ? "active"
                        : stageOrder.indexOf(s) < stageOrder.indexOf(cur as PipelineStage) || (chunkStage && cur === "refining")
                          ? "done"
                          : "todo";
                    return (
                      <span className="stage" data-state={state} key={s}>
                        <span className="dot" />
                        {s === cur && run.stage === "repairing" ? t.stageRepairing : stageLabel[s]}
                      </span>
                    );
                  })}
                <span className="run-meta">
                  {waitLeft > 0
                    ? fmt(x.waitingLimit, { s: waitLeft })
                    : run.stage === "refining"
                      ? run.score !== undefined
                        ? fmt(x.refineRound, { r: run.round ?? 1, s: run.score, t: options.target })
                        : x.refineCheck
                      : run.total > 1 && run.stage !== "analyzing"
                        ? [fmt(x.partsDone, { d: run.done, n: run.total }), eta].filter(Boolean).join(" · ")
                        : ""}
                </span>
              </div>
            </>
          )}
          {rehum && (
            <div className="stages" style={{ padding: "8px 16px 0" }} role="status">
              <span className="stage" data-state="active"><span className="dot" />{fmt(d.rehumanizing, { n: rehum.n, total: rehum.total })}</span>
            </div>
          )}
          {error && (
            <div className={`notice ${error.code === "aborted" ? "" : "error"}`} role="alert">
              <IconAlert size={16} />
              <div className="grow" dir="auto">
                {error.code === "rate_limit" ? fmt(t.err_rate_limit, { s: retryIn }) : error.code === "quota" && resumeAt && isGemini(provider.baseUrl) ? fmt(x.quotaUsed, { t: clock(resumeAt) }) : errText(error)}
                {saved && saved.done > 0 && input === saved.input && <> {fmt(x.partsSaved, { d: saved.done, n: saved.total })}</>}
                {error.code === "quota" && resumeAt > 0 && <> {x.quotaAuto}</>}
              </div>
              {(error.code === "auth" || error.code === "no_key" || error.code === "network" || error.code === "cors" || error.code === "quota") && (
                <button className="btn btn-line" onClick={() => setDialog("settings")}>{t.openSettings}</button>
              )}
              {error.code !== "aborted" && error.code !== "auth" && error.code !== "no_key" && (
                <button className="btn btn-line" disabled={error.code === "rate_limit" && retryIn > 0} onClick={humanize}>{error.code === "quota" ? x.continueRun : t.retry}</button>
              )}
            </div>
          )}
          {saved && !busy && (!error || input !== saved.input) && (
            <div className="notice warn resume" role="status">
              <IconHistory size={16} />
              <div className="grow" dir="auto">
                <strong>{x.unfinished}</strong>{" "}
                {saved.file && <><bdi>{saved.file.name}</bdi> · </>}
                {saved.done > 0 && fmt(x.partsSaved, { d: saved.done, n: saved.total })}
                {saved.resumeAt && saved.resumeAt > Date.now() ? <> {fmt(x.renewsAt, { t: clock(saved.resumeAt) })}</> : null}
              </div>
              <button className="btn btn-primary" onClick={continueSaved} disabled={!hasModel}>{x.continueRun}</button>
              <button className="btn btn-icon" onClick={discardSaved} aria-label={x.discardRun} title={x.discardRun}><IconX size={16} /></button>
            </div>
          )}
          <div className="pane-body" ref={outRef}>
            {editing !== null ? (
              <div className="editor" data-lang={lang}>
                <textarea dir="auto" value={editing} onChange={(e) => setEditing(e.target.value)} aria-label={t.rewrite} autoFocus />
              </div>
            ) : doc || streaming !== null ? (
              <OutputView
                doc={doc}
                streaming={streaming}
                view={mobile && tab === "diff" ? "diff" : view}
                input={input}
                heat={heat}
                locked={locked}
                lang={lang}
                activeId={pop?.kind === "seg" ? pop.id : null}
                showAi={showAi}
                variantsLabel={t.paragraphVariants}
                onSeg={onSeg}
                onParaVariants={onParaVariants}
              />
            ) : !hasModel ? (
              <Onboarding
                t={t}
                x={x}
                onMore={(which) => {
                  if (which === "claude") store.setProvider({ kind: "anthropic", model: "claude-opus-5-5" });
                  if (which === "ollama") store.setProvider({ kind: "openai", baseUrl: "http://localhost:11434/v1", model: "qwen3.5:4b", noThink: true });
                  setDialog("settings");
                }}
              />
            ) : (
              <div className="empty">
                <PulseLine />
                <h2>{t.outputEmptyTitle}</h2>
                <p>{t.outputEmptyBody}</p>
              </div>
            )}
          </div>
          <div className="pane-foot">
            <div className="stats">
              {after && (
                <>
                  <span>{after.words.toLocaleString(uiLang)} {t.words}</span>
                  <span className="hide-sm">{outputText.length.toLocaleString(uiLang)} {t.chars}</span>
                  {before && before.words > 0 && (
                    <span dir="ltr">{after.words >= before.words ? "+" : ""}{Math.round(((after.words - before.words) / before.words) * 100)}%</span>
                  )}
                </>
              )}
            </div>
            {doc && !busy && (
              <button className="btn" onClick={humanize} disabled={!input.trim()} title={t.regenerateHint}>
                <IconRedo size={16} /> <span className="hide-sm">{t.regenerateAll}</span>
              </button>
            )}
            {sameLayout && doc && !busy && (
              <button className="btn btn-primary btn-docx" onClick={exportSameLayout} title={file ? fmt(x.exportSameLayout, { name: file.name }) : undefined}>
                <IconDownload size={16} /> {x.downloadReport}
              </button>
            )}
            <button className="btn" onClick={copyOut} disabled={!doc || busy}>
              <IconCopy size={16} /> {t.copy}
            </button>
            <button className="btn btn-icon" onClick={share} disabled={!doc || busy} aria-label={d.share} title={d.share}>
              <IconShare size={16} />
            </button>
            <div style={{ position: "relative" }}>
              <button className="btn btn-line" onClick={() => setExportOpen((o) => !o)} disabled={!doc || busy} aria-haspopup="menu" aria-expanded={exportOpen}>
                <IconDownload size={16} /> {t.export}
              </button>
              {exportOpen && (
                <div className="menu" role="menu" onMouseLeave={() => setExportOpen(false)}>
                  {sameLayout && file && (
                    <button role="menuitem" className="menu-strong" onClick={exportSameLayout}>
                      <IconFile size={16} /> <bdi>{fmt(x.exportSameLayout, { name: file.name })}</bdi>
                    </button>
                  )}
                  {(["txt", "md", "docx", "pdf"] as const).map((k) => (
                    <button key={k} role="menuitem" onClick={() => doExport(k)}>
                      {t[`export${k[0].toUpperCase()}${k.slice(1)}` as "exportTxt"]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {tuneOpen && !mobile && <TunePanel t={t} ui={uiLang} onClose={() => setTuneOpen(false)} />}

        {!mobile && (
          <ScoreCard
            d={d}
            ui={uiLang}
            inRes={det.inRes}
            outRes={det.outRes}
            checking={det.checking}
            error={det.error}
            canCheck={!!(input.trim() || outputText.trim()) && !busy}
            onCheck={checkAi}
            onReport={() => setReportOpen(true)}
            sourceLabel={sourceLabel}
          />
        )}

        <ReportPanel t={t} before={before} after={after} showAi={showAi} onToggleAi={setShowAi} />
      </main>

      <p className="foot-note">{t.privacyLine}</p>

      {/* ---------- popovers ---------- */}
      {pop && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 39 }} onMouseDown={() => setPop(null)} />
          <div className="popover" style={popStyle(pop.rect)} role="dialog" aria-label={pop.kind === "para" ? t.paragraphVariants : t.alternatives}>
            {pop.kind === "seg" && segInfo && (
              <>
                <div className="pop-label">{segInfo.seg.orig ? t.originalSentence : t.newlyWritten}</div>
                {segInfo.seg.orig && <div className="pop-orig" dir="auto">{segInfo.seg.orig}</div>}
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  <button className="btn btn-line" onClick={() => { commit(updateSeg(doc!, pop.id, { status: "accepted" })); setPop(null); }}>
                    <IconCheck size={16} /> {t.keep}
                  </button>
                  {segInfo.seg.orig && segInfo.seg.orig !== segInfo.seg.text && (
                    <button className="btn btn-line" onClick={() => { commit(updateSeg(doc!, pop.id, { text: segInfo.seg.orig, status: "rejected" })); setPop(null); }}>
                      <IconRevert size={16} /> {t.revert}
                    </button>
                  )}
                  <button className="btn btn-line" disabled={alts === "loading"} onClick={() => { const c = context([pop.id]); loadAlts("sentence", c.target, c.before, c.after); }}>
                    <IconSpark size={16} /> {t.alternatives}
                  </button>
                  <button
                    className="btn btn-line"
                    disabled={alts === "loading" || locked.has(pop.id)}
                    onClick={async () => {
                      setAlts("loading");
                      try {
                        const a = await rewriteOne(pop.id, doc!);
                        if (a) commit(updateSeg(doc!, pop.id, { text: a, status: "edited" }));
                        setPop(null);
                        setAlts(null);
                        haptic();
                      } catch (e) {
                        setAlts({ error: errText(e) });
                      }
                    }}
                  >
                    <IconScan size={16} /> {d.rehumanizeOne}
                  </button>
                  <button
                    className="btn btn-line"
                    aria-pressed={locked.has(pop.id)}
                    onClick={() => {
                      const id = pop.id;
                      const was = locked.has(id);
                      setLocked((l) => {
                        const n = new Set(l);
                        if (was) n.delete(id);
                        else n.add(id);
                        return n;
                      });
                      if (!was) toast(d.locked);
                      setPop(null);
                    }}
                  >
                    <IconLock size={16} /> {locked.has(pop.id) ? d.unlock : d.lock}
                  </button>
                </div>
                {heat?.get(pop.id) && <p className="help" style={{ marginTop: 8 }}>{heat.get(pop.id)!.tip}</p>}
              </>
            )}
            {pop.kind === "sel" && (
              <button className="btn btn-line" disabled={alts === "loading"} onClick={() => { const c = context(pop.ids); loadAlts("sentence", c.target, c.before, c.after); }}>
                <IconSpark size={16} /> {t.regenerate}
              </button>
            )}
            {pop.kind === "para" && <div className="pop-label">{t.paragraphVariants}</div>}
            {alts === "loading" && <p className="help" role="status">{t.loadingAlts}</p>}
            {alts && typeof alts === "object" && !Array.isArray(alts) && <p className="help" style={{ color: "var(--del)" }} role="alert">{alts.error}</p>}
            {Array.isArray(alts) &&
              alts.map((a, i) => (
                <button
                  key={i}
                  className="alt"
                  dir="auto"
                  onClick={() => {
                    if (pop.kind === "seg") applyToSegs([pop.id], a);
                    else if (pop.kind === "sel") applyToSegs(pop.ids, a);
                    else if (pop.kind === "para" && doc) commit(replaceParagraph(doc, pop.p, a));
                    setPop(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  {a}
                </button>
              ))}
          </div>
        </>
      )}

      {/* ---------- dialogs ---------- */}
      {dialog === "settings" && (
        <SettingsDialog
          t={t}
          errText={errText}
          onClose={() => setDialog(null)}
          onWiped={() => {
            setInput("");
            setDoc(null);
            setPast([]);
            setFuture([]);
            setError(null);
            setVerdict(null);
            toast(STRINGS[useStore.getState().uiLang].wiped);
          }}
        />
      )}
      {dialog === "history" && (
        <HistoryDialog
          t={t}
          ui={uiLang}
          enabled={store.saveHistory}
          onClose={() => setDialog(null)}
          onOpen={(h: HistoryItem) => {
            setInput(h.input);
            commit(buildDoc(h.input, h.output));
            setDialog(null);
          }}
        />
      )}
      {dialog === "palette" && <CommandPalette t={t} commands={commands} onClose={() => setDialog(null)} />}
      {dialog === "shortcuts" && (
        <Dialog title={t.shortcuts} onClose={() => setDialog(null)} closeLabel={t.close}>
          <div className="dialog-body">
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <tbody>
                {[
                  [t.humanize, `${MOD} ↵`],
                  [t.stop, "Esc"],
                  [t.commandPalette, `${MOD} K`],
                  [t.diff, `${MOD} ⇧ D`],
                  [t.copy, `${MOD} ⇧ C`],
                  [t.undo, `${MOD} Z`],
                  [t.redo, `${MOD} ⇧ Z`],
                  [t.settings, `${MOD} ,`],
                  [t.modes, "Alt 1–9"],
                  [t.shortcuts, `${MOD} /`],
                ].map(([a, k]) => (
                  <tr key={a} style={{ borderBottom: "1px solid var(--line)" }}>
                    <td style={{ padding: "8px 0" }}>{a}</td>
                    <td style={{ textAlign: "end" }}><span className="kbd">{k}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Dialog>
      )}

      {reportOpen && (
        <DetectReport
          d={d}
          ui={uiLang}
          closeLabel={t.close}
          inRes={det.inRes}
          outRes={det.outRes}
          threshold={store.detect.threshold}
          onThreshold={(n) => store.setDetect({ threshold: n })}
          onRehumanize={doc ? rehumanizeFlagged : null}
          busy={busy}
          onExport={exportReport}
          onClose={() => setReportOpen(false)}
          onJump={() => {
            setReportOpen(false);
            setShowHeat(true);
            setTab(doc ? "output" : "input");
          }}
          sourceLabel={sourceLabel}
        />
      )}
      {tuneOpen && mobile && (
        <Sheet title={d.options} onClose={() => setTuneOpen(false)} closeLabel={t.close}>
          <TunePanel t={t} ui={uiLang} onClose={() => setTuneOpen(false)} embedded />
        </Sheet>
      )}
      {iosGuide && (
        <Dialog title={d.installIosTitle} onClose={() => setIosGuide(false)} closeLabel={t.close}>
          <ol className="dialog-body ios-steps">
            <li><IconShare size={18} /> {d.installIos1}</li>
            <li><IconInstall size={18} /> {d.installIos2}</li>
            <li><IconCheck size={18} /> {d.installIos3}</li>
          </ol>
        </Dialog>
      )}

      {mobile && (
        <nav className="action-bar" aria-label={t.appName}>
          {busy ? (
            <button className="btn btn-primary" onClick={stop}>
              <IconStop size={18} /> {t.stop}
            </button>
          ) : (
            <button className="btn btn-primary" onClick={humanize} disabled={!input.trim()}>
              <IconSpark size={18} /> {t.humanize}
            </button>
          )}
          {sameLayout && doc && !busy ? (
            <button className="btn btn-line" onClick={exportSameLayout}>
              <IconDownload size={18} /> Word
            </button>
          ) : (
            <button className="btn btn-line" onClick={() => { checkAi(); setReportOpen(true); }} disabled={(!input.trim() && !outputText) || det.checking}>
              <IconScan size={18} /> {d.checkAi}
            </button>
          )}
          <button className="btn btn-line btn-icon" onClick={copyOut} disabled={!doc || busy} aria-label={t.copy}>
            <IconCopy size={18} />
          </button>
          <button className="btn btn-line btn-icon" onClick={share} disabled={(!doc && !input) || busy} aria-label={d.share}>
            <IconShare size={18} />
          </button>
        </nav>
      )}

      <div className="toast-wrap" aria-live="polite">
        {toasts.map((x) => (
          <div className="toast" key={x.id}>{x.text}</div>
        ))}
      </div>
    </div>
  );
}
