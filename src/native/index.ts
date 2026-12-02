// Native bridge for the Android / iOS app (Capacitor). On the web every export here is a no-op or null,
// so the same code runs in the browser, the installed PWA and the native app.
import type { HttpPost } from "../detection/types";

type Cap = { isNativePlatform: () => boolean; getPlatform: () => string; Plugins: Record<string, unknown> };
const cap = (): Cap | null => (typeof window !== "undefined" ? ((window as unknown as { Capacitor?: Cap }).Capacitor ?? null) : null);

export const isNative = () => !!cap()?.isNativePlatform();

/** Native HTTP (no CORS) for detector APIs inside the app; null on the web. */
export const nativePost: HttpPost | null =
  typeof window !== "undefined" && (window as unknown as { Capacitor?: Cap }).Capacitor?.isNativePlatform()
    ? async (url, headers, body) => {
        const { CapacitorHttp } = await import("@capacitor/core");
        const r = await CapacitorHttp.post({ url, headers, data: body, responseType: "json" });
        return { status: r.status, data: r.data };
      }
    : null;

/** Light haptic tap on key actions (native only). */
export async function haptic(kind: "light" | "success" = "light") {
  if (!isNative()) return;
  try {
    const { Haptics, ImpactStyle, NotificationType } = await import("@capacitor/haptics");
    if (kind === "success") await Haptics.notification({ type: NotificationType.Success });
    else await Haptics.impact({ style: ImpactStyle.Light });
  } catch {}
}

/** Clipboard through the native plugin when available (more reliable inside the WebView). */
export async function nativeCopy(text: string): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const { Clipboard } = await import("@capacitor/clipboard");
    await Clipboard.write({ string: text });
    return true;
  } catch {
    return false;
  }
}

/** Share the result out: native share sheet in the app, Web Share API in the browser. */
export async function shareText(text: string, title: string): Promise<"shared" | "unsupported" | "cancelled"> {
  try {
    if (isNative()) {
      const { Share } = await import("@capacitor/share");
      await Share.share({ text, title, dialogTitle: title });
      return "shared";
    }
    if (typeof navigator !== "undefined" && navigator.share) {
      await navigator.share({ text, title });
      return "shared";
    }
    return "unsupported";
  } catch {
    return "cancelled";
  }
}

/* ---------- secure key storage (Android Keystore / iOS Keychain) ---------- */

const SECURE_KEY = "insan.keys";

export async function secureGet(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
    const v = await SecureStorage.get(SECURE_KEY, false, false);
    return typeof v === "string" ? v : v == null ? null : JSON.stringify(v);
  } catch {
    return null;
  }
}
export async function secureSet(value: string | null) {
  if (!isNative()) return;
  try {
    const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
    if (value === null) await SecureStorage.remove(SECURE_KEY, false);
    else await SecureStorage.set(SECURE_KEY, value, false, false);
  } catch {}
}

/* ---------- text shared into the app (Android "Share → Insan") ---------- */

interface ShareInPlugin {
  getSharedText(): Promise<{ text?: string | null }>;
  addListener(event: "shared", cb: (d: { text?: string }) => void): Promise<{ remove: () => void }>;
}

export async function onSharedText(cb: (text: string) => void): Promise<() => void> {
  const c = cap();
  if (!c?.isNativePlatform()) return () => {};
  try {
    const { registerPlugin } = await import("@capacitor/core");
    const ShareIn = registerPlugin<ShareInPlugin>("ShareIn");
    const first = await ShareIn.getSharedText();
    if (first.text) cb(first.text);
    const h = await ShareIn.addListener("shared", (d) => d.text && cb(d.text));
    return () => h.remove();
  } catch {
    return () => {};
  }
}

/** Status bar / navigation bar colours follow the theme (Android). */
export async function themeSystemBars(dark: boolean) {
  if (!isNative()) return;
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
    await StatusBar.setBackgroundColor({ color: dark ? "#0a0f1a" : "#f1f3f8" });
  } catch {}
}

export async function hideSplash() {
  if (!isNative()) return;
  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    await SplashScreen.hide();
  } catch {}
}

/* ---------- in-app updates (Android APK from GitHub Releases) ---------- */

