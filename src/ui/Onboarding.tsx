"use client";
// First run: get a free Gemini key without leaving Insan. Google AI Studio opens over the app (in-app
// browser tab on the phone, a popup on the computer); when the user comes back, the key is picked up from
// the clipboard, checked with one tiny request, saved, and the app is ready. Pasting by hand still works.
import { useCallback, useEffect, useRef, useState } from "react";
import { checkGeminiKey } from "../engine/providers";
import { findGeminiKey, GEMINI } from "../engine/types";
import { canReadClipboard, closeOver, haptic, onReturn, openOver, readClipboard } from "../native";
import type { Strings } from "./i18n";
import { IconCheck, IconClipboard, IconSpark, Logo } from "./Icons";
import { useStore } from "./store";
import type { XStrings } from "./strings-x";

type Phase = "idle" | "waiting" | "found" | "ok" | "bad" | "net" | "missing" | "paste";

export function Onboarding({ t, x, onMore }: { t: Strings; x: XStrings; onMore: (which: "claude" | "ollama" | "settings") => void }) {
  const store = useStore();
  const [phase, setPhase] = useState<Phase>("idle");
  const [key, setKey] = useState("");
  const [blocked, setBlocked] = useState(false);
  const offRef = useRef<() => void>(() => {});
  const opened = useRef(false);
  const busy = useRef(false);

  const accept = useCallback(
    async (raw: string) => {
      const k = findGeminiKey(raw);
      if (!k || busy.current) return false;
      busy.current = true;
      setKey(k);
      setPhase("found");
      const res = await checkGeminiKey(k);
      busy.current = false;
      if (res === "bad") {
        setPhase("bad");
        return true;
      }
      setPhase(res);
      haptic("success");
      void closeOver();
      // a short beat so the "works" state is seen, then the app switches to the editor
      setTimeout(() => {
        store.setProvider({ kind: "openai", baseUrl: GEMINI.baseUrl, model: GEMINI.model, noThink: false });
        store.setKey("openai", k);
      }, res === "ok" ? 650 : 1400);
      return true;
    },
    [store],
  );

  /** Back from AI Studio: look for a key on the clipboard. */
  const lookup = useCallback(async () => {
    if (!opened.current || busy.current) return;
    // the browser may not let a page read the clipboard on its own: then one tap on Paste does it
    if (!(await canReadClipboard())) return setPhase((p) => (p === "waiting" ? "paste" : p));
    const clip = await readClipboard();
    if (clip && (await accept(clip))) return;
    setPhase((p) => (p === "waiting" ? "missing" : p));
  }, [accept]);

  useEffect(() => {
    let gone = false;
    let off = () => {};
    void onReturn(() => void lookup()).then((f) => (gone ? f() : (off = f)));
    return () => {
      gone = true;
      off();
    };
  }, [lookup]);
  useEffect(() => () => offRef.current(), []); // stop watching the popup / in-app browser when this screen goes

  const open = async () => {
    haptic();
    opened.current = true;
    setPhase("waiting");
    offRef.current();
    const r = await openOver(GEMINI.keyUrl, () => void lookup());
    offRef.current = r.off;
    setBlocked(!r.opened);
  };

  const paste = async () => {
    const clip = await readClipboard(true);
    if (clip && (await accept(clip))) return;
    if (clip) setKey(clip.trim());
    setPhase("missing");
  };

  const status: Record<Phase, string> = {
    idle: "",
    waiting: x.obWaiting,
    found: x.obFound,
    ok: x.obOk,
    bad: x.obBad,
    net: x.obNet,
    missing: x.obNotFound,
    paste: x.obTapPaste,
  };
  const step = phase === "idle" ? 0 : phase === "waiting" || phase === "missing" || phase === "paste" ? 1 : phase === "found" ? 2 : 3;

  return (
    <div className="onboard" data-phase={phase}>
      <div className="ob-mark">
        <Logo size={46} draw busy={phase === "found"} />
      </div>
      <h2>{x.obTitle}</h2>
      <p className="ob-body">{x.obBody}</p>

      <ol className="ob-steps">
        {[x.obStep1, x.obStep2, x.obStep3].map((s, i) => (
          <li key={i} data-state={step > i + 1 || phase === "ok" || phase === "net" ? "done" : step === i + 1 ? "active" : "todo"} style={{ ["--i" as string]: i }}>
            <span className="ob-num">{step > i + 1 || phase === "ok" || phase === "net" ? <IconCheck size={14} /> : i + 1}</span>
            <span>{s}</span>
          </li>
        ))}
      </ol>

      <button className="btn btn-primary btn-xl ob-go" onClick={open} disabled={phase === "found" || phase === "ok"}>
        {phase === "ok" ? <IconCheck size={18} /> : <IconSpark size={18} />}
        {phase === "idle" ? x.obGet : phase === "ok" ? x.obOk : x.obReopen}
      </button>

      <p className="ob-status" role="status" aria-live="polite" data-tone={phase === "bad" || phase === "missing" ? "warn" : phase === "paste" ? "hint" : phase === "ok" ? "ok" : undefined}>
        {status[phase] && (
          <>
            {(phase === "waiting" || phase === "found") && <span className="ob-dot" aria-hidden="true" />}
            {status[phase]}
          </>
        )}
      </p>

      {blocked && (
        <p className="ob-status" data-tone="hint">
          <a className="link" href={GEMINI.keyUrl} target="_blank" rel="noopener noreferrer">{x.obOpenLink}</a>
        </p>
      )}

      <form
        className="start-key"
        onSubmit={(e) => {
          e.preventDefault();
          void accept(key).then((ok) => !ok && setPhase("bad"));
        }}
      >
        <label className="sr-only" htmlFor="quick-key">{t.apiKey}</label>
        <input
          id="quick-key"
          className="input"
          dir="ltr"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={x.obOrPaste}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            if (findGeminiKey(e.target.value)) void accept(e.target.value);
          }}
        />
        <button type="button" className={`btn btn-line${phase === "paste" ? " ob-paste-hint" : ""}`} onClick={paste}>
          <IconClipboard size={16} /> {x.obPaste}
        </button>
        <button className="btn btn-primary" type="submit" disabled={!key.trim() || phase === "found"}>
          {t.geminiStart}
        </button>
      </form>

      <details className="ob-more">
        <summary>{x.obMore}</summary>
        <div className="start-more">
          <button className="link" onClick={() => onMore("claude")}>{t.addClaudeKey}</button>
          <button className="link" onClick={() => onMore("ollama")}>{t.useOllama}</button>
          <button className="link" onClick={() => onMore("settings")}>{t.settings}</button>
        </div>
      </details>
      <p className="start-note">{x.obPrivacy}</p>
    </div>
  );
}
