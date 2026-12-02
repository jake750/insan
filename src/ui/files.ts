"use client";
// File import (.txt .md .docx .pdf) and export (.txt .md .docx .pdf) — all in the browser.
// Exports carry no author, title, dates or app name in their metadata.

import type { DocxSource } from "../engine/docx";
import { wordCount } from "../engine/text";

export interface Imported {
  text: string;
  kind: "txt" | "md" | "docx" | "pdf";
  /** the original .docx and its paragraph map, so the rewrite can go back into the same layout */
  docx?: DocxSource;
  pages?: number;
  /** paragraphs left untouched (TOC, captions, tables, references, cover, objects) */
  kept: number;
}

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Old callers: just the text. */
export async function importFile(file: File): Promise<string> {
  return (await importDocument(file)).text;
}

/**
 * Errors: "unsupported" (unknown type), "doc" (old binary Word file: ask for .docx),
 * "encrypted" (password-protected PDF or Word file), "scanned" (PDF without a text layer).
 */
export async function importDocument(file: File, onProgress?: (done: number, total: number) => void): Promise<Imported> {
  const name = file.name.toLowerCase();
  if (/\.(?:md|markdown)$/.test(name)) return { text: (await file.text()).replace(/\r\n?/g, "\n"), kind: "md", kept: 0 };
  if (name.endsWith(".txt") || file.type.startsWith("text/")) return { text: (await file.text()).replace(/\r\n?/g, "\n"), kind: "txt", kept: 0 };
  if (name.endsWith(".docx") || file.type === DOCX_TYPE) return importDocx(file);
  if (name.endsWith(".pdf") || file.type === "application/pdf") return importPdf(file, onProgress);
  if (name.endsWith(".doc") || file.type === "application/msword") throw new Error("doc");
  throw new Error("unsupported");
}

async function importDocx(file: File): Promise<Imported> {
  const bytes = await file.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    // an OLE container: a password-protected .docx, or an old .doc renamed
    throw new Error(new TextDecoder("utf-16le").decode(bytes).includes("EncryptedPackage") ? "encrypted" : "doc");
  }
  try {
    const { readDocx } = await import("../engine/docx");
    const src = await readDocx(bytes, file.name);
    if (src.input.trim()) return { text: src.input, kind: "docx", docx: src, kept: src.kept };
  } catch {
    /* fall back to plain text below */
  }
  const mod = await import("mammoth/mammoth.browser");
  const mammoth = mod.default ?? (mod as unknown as typeof mod.default);
  const { value } = await mammoth.extractRawText({ arrayBuffer: bytes });
  return { text: value.replace(/\n{3,}/g, "\n\n").trim(), kind: "docx", kept: 0 };
}

/* ---------------- PDF ---------------- */
// Pure layout helpers (no pdfjs), exported for tests. Coordinates are PDF user space: y grows upward.

export interface PdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
  /** font height */
  h: number;
  dir?: string;
}
export interface PdfLine {
  text: string;
  x0: number;
  x1: number;
  /** baseline */
  y: number;
  /** font height of the line's main text */
  h: number;
}
export interface PdfPage {
  lines: PdfLine[];
  /** page box: top and bottom y */
  top: number;
  bottom: number;
}

const toAscii = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

