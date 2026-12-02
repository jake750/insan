"use client";
// In-app updates. On Android (GitHub APK) and in the Windows app a new version is downloaded quietly, checked,
// and offered as one tap: Install. Nobody has to visit GitHub. A source install gets the setup file itself.
// The web version needs none of this: every visit already loads the latest build.
import { useCallback, useEffect, useRef, useState } from "react";
import { androidDownload, androidInstall, androidUpdateInfo, isNative, onReturn } from "../native";
import { fetchLatest, isNewer, type Release } from "../update/release";
import { Logo } from "./Icons";
import type { Strings } from "./i18n";

export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";

type Channel = "android" | "pc" | "link";
type Phase = "available" | "downloading" | "ready" | "permission" | "installing" | "error" | "signature";

const LATER_KEY = "insan.update.later";
const DAY = 24 * 60 * 60 * 1000;

function snoozed(version: string): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(LATER_KEY) || "null");
    return !!s && s.version === version && s.until > Date.now();
  } catch {
    return false;
  }
}

async function detectChannel(): Promise<Channel | null> {
  if (isNative()) return (await androidUpdateInfo()).self ? "android" : null;
  try {
    const r = await fetch("/api/update", { cache: "no-store" });
    if (r.ok && (await r.json()).enabled) return "pc";
  } catch {}
  // installed from the source zip (served on this computer): no self-update, but hand over the setup file
  return /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "link" : null;
}

/** Mobile data or "data saver": don't download before the user asks. */
function metered(): boolean {
  const c = (navigator as unknown as { connection?: { saveData?: boolean; type?: string } }).connection;
  return !!c && (!!c.saveData || c.type === "cellular");
}

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Result of a check: "found" shows the bar; "web" = the web version, which is always the latest build. */
export type CheckResult = "found" | "latest" | "offline" | "web";

// the mounted banner registers its check here, so Settings can run one on demand
let runCheck: ((manual: boolean) => Promise<CheckResult>) | null = null;

/** "Check for updates" button: checks now, even if the user chose "Later" for this version. */
export function checkForUpdates(): Promise<CheckResult> {
  return runCheck ? runCheck(true) : Promise.resolve("offline");
}

/** Coming back to the app re-checks, at most this often; a window left open re-checks every few hours. */
const RECHECK = 10 * 60 * 1000;
const IDLE_CHECK = 3 * 60 * 60 * 1000;

/** The Windows app downloads on its own server; follow it until it is done. */
async function pcDownload(onProgress: (pct: number) => void): Promise<"ready" | "error"> {
  try {
    const start = await fetch("/api/update?step=download", { method: "POST" });
    if (!start.ok) return "error";
    for (;;) {
      const u = (await (await fetch("/api/update", { cache: "no-store" })).json()).update;
      if (!u || u.phase === "error") return "error";
      if (u.phase !== "downloading") return "ready";
      onProgress(u.percent);
      await sleep(700);
    }
  } catch {
    return "error";
  }
}

