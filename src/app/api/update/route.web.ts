/**
 * In-app update for the Windows app (Insan-Setup.exe), which runs this server as InsanServer.exe on
 * 127.0.0.1. Everywhere else (Vercel, `npm start`, the source-zip install) it answers { enabled: false }.
 *
 * GET                 → { enabled, version, update } so the page can tell whether it may update itself, how far
 *                       the download is, and later that the new version is running.
 * POST ?step=download → looks up the latest release itself (the page cannot choose the URL), downloads that
 *                       release's Insan-Setup-X.Y.Z.exe from this repository in the background and checks its
 *                       size and SHA-256 against what GitHub lists.
 * POST ?step=install  → starts the downloaded setup silently in a detached helper that runs the installer (which
 *                       stops this server) and starts the new server. The open window reloads once GET reports
 *                       the new version.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fetchLatest, isNewer, type Release } from "../../../update/release";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";
const isPcApp = () => process.platform === "win32" && /^InsanServer\.exe$/i.test(basename(process.execPath));

interface Update {
  phase: "downloading" | "ready" | "installing" | "error";
  version: string;
  percent: number;
  dir: string;
  setup: string;
}
let update: Update | null = null;

const shown = () => update && { phase: update.phase, version: update.version, percent: update.percent };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export function GET() {
  return json({ enabled: isPcApp(), version: VERSION, update: shown() });
}

async function download(u: Update, rel: Release) {
  try {
    const res = await fetch(rel.exe!, { redirect: "follow", signal: AbortSignal.timeout(20 * 60 * 1000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 0;
    const hash = createHash("sha256");
    let done = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        done += chunk.length;
        if (total) u.percent = Math.min(99, Math.floor((done * 100) / total));
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), count, createWriteStream(u.setup));
    if (total && done !== total) throw new Error("Download incomplete");
    if (rel.exeSha && hash.digest("hex") !== rel.exeSha) throw new Error("The downloaded file is damaged");
    u.percent = 100;
    u.phase = "ready";
  } catch {
    u.phase = "error";
    await rm(u.dir, { recursive: true, force: true }).catch(() => {});
  }
}

function install(u: Update) {
  // InsanServer.exe sits in the install folder next to launch.ps1
  const app = dirname(process.execPath);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const ps = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `Start-Sleep -Milliseconds 800`,
    `Start-Process -FilePath ${q(u.setup)} -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOCANCEL' -Wait`,
    `& ${q(join(app, "launch.ps1"))} -ServerOnly`,
    `Remove-Item -LiteralPath ${q(u.dir)} -Recurse -Force`,
  ].join("; ");
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", ps], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    cwd: tmpdir(), // not the app folder: the setup replaces it
  }).unref();
}

export async function POST(req: Request) {
  if (!isPcApp()) return json({ error: "Updates from here only work in the Windows app." }, 404);
  // only the app's own page may ask (blocks other websites from poking the local server)
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if ((site && site !== "same-origin") || (origin && host && new URL(origin).host !== host)) return json({ error: "Forbidden" }, 403);

  // a page from before the steps existed sends no step: it expects the whole update from one request
  const step = new URL(req.url).searchParams.get("step") ?? "all";
  if (step === "download" || step === "all") {
    if (update?.phase === "installing") return json({ error: "An update is already running." }, 409);
    if (update?.phase !== "downloading") {
      const rel = await fetchLatest().catch(() => null);
      if (!rel || !isNewer(rel.version, VERSION) || !rel.exe) return json({ error: "No newer version to install." }, 409);
      if (!(update?.phase === "ready" && update.version === rel.version)) {
        if (update) await rm(update.dir, { recursive: true, force: true }).catch(() => {});
        const dir = await mkdtemp(join(tmpdir(), "insan-update-"));
        update = { phase: "downloading", version: rel.version, percent: 0, dir, setup: join(dir, `Insan-Setup-${rel.version}.exe`) };
        const run = download(update, rel);
        if (step === "all") await run;
      }
    }
    if (step === "download") return json({ ok: true, update: shown() });
  }
  if (step === "install" || step === "all") {
    if (update?.phase !== "ready") return json({ error: "Download the update first." }, 409);
    update.phase = "installing";
    install(update);
    return json({ ok: true, version: update.version });
  }
  return json({ error: "Unknown step." }, 400);
}