/** Group text items into lines by baseline, order them (right to left for RTL lines) and space them by gaps. */
export function groupLines(items: PdfItem[]): PdfLine[] {
  const rows: { items: PdfItem[]; y: number; h: number }[] = [];
  for (const it of [...items].sort((a, b) => b.y - a.y)) {
    const blank = !it.str.trim(); // pdfjs often emits the space between words as its own zero-height item
    const row = rows[rows.length - 1];
    const h = it.h > 0 && !blank ? it.h : (row?.h ?? 10);
    if (row && Math.abs(row.y - it.y) <= 0.5 * Math.max(row.h, h)) {
      row.items.push(it);
      if (h > row.h) {
        row.h = h; // the baseline follows the main text, not a superscript
        row.y = it.y;
      }
    } else if (!blank) rows.push({ items: [it], y: it.y, h });
  }
  return rows.map((row) => {
    const solid = row.items.filter((i) => i.str.trim());
    const rtl = solid.filter((i) => i.dir === "rtl").length > solid.length / 2;
    const its = row.items.sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
    let text = "";
    let prev: PdfItem | null = null;
    let space = false;
    const byH = new Map<number, number>();
    for (const it of its) {
      if (!it.str.trim()) {
        space = true;
        continue;
      }
      if (prev) {
        const gap = rtl ? prev.x - (it.x + it.w) : it.x - (prev.x + prev.w);
        if ((space || gap > 0.2 * row.h) && !/\s$/.test(text) && !/^\s/.test(it.str)) text += " ";
      }
      text += it.str;
      prev = it;
      space = false;
      const k = Math.round(it.h * 2) / 2;
      byH.set(k, (byH.get(k) ?? 0) + it.str.trim().length);
    }
    let h = row.h;
    let most = -1;
    for (const [k, n] of byH)
      if (n > most) {
        most = n;
        h = k;
      }
    // some fonts map the lam-alef ligature in reverse: "اإلهداء" for "الإهداء" (alef + alef + lam is never valid Arabic)
    const clean = text.replace(/\s+/g, " ").trim().replace(/ا([اأإآ])ل/g, "ال$1");
    return { text: clean, x0: Math.min(...solid.map((i) => i.x)), x1: Math.max(...solid.map((i) => i.x + i.w)), y: row.y, h };
  });
}

/** A lone page number: "12", "- 12 -", "Page 12", "12/80", "page 3 sur 80", Arabic-Indic digits, roman numerals. */
export const isPageNumber = (s: string) => {
  const t = toAscii(s).trim().toLowerCase();
  return (
    /^(?:(?:page|p\.|pg\.?|صفحة|الصفحة)\s*)?[-–—|]?\s*\d{1,4}\s*[-–—|]?(?:\s*(?:\/|sur|of|de|من)\s*\d{1,4})?$/.test(t) ||
    /^[-–—]?\s*[ivxlc]{1,7}\s*[-–—]?$/.test(t)
  );
};

const LEADER = String.raw`(?:\.{4,}|(?:\.\s){3,}\.?|…{2,}|·{4,}|_{4,})`;
const TOC_NUM = String.raw`(?:\d{1,4}|[ivxlc]{1,6})`;
const TOC_END = new RegExp(`${LEADER}\\s*${TOC_NUM}$`, "i");
const TOC_START = new RegExp(`^${TOC_NUM}\\s*${LEADER}`, "i");
/** A table-of-contents line: dot leaders followed (or, right to left, preceded) by a page number. */
export const isTocLine = (s: string) => {
  const t = toAscii(s).trim();
  return TOC_END.test(t) || TOC_START.test(t);
};

const ZONE = 0.08;

/**
 * Remove running headers/footers (lines in the top or bottom 8% of the page, or the page's first
 * or last line, whose text, digits aside, repeats on at least 40% of pages; needs 3 pages or
 * more) and lone page numbers.
 */
export function stripRunning(pages: PdfPage[]): PdfPage[] {
  const key = (s: string) => toAscii(s).replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
  const edge = (pg: PdfPage, l: PdfLine, i: number) => {
    const r = (l.y - pg.bottom) / (pg.top - pg.bottom || 1);
    return r >= 1 - ZONE || r <= ZONE || i === 0 || i === pg.lines.length - 1;
  };
  const counts = new Map<string, number>();
  if (pages.length >= 3)
    for (const pg of pages) for (const k of new Set(pg.lines.filter((l, i) => edge(pg, l, i)).map((l) => key(l.text)))) counts.set(k, (counts.get(k) ?? 0) + 1);
  const min = Math.max(2, Math.ceil(pages.length * 0.4));
  return pages.map((pg) => ({
    ...pg,
    lines: pg.lines.filter((l, i) => !(edge(pg, l, i) && ((counts.get(key(l.text)) ?? 0) >= min || isPageNumber(l.text)))),
  }));
}

/**
 * Drop table-of-contents lines: dot leaders + page number, and, on a page that is mostly such
 * lines, the first line of an entry that wraps onto the next one and entries without leaders.
 */