interface AppUpdatePlugin {
  info(o: { version?: string }): Promise<{ fromStore: boolean; canInstall: boolean; ready: boolean }>;
  download(o: { url: string; version: string; sha256?: string }): Promise<{ bytes: number }>;
  install(o: { version: string }): Promise<{ needsPermission: boolean }>;
  addListener(event: "progress", cb: (d: { percent: number }) => void): Promise<{ remove: () => void }>;
}

/**
 * A plugin of the native shell, wrapped in an object on purpose. A Capacitor plugin answers to every property
 * name, `then` included, so an async function that returns one bare never resolves: `await` takes it for a
 * promise. (That is why updates never showed up on Android up to 1.5.0.)
 */
async function nativePlugin<T>(name: string): Promise<{ plugin: T }> {
  const { registerPlugin } = await import("@capacitor/core");
  let w = registered.get(name);
  if (!w) registered.set(name, (w = { plugin: registerPlugin<T>(name) }));
  return w as { plugin: T };
}
const registered = new Map<string, { plugin: unknown }>(); // Capacitor warns about registering one twice

async function appUpdate(): Promise<{ plugin: AppUpdatePlugin } | null> {
  const c = cap();
  if (!c?.isNativePlatform() || c.getPlatform() !== "android") return null;
  return nativePlugin<AppUpdatePlugin>("AppUpdate");
}

/** Why an update could not be downloaded: "signature" means this copy was installed with another key. */
export type UpdateError = "network" | "hash" | "signature" | "old";

/**
 * Can this Android copy update itself (false on iOS, the web, and Google Play installs: Play updates them),
 * and is `version` already downloaded?
 */
export async function androidUpdateInfo(version?: string): Promise<{ self: boolean; canInstall: boolean; ready: boolean }> {
  try {
    const u = await appUpdate();
    if (!u) return { self: false, canInstall: false, ready: false };
    const i = await u.plugin.info({ version });
    return { self: !i.fromStore, canInstall: i.canInstall, ready: !!i.ready };
  } catch {
    return { self: false, canInstall: false, ready: false }; // an older native shell without the plugin
  }
}

/** Downloads and checks the APK (progress 0–100). Resolves at once when it is already there. */
export async function androidDownload(o: { url: string; version: string; sha256?: string }, onProgress: (pct: number) => void): Promise<"ready" | UpdateError> {
  const u = await appUpdate();
  if (!u) return "network";
  const h = await u.plugin.addListener("progress", (d) => onProgress(d.percent));
  try {
    await u.plugin.download(o);
    return "ready";
  } catch (e) {
    const code = (e as { code?: string })?.code;
    return code === "signature" || code === "hash" || code === "old" ? code : "network";
  } finally {
    h.remove();
  }
}

/** Opens Android's installer. "permission": the user is in Android's settings, allowing Insan to install first. */
export async function androidInstall(version: string): Promise<"installing" | "permission" | "missing"> {
  const u = await appUpdate();
  if (!u) return "missing";
  try {
    return (await u.plugin.install({ version })).needsPermission ? "permission" : "installing";
  } catch {
    return "missing";
  }
}

/* ---------- "Humanize with Insan" from another app's text-selection menu (Android) ---------- */

interface ProcessTextPlugin {
  get(): Promise<{ text: string | null; readOnly: boolean }>;
  finish(o: { text?: string }): Promise<void>;
}

const processText = () => nativePlugin<ProcessTextPlugin>("ProcessText");

/** The text selected in another app, when Insan was opened from its selection menu; otherwise null. */
export async function getProcessText(): Promise<{ text: string; readOnly: boolean } | null> {
  if (!isNative()) return null;
  try {
    const r = await (await processText()).plugin.get();
    return r.text?.trim() ? { text: r.text, readOnly: r.readOnly } : null;
  } catch {
    return null;
  }
}

/** Return to the other app: with `text`, it replaces the selection there; without, nothing changes. */
export async function finishProcessText(text?: string) {
  try {
    await (await processText()).plugin.finish(text === undefined ? {} : { text });
  } catch {}
}

/* ---------- open a page on top of the app (key setup), clipboard, coming back ---------- */

