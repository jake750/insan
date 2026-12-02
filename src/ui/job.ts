"use client";
// An unfinished long rewrite, kept on this device (IndexedDB) so that closing the app, a crash or a used-up
// daily limit never costs a finished part. It is deleted when the rewrite finishes, after a week, when the
// user discards it, and by panic wipe.
import { openDB, type IDBPDatabase } from "idb";
import type { DocxSource } from "../engine/docx";
import type { FinishedChunk } from "../engine/pipeline";

/** The file the text came from; a .docx keeps its original so the result can go back into the same layout. */
export interface FileInfo {
  name: string;
  kind: "txt" | "md" | "docx" | "pdf";
  pages?: number;
  kept: number;
  docx?: DocxSource;
}

export interface Job {
  savedAt: number;
  input: string;
  file: FileInfo | null;
  done: number;
  total: number;
  /** when the provider's daily limit renews, if that is what stopped it */
  resumeAt?: number;
}

const WEEK = 7 * 24 * 60 * 60 * 1000;

let dbp: Promise<IDBPDatabase> | null = null;
const db = () =>
  (dbp ??= openDB("insan-job", 1, {
    upgrade(d) {
      d.createObjectStore("job");
      d.createObjectStore("parts");
    },
  }));

// one write after another, and a failing store (private window, full disk) never disturbs the rewrite
let chain: Promise<unknown> = Promise.resolve();
const queue = <T,>(fn: (d: IDBPDatabase) => Promise<T>): Promise<T | undefined> => {
  const next = chain.then(async () => fn(await db())).catch(() => undefined);
  chain = next;
  return next;
};

/** Remember what is being rewritten (or update how far it is). */
export const saveJob = (job: Job) => queue((d) => d.put("job", job, "current"));

export const clearJob = () =>
  queue(async (d) => {
    await d.clear("job");
    await d.clear("parts");
  });

/** The unfinished rewrite of an earlier session, with its finished parts. */
export const loadJob = () =>
  queue(async (d) => {
    const job = (await d.get("job", "current")) as Job | undefined;
    if (!job || Date.now() - job.savedAt > WEEK) {
      if (job) await Promise.all([d.clear("job"), d.clear("parts")]);
      return null;
    }
    const [keys, values] = await Promise.all([d.getAllKeys("parts"), d.getAll("parts")]);
    return { job, parts: keys.map((k, i) => [String(k), values[i] as FinishedChunk] as const) };
  });

/** Called by panic wipe so the database can be deleted. */
export function closeJobs() {
  dbp?.then((d) => d.close()).catch(() => {});
  dbp = null;
}

/** The finished parts of a long text; each one is also written to this device. */
export class PartCache extends Map<string, FinishedChunk> {
  override set(key: string, value: FinishedChunk) {
    super.set(key, value);
    void queue((d) => d.put("parts", value, key));
    return this;
  }
  /** Parts read back from this device. */
  restore(parts: readonly (readonly [string, FinishedChunk])[]) {
    for (const [k, v] of parts) super.set(k, v);
  }
}