export function stripToc(lines: PdfLine[]): PdfLine[] {
  const toc = lines.map((l) => isTocLine(l.text));
  const tocPage = toc.filter(Boolean).length >= Math.max(3, lines.length * 0.4);
  const entryH = quantile(lines.filter((_, i) => toc[i]).map((l) => l.h), 0.5, 0);
  return lines.filter((l, i) => {
    if (toc[i]) return false;
    if (!tocPage || l.h > 1.15 * entryH) return true; // the page's own title stays

    if (/\s(?:[\d٠-٩]{1,3}|[ivxlc]{1,6})$/i.test(l.text)) return false;
    return !(toc[i + 1] && !ENDS_SENTENCE.test(l.text) && wordCount(l.text) < 20);
  });
}

const LIST_START = /^\s*(?:[-–•▪●◦■□➢➤✓✔○*]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+/i;
/** "1.2 Titre", "3.5.5 Titre", "II.2 Titre": a section heading set in the body font. */
const NUMBERED = /^(?:\d{1,2}|[IVX]{1,4})(?:\.\d{1,2}){1,4}\.?\s+\p{L}/u;
const ENDS_SENTENCE = /[.!?:؟…]["'”’»)\]]*$/;
const LATIN = "A-Za-zÀ-ÖØ-öø-ÿ";
const HYPHEN_END = new RegExp(`[${LATIN}]-$`);
const LOWER_START = /^[a-zß-öø-ÿ]/;
const LETTER_START = new RegExp(`^[${LATIN}]`);

function quantile(xs: number[], q: number, fallback: number) {
  if (!xs.length) return fallback;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * q)))];
}

/** Join two lines of one paragraph: "infor-" + "mation" → "information" (Latin only). */
function joinLine(para: string, line: string) {
  if (!para) return line;
  if (para.endsWith("\u00AD")) return para.slice(0, -1) + line; // soft hyphen
  if (HYPHEN_END.test(para) && LOWER_START.test(line)) return para.slice(0, -1) + line;
  if (HYPHEN_END.test(para) && LETTER_START.test(line)) return para + line; // "Jean-" + "Pierre"
  return `${para} ${line}`;
}

/**
 * Rebuild the text of a PDF from its lines: drops running headers/footers, page numbers and TOC
 * lines; large short lines become "# " / "## " headings; paragraphs come from vertical gaps, list
 * markers and short sentence-ending lines, and continue across a page break when the page ended
 * mid-sentence. Small lines at the foot of a page (footnotes) become their own blocks, placed
 * after the paragraph they interrupt.
 */