/**
 * Opens `url` over the app: an in-app browser tab (Custom Tabs / SFSafariViewController) in the native app,
 * a popup window on the web. Google sign-in works in both (it is blocked inside plain WebViews).
 * `onClosed` fires when the user comes back. Returns a function that stops listening, and whether it opened.
 */
export async function openOver(url: string, onClosed: () => void): Promise<{ off: () => void; opened: boolean }> {
  if (isNative()) {
    try {
      const { Browser } = await import("@capacitor/browser");
      const h = await Browser.addListener("browserFinished", onClosed);
      await Browser.open({ url, presentationStyle: "popover", toolbarColor: "#1d2d4e" });
      return { off: () => void h.remove(), opened: true };
    } catch {
      /* fall through to a plain window */
    }
  }
  const w = Math.min(520, screen.availWidth);
  const h = Math.min(760, screen.availHeight);
  const win = window.open(url, "insan-key", `popup=yes,width=${w},height=${h},left=${Math.max(0, (screen.availWidth - w) / 2)},top=${Math.max(0, (screen.availHeight - h) / 2)}`);
  const onFocus = () => onClosed();
  window.addEventListener("focus", onFocus);
  const id = win
    ? setInterval(() => {
        if (!win.closed) return;
        clearInterval(id);
        onClosed();
      }, 700)
    : 0;
  return {
    off: () => {
      window.removeEventListener("focus", onFocus);
      if (id) clearInterval(id);
    },
    opened: !!win, // null: the browser blocked the popup; the caller offers a plain link instead
  };
}

/** Close the in-app browser tab if it is still open (native only). */
export async function closeOver() {
  if (!isNative()) return;
  try {
    const { Browser } = await import("@capacitor/browser");
    await Browser.close();
  } catch {}
}

/**
 * What is on the clipboard, or null. In the app this reads directly (Android shows its own "pasted" notice).
 * On the web it reads silently only when the browser already allows it, unless `asked` (a tap on Paste).
 */
export async function canReadClipboard(): Promise<boolean> {
  if (isNative()) return true;
  try {
    const st = await navigator.permissions?.query({ name: "clipboard-read" as PermissionName });
    return st?.state === "granted";
  } catch {
    return false;
  }
}

export async function readClipboard(asked = false): Promise<string | null> {
  try {
    if (isNative()) {
      const { Clipboard } = await import("@capacitor/clipboard");
      const r = await Clipboard.read();
      return typeof r.value === "string" ? r.value : null;
    }
    if (!navigator.clipboard?.readText) return null;
    if (!asked) {
      const st = await navigator.permissions?.query({ name: "clipboard-read" as PermissionName }).catch(() => null);
      if (st?.state !== "granted") return null;
    }
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

/** Calls `cb` whenever the app comes back to the front (app resume, tab focus). */
export async function onReturn(cb: () => void): Promise<() => void> {
  const vis = () => document.visibilityState === "visible" && cb();
  document.addEventListener("visibilitychange", vis);
  let off = () => document.removeEventListener("visibilitychange", vis);
  if (isNative()) {
    try {
      const { App } = await import("@capacitor/app");
      const h = await App.addListener("resume", cb);
      const prev = off;
      off = () => {
        prev();
        void h.remove();
      };
    } catch {}
  }
  return off;
}

/* ---------- saving files ---------- */

/**
 * Save a generated file. The Android/iOS WebView ignores download links, so in the app the file is written
 * to the cache and handed to the share sheet (Save to Files, Drive, WhatsApp, email…). Returns false on the
 * web, where the caller uses a normal download.
 */
export async function nativeSave(blob: Blob, filename: string, title: string): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const data = await new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1] ?? "");
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
    const { uri } = await Filesystem.writeFile({ path: filename, data, directory: Directory.Cache });
    const { Share } = await import("@capacitor/share");
    await Share.share({ title, files: [uri], dialogTitle: title }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/* ---------- keep the screen on during long jobs ---------- */

let wake: { release: () => Promise<void> } | null = null;
/** Keeps the screen awake while a long report is rewritten (phones would sleep and pause the work). */
export async function keepAwake(on: boolean) {
  try {
    if (on && !wake) wake = (await (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request("screen")) ?? null;
    else if (!on && wake) {
      await wake.release();
      wake = null;
    }
  } catch {
    wake = null;
  }
}
