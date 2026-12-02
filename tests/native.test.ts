// The native bridge, run against a fake Android shell. A Capacitor plugin answers to every property name,
// `then` included, so an async function that returns a bare plugin never resolves. That kept in-app updates and
// "Humanize with Insan" from ever working on Android (1.3.0 to 1.5.0).
import { before, test } from "node:test";
import assert from "node:assert/strict";

const calls: string[] = [];
const replies: Record<string, (o: Record<string, unknown>) => unknown> = {
  "AppUpdate.info": () => ({ fromStore: false, canInstall: true, ready: false }),
  "AppUpdate.download": () => ({ bytes: 1 }),
  "AppUpdate.install": () => ({ needsPermission: true }),
  "ProcessText.get": () => ({ text: "Selected text", readOnly: false }),
  "ProcessText.finish": () => ({}),
};

let native: typeof import("../src/native");
before(async () => {
  const methods = (name: string, ...m: string[]) => ({ name, methods: [...m.map((x) => ({ name: x, rtype: "promise" })), { name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "none" }] });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = globalThis;
  g.androidBridge = {};
  g.Capacitor = {
    PluginHeaders: [methods("AppUpdate", "info", "download", "install"), methods("ProcessText", "get", "finish")],
    nativePromise: async (p: string, m: string, o: Record<string, unknown>) => {
      calls.push(`${p}.${m}`);
      return replies[`${p}.${m}`](o);
    },
    nativeCallback: () => "cb1",
  };
  await import("@capacitor/core");
  native = await import("../src/native");
});

const soon = <T>(p: Promise<T>) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("never resolved")), 3000))]);

test("the update check resolves on Android", async () => {
  assert.deepEqual(await soon(native.androidUpdateInfo("1.6.0")), { self: true, canInstall: true, ready: false });
});

test("a Play Store copy does not update itself", async () => {
  const was = replies["AppUpdate.info"];
  replies["AppUpdate.info"] = () => ({ fromStore: true, canInstall: true, ready: false });
  assert.equal((await soon(native.androidUpdateInfo())).self, false);
  replies["AppUpdate.info"] = was;
});

test("download and install reach the native plugin and report what happened", async () => {
  const o = { url: "https://github.com/jake750/insan/releases/download/v1.6.0/Insan-1.6.0-android.apk", version: "1.6.0" };
  assert.equal(await soon(native.androidDownload(o, () => {})), "ready");
  assert.equal(await soon(native.androidInstall("1.6.0")), "permission");
  for (const code of ["signature", "hash", "network"]) {
    replies["AppUpdate.download"] = () => {
      throw Object.assign(new Error("x"), { code });
    };
    assert.equal(await soon(native.androidDownload(o, () => {})), code);
  }
  replies["AppUpdate.install"] = () => {
    throw Object.assign(new Error("x"), { code: "missing" });
  };
  assert.equal(await soon(native.androidInstall("1.6.0")), "missing");
});

test("text selected in another app reaches Insan and goes back", async () => {
  assert.deepEqual(await soon(native.getProcessText()), { text: "Selected text", readOnly: false });
  await soon(native.finishProcessText("New"));
  assert.ok(calls.includes("ProcessText.finish"));
});