export function pdfText(input: PdfPage[]): string {
  const pages = stripRunning(input).map((pg) => ({ ...pg, lines: stripToc(pg.lines.filter((l) => l.text)) }));
  // body font height: char-weighted median of line heights
  const hs = pages.flatMap((pg) => pg.lines.map((l) => [l.h, l.text.length] as const)).sort((a, b) => a[0] - b[0]);
  const half = hs.reduce((n, [, c]) => n + c, 0) / 2;
  let body = 10;
  for (let acc = 0, k = 0; k < hs.length; k++) {
    acc += hs[k][1];
    if (acc >= half) {
      body = hs[k][0];
      break;
    }
  }
  const level = (l: PdfLine) => (l.h >= 1.25 * body && wordCount(l.text) < 15 && /\p{L}/u.test(l.text) ? (l.h >= 1.6 * body ? 1 : 2) : 0);
  const isBody = (l: PdfLine) => !level(l) && Math.abs(l.h - body) <= 0.15 * body;
  const gaps: number[] = [];
  const widths: number[] = [];
  for (const pg of pages)
    pg.lines.forEach((l, i) => {
      if (!isBody(l)) return;
      widths.push(l.x1 - l.x0);
      const prev = pg.lines[i - 1];
      const g = prev ? prev.y - l.y : 0;
      if (prev && isBody(prev) && g > 0 && g < 3 * body) gaps.push(g);
    });
  const lineGap = quantile(gaps, 0.4999, 1.2 * body); // lower median: robust when paragraphs are spaced
  const full = quantile(widths, 0.9, 0); // width of a full line

  const blocks: string[] = [];
  let para = "";
  let notes: string[] = [];
  let lastHeading: { lvl: number; y: number; page: number } | null = null;
  const flush = () => {
    if (para.trim()) blocks.push(para.trim());
    para = "";
    blocks.push(...notes);
    notes = [];
  };
  pages.forEach((pg, pi) => {
    // footnotes: trailing small-font lines in the lower third of the page
    let cut = pg.lines.length;
    while (cut > 0) {
      const l = pg.lines[cut - 1];
      if (l.h <= 0.85 * body && (l.y - pg.bottom) / (pg.top - pg.bottom || 1) <= 0.35 && !level(l)) cut--;
      else break;
    }
    const pageNotes: string[] = [];
    for (const l of pg.lines.slice(cut)) {
      if (!pageNotes.length || /^[\d٠-٩*†]{1,3}\s?\S/.test(l.text)) pageNotes.push(l.text);
      else pageNotes[pageNotes.length - 1] = joinLine(pageNotes[pageNotes.length - 1], l.text);
    }
    let prev: PdfLine | null = null;
    for (const l of pg.lines.slice(0, cut)) {
      const numbered = NUMBERED.test(l.text) && wordCount(l.text) < 15 && !/[.,;:]$/.test(l.text);
      const lvl = level(l) || (numbered && (!para || ENDS_SENTENCE.test(para)) ? 3 : 0);
      if (lvl) {
        // a heading wrapped over two lines stays one heading (unless the next line is a numbered heading of its own)
        if (lastHeading && lastHeading.lvl === lvl && lastHeading.page === pi && !para && !notes.length && !numbered && lastHeading.y - l.y < 2.2 * l.h) blocks[blocks.length - 1] += ` ${l.text}`;
        else {
          flush();
          blocks.push(`${"#".repeat(lvl)} ${l.text}`);
        }
        lastHeading = { lvl, y: l.y, page: pi };
        prev = l;
        continue;
      }
      lastHeading = null;
      if (para) {
        let brk: boolean;
        if (LIST_START.test(toAscii(l.text))) brk = true;
        else if (!prev) brk = ENDS_SENTENCE.test(para); // first line of a page: carry on when the page ended mid-sentence
        else {
          const gap = prev.y - l.y;
          brk = gap < 0 || gap > 1.45 * lineGap || (ENDS_SENTENCE.test(para) && full > 0 && prev.x1 - prev.x0 < 0.8 * full);
        }
        if (brk) flush();
      }
      para = joinLine(para, l.text);
      prev = l;
    }
    notes.push(...pageNotes);
    if (!para) flush();
  });
  flush();
  return blocks.join("\n\n");
}

async function importPdf(file: File, onProgress?: (done: number, total: number) => void): Promise<Imported> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs"; // self-hosted, copied on install
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    if ((e as { name?: string } | null)?.name === "PasswordException") throw new Error("encrypted");
    throw e;
  }
  const total = doc.numPages;
  const pages: PdfPage[] = [];
  let chars = 0;
  try {
    for (let p = 1; p <= total; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: PdfItem[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str) continue;
        const [a, b, c, d, x, y] = it.transform as number[];
        if (Math.abs(b) > Math.abs(a)) continue; // rotated text (table headers, margins)
        items.push({ str: it.str, x, y, w: it.width, h: it.height || Math.hypot(c, d), dir: it.dir });
        chars += it.str.replace(/\s/g, "").length;
      }
      const [, y0, , y1] = page.view;
      pages.push({ lines: groupLines(items), top: Math.max(y0, y1), bottom: Math.min(y0, y1) });
      page.cleanup();
      onProgress?.(p, total);
      if (p % 8 === 0) await new Promise((r) => setTimeout(r));
    }
  } finally {
    void task.destroy();
  }
  if (chars < total * 20) throw new Error("scanned"); // (almost) no text layer: OCR is not supported
  return { text: pdfText(pages), kind: "pdf", pages: total, kept: 0 };
}

/** A normal download in the browser; in the phone app (WebViews ignore download links) the share sheet. */
export async function download(blob: Blob, filename: string) {
  const { nativeSave } = await import("../native");
  if (await nativeSave(blob, filename, filename)) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const stripMd = (s: string) =>
  s
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(^|\W)\*(.+?)\*(?=\W|$)/g, "$1$2")
    .replace(/^>\s?/gm, "");

export function exportText(text: string, kind: "txt" | "md") {
  const body = kind === "txt" ? stripMd(text) : text;
  void download(new Blob([body], { type: kind === "md" ? "text/markdown" : "text/plain" }), `rewrite.${kind}`);
}