export function UpdateBanner({ t }: { t: Strings }) {
  const [rel, setRel] = useState<Release | null>(null);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [phase, setPhaseState] = useState<Phase>("available");
  const [pct, setPct] = useState(0);
  /** The bar is on screen. A quiet background download keeps it off until the update is ready. */
  const [open, setOpen] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const phaseRef = useRef<Phase>("available");
  const relRef = useRef<Release | null>(null);
  const channelRef = useRef<Channel | null | undefined>(undefined);
  const lastCheck = useRef(0);
  const lastInstall = useRef(0);

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const download = useCallback(async () => {
    const r = relRef.current;
    const ch = channelRef.current;
    if (!r || phaseRef.current === "downloading" || phaseRef.current === "installing") return;
    setPhase("downloading");
    setPct(0);
    const res = ch === "android" ? await androidDownload({ url: r.apk!, version: r.version, sha256: r.apkSha }, setPct) : await pcDownload(setPct);
    setPhase(res === "ready" ? "ready" : res === "signature" ? "signature" : "error");
  }, [setPhase]);

  const install = useCallback(async () => {
    const r = relRef.current;
    // one at a time: Android reports "back in the app" twice (visibility and resume)
    if (!r || Date.now() - lastInstall.current < 1500) return;
    lastInstall.current = Date.now();
    if (channelRef.current === "android") {
      const res = await androidInstall(r.version);
      // Android may have cleared the cached file: fetch it again
      if (res === "missing") return void download();
      setPhase(res);
      return;
    }
    setPhase("installing");
    const ok = await fetch("/api/update?step=install", { method: "POST" }).then((x) => x.ok, () => false);
    if (!ok) return setPhase("error");
    // the installer stops this server and starts the new one; reload once it answers with the new version
    const started = Date.now();
    poll.current = setInterval(async () => {
      try {
        const v = await (await fetch("/api/update", { cache: "no-store" })).json();
        if (v.version === r.version) location.reload();
        // a restarted server that is still the old version: the setup did not finish
        else if (!v.update) {
          if (poll.current) clearInterval(poll.current);
          setPhase("error");
        }
      } catch {}
      if (Date.now() - started > 8 * 60 * 1000) {
        if (poll.current) clearInterval(poll.current);
        setPhase("error");
      }
    }, 2000);
  }, [download, setPhase]);

  useEffect(() => {
    const ac = new AbortController();
    let gone = false;
    const check = async (manual: boolean): Promise<CheckResult> => {
      lastCheck.current = Date.now();
      if (channelRef.current === undefined) channelRef.current = await detectChannel();
      const ch = channelRef.current;
      if (!ch) return "web";
      if (typeof navigator !== "undefined" && !navigator.onLine) return "offline";
      const r = await fetchLatest(ac.signal).catch(() => undefined);
      if (r === undefined) return "offline";
      if (!r || !isNewer(r.version, APP_VERSION)) return "latest";
      if ((ch === "android" && !r.apk) || (ch === "pc" && !r.exe)) return "latest"; // files still uploading
      const busy = phaseRef.current === "downloading" || phaseRef.current === "installing" || phaseRef.current === "permission";
      if (busy) {
        if (manual) setOpen(true);
        return "found";
      }
      const same = relRef.current?.version === r.version;
      relRef.current = r;
      setRel(r);
      setChannel(ch);
      const hush = !manual && snoozed(r.version);
      // already downloaded, or it can't be installed over this copy: just show that
      if (same && (phaseRef.current === "ready" || phaseRef.current === "signature")) {
        if (!hush) setOpen(true);
        return "found";
      }
      if (ch === "link") setPhase("available");
      else if (ch === "android" && (await androidUpdateInfo(r.version)).ready) setPhase("ready");
      else if (manual || !metered()) {
        // quiet unless the user asked; the bar appears when the update is ready to install
        if (manual) setOpen(true);
        setPhase("available");
        void download().then(() => {
          if (gone) return;
          if (manual || (!snoozed(r.version) && phaseRef.current !== "error")) setOpen(true);
        });
        return "found";
      } else setPhase("available");
      if (!hush) setOpen(true);
      return "found";
    };
    runCheck = check;
    void check(false);
    // every time Insan comes back to the front (phone app resumed, PC tab focused), look again
    const again = (after: number) => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck.current > after) void check(false);
    };
    const online = () => again(RECHECK);
    const timer = setInterval(() => again(IDLE_CHECK), 15 * 60 * 1000);
    window.addEventListener("online", online);
    let off = () => {};
    void onReturn(async () => {
      // back from Android's settings or installer
      if (phaseRef.current === "permission" && (await androidUpdateInfo()).canInstall) return void install();
      // still this version: the install was cancelled, offer it again
      if (phaseRef.current === "installing" && channelRef.current === "android" && Date.now() - lastInstall.current > 1500) setPhase("ready");
      again(RECHECK);
    }).then((f) => (gone ? f() : (off = f)));
    return () => {
      gone = true;
      runCheck = null;
      ac.abort();
      off();
      clearInterval(timer);
      window.removeEventListener("online", online);
      if (poll.current) clearInterval(poll.current);
    };
  }, [download, install, setPhase]);

  if (!rel || !channel || !open) return null;

  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, JSON.stringify({ version: rel.version, until: Date.now() + DAY }));
    } catch {}
    setOpen(false);
  };

  // asked for by hand: the install follows the download without another tap
  const updateNow = async () => {
    await download();
    if (phaseRef.current === "ready") await install();
  };

  const working = phase === "downloading" || phase === "installing";
  const msg: Record<Phase, string> = {
    available: fill(t.updateAvailable, { v: rel.version }),
    downloading: fill(t.updateDownloading, { p: pct }),
    ready: fill(t.updateReady, { v: rel.version }),
    permission: t.updateAllow,
    installing: channel === "pc" ? t.updateInstallingPc : t.updateInstallingAndroid,
    error: t.updateFailed,
    signature: fill(t.updateSignature, { v: rel.version }),
  };
  // a file to hand over, never a page to look for it on
  const file = channel === "android" ? rel.apk : /Windows/.test(navigator.userAgent) ? rel.exe : undefined;

  return (
    <div className="update-bar" role="status" aria-live="polite">
      <Logo size={22} busy={working} />
      <div className="update-text">
        <span>{msg[phase]}</span>
        {phase === "downloading" && (
          <div className="progress" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      <div className="update-actions">
        {(phase === "signature" || (phase === "available" && channel === "link")) && (
          <a className="btn btn-primary" href={file ?? rel.page} target="_blank" rel="noopener noreferrer">
            {t.updateDownload}
          </a>
        )}
        {phase === "available" && channel !== "link" && (
          <button className="btn btn-primary" onClick={updateNow}>
            {t.updateNow}
          </button>
        )}
        {(phase === "ready" || phase === "permission") && (
          <button className="btn btn-primary" onClick={() => void install()}>
            {phase === "ready" ? t.updateInstall : t.updateContinue}
          </button>
        )}
        {phase === "error" && (
          <button className="btn btn-primary" onClick={updateNow}>
            {t.updateRetry}
          </button>
        )}
        {!working && (
          <button className="btn" onClick={later}>
            {t.updateLater}
          </button>
        )}
      </div>
    </div>
  );
}