const isArabic = (s: string) => /[؀-ۿ]/.test(s) && (s.match(/[؀-ۿ]/g)!.length > s.length * 0.3);

export async function exportDocx(text: string) {
  const d = await import("docx");
  const runs = (line: string) =>
    line.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part) =>
      part.startsWith("**") ? new d.TextRun({ text: part.slice(2, -2), bold: true, rightToLeft: isArabic(line) }) : new d.TextRun({ text: part, rightToLeft: isArabic(line) }),
    );
  const paragraphs: InstanceType<typeof d.Paragraph>[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    for (const line of block.split("\n")) {
      const rtl = isArabic(line);
      const h = line.match(/^(#{1,6})\s+(.*)/);
      const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
      if (h) {
        const level = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3][Math.min(2, h[1].length - 1)];
        paragraphs.push(new d.Paragraph({ heading: level, bidirectional: rtl, children: runs(h[2]) }));
      } else if (li) paragraphs.push(new d.Paragraph({ bullet: { level: 0 }, bidirectional: rtl, children: runs(li[1]) }));
      else paragraphs.push(new d.Paragraph({ bidirectional: rtl, spacing: { after: 160 }, children: runs(line) }));
    }
  }
  const doc = new d.Document({ creator: "", title: "", description: "", lastModifiedBy: "", sections: [{ children: paragraphs }] });
  const blob = await d.Packer.toBlob(doc);
  await download(await scrubDocx(blob), "rewrite.docx");
}

/** Replace docProps with empty ones: no author, app name, revision or timestamps. */
async function scrubDocx(blob: Blob): Promise<Blob> {
  try {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(blob);
    zip.file(
      "docProps/core.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>`,
    );
    zip.file(
      "docProps/app.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"></Properties>`,
    );
    // zip entries carry modification times too: pin them all to a fixed date
    const epoch = new Date(Date.UTC(1980, 0, 1));
    for (const [name, f] of Object.entries(zip.files)) if (!f.dir) zip.file(name, await f.async("uint8array"), { date: epoch });
    return await zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
  } catch {
    return blob;
  }
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * PDF through the browser's own print engine: the only way to get correct Arabic shaping and
 * RTL without shipping a font-shaping engine. Title is neutral, no app name, no URL in headers.
 */
/** `extraHtml` (already escaped) is appended after the text, e.g. the AI-score report. */
export function exportPdf(text: string, extraHtml = "") {
  const html = text
    .split(/\n\s*\n/)
    .map((b) => {
      const h = b.match(/^(#{1,3})\s+(.*)/);
      const dir = isArabic(b) ? "rtl" : "ltr";
      if (h) return `<h${h[1].length} dir="${dir}">${esc(h[2])}</h${h[1].length}>`;
      return `<p dir="${dir}">${esc(stripMd(b)).replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;inset:auto";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>document</title><style>
    @page { margin: 22mm 20mm; }
    body { font-family: "Literata Variable", "Noto Naskh Arabic", Georgia, serif; font-size: 12pt; line-height: 1.6; color: #111; }
    p { margin: 0 0 10pt; } h1,h2,h3 { font-family: "IBM Plex Sans Arabic", system-ui, sans-serif; margin: 14pt 0 6pt; }
    .report { break-before: page; font-family: "IBM Plex Sans Arabic", system-ui, sans-serif; font-size: 10.5pt; }
    .report table { border-collapse: collapse; width: 100%; } .report td, .report th { border-bottom: 1px solid #ccc; padding: 4pt 6pt; text-align: start; }
    .report .note { color: #444; font-size: 9.5pt; }
  </style></head><body>${html}${extraHtml}</body></html>`);
  doc.close();
  // copy the self-hosted @font-face rules so the print uses the same fonts
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules).filter((r) => r instanceof CSSFontFaceRule).map((r) => r.cssText.replace(/url\((['"]?)\//g, `url($1${location.origin}/`));
      if (rules.length) {
        const st = doc.createElement("style");
        st.textContent = rules.join("\n");
        doc.head.appendChild(st);
      }
    } catch {
      /* cross-origin sheet — none in this app */
    }
  }
  const go = () => {
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
    setTimeout(() => frame.remove(), 2000);
  };
  (doc.fonts?.ready ?? Promise.resolve()).then(() => setTimeout(go, 50));
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}
