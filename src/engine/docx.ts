// .docx in, the same .docx out. readDocx pulls the prose of a report (body paragraphs and list
// items, with headings for context) out of the main document part; writeDocx puts the rewrite
// back into the very same paragraphs. Only the main document part is re-serialized: styles,
// numbering, headers/footers, footnotes, images, docProps and every other zip part are copied
// byte for byte, and headings, tables, captions, the table of contents, references, the cover
// page and paragraphs holding drawings or equations are never touched.
//
// DOM: the global DOMParser / XMLSerializer (browser; tests polyfill them from @xmldom/xmldom),
// using only firstChild/nextSibling, namespaceURI/localName and getElementsByTagNameNS so the
// same code runs on both.
import { splitBlocks, wordCount } from "./text";
import { splitSentences, words } from "../analysis/sentences";
import type JSZip from "jszip";

export type DocxKind = "heading" | "body" | "list" | "kept";
export interface DocxPara {
  i: number;
  kind: DocxKind;
  level?: number;
  text: string;
  why?: "toc" | "caption" | "table" | "refs" | "cover" | "object" | "empty";
}
export interface DocxSource {
  /** original file name */
  name: string;
  /** original file, untouched */
  bytes: ArrayBuffer;
  /** every body-level paragraph in document order; i = its index among all w:p of the body walk */
  paras: DocxPara[];
  /** the text shown to the user and sent to the rewriter: included blocks joined by "\n\n" */
  input: string;
  /** map[k] = index into paras for input block k */
  map: number[];
  /** how many non-empty paragraphs were left untouched (toc, captions, tables, references, cover, objects) */
  kept: number;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const CAPTION_RE =
  /^(?:figure|fig\.?|tableau|table|schéma|schema|graphique|listing|الشكل|شكل|جدول|الجدول|مخطط)\s*(?:[\d٠-٩]|[IVXLC]+(?![\p{L}\p{N}]))/iu;
export const REFS_RE =
  /^(?:[\dIVX]+[.\s)-]*)?(?:liste des |list of )?(?:r[ée]f[ée]rences|bibliograph|webograph|sources\b(?!\s+(?:de|du|des|of)\b)|المراجع|قائمة المراجع|المصادر)/iu;
const HEAD = /^#{1,6}\s+\S/;
const LIST_MARK = /^\s*(?:[-*•]|\d+[.)])\s+/;

/* ---------------- DOM helpers ---------------- */

function kids(n: Node): Element[] {
  const out: Element[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c as Element);
  return out;
}
const isW = (el: Element, name: string) => el.namespaceURI === W && el.localName === name;
const wChild = (el: Element | null, name: string): Element | null => (el ? (kids(el).find((c) => isW(c, name)) ?? null) : null);
function wAttr(el: Element | null, name: string): string | null {
  if (!el) return null;
  return el.getAttributeNS(W, name) || el.getAttribute(`w:${name}`) || null;
}
const hasW = (el: Element, name: string) => el.getElementsByTagNameNS(W, name).length > 0;
function allW(el: Element, name: string): Element[] {
  const list = el.getElementsByTagNameNS(W, name);
  const out: Element[] = [];
  for (let k = 0; k < list.length; k++) out.push(list[k]);
  return out;
}
/** Collapse whitespace runs, keeping no-break spaces (French typography). */
const collapse = (s: string) => s.replace(/[^\S\u00A0\u202F\u2007]+/g, " ");

function parseXml(xml: string): Document {
  const doc = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, ""), "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("bad xml");
  return doc;
}

function serializeXml(doc: Document): string {
  const s = new XMLSerializer().serializeToString(doc).replace(/^\s*<\?xml[^>]*\?>\s*/, "");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${s}`;
}

/* ---------------- package parts ---------------- */

async function relTarget(zip: JSZip, relsPath: string, type: string, base: string): Promise<string | null> {
  const f = zip.file(relsPath);
  if (!f) return null;
  try {
    const doc = parseXml(await f.async("string"));
    const rels = doc.getElementsByTagNameNS(RELS, "Relationship");
    for (let k = 0; k < rels.length; k++) {
      const r = rels[k];
      if (!(r.getAttribute("Type") ?? "").endsWith(`/${type}`)) continue;
      const t = r.getAttribute("Target") ?? "";
      return t.startsWith("/") ? t.slice(1) : base + t;
    }
  } catch {
    /* fall back to the usual path */
  }
  return null;
}

async function parts(zip: JSZip): Promise<{ main: string; styles: string }> {
  const main = (await relTarget(zip, "_rels/.rels", "officeDocument", "")) ?? "word/document.xml";
  const dir = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const file = main.slice(dir.length);
  const styles = (await relTarget(zip, `${dir}_rels/${file}.rels`, "styles", dir)) ?? `${dir}styles.xml`;
  return { main: zip.file(main) ? main : "word/document.xml", styles };
}

/* ---------------- styles ---------------- */

interface StyleDef {
  id: string;
  name: string;
  basedOn?: string;
  outline?: number;
  num?: boolean;
}
interface StyleInfo {
  level?: number;
  num: boolean;
  list: boolean;
  toc: boolean;
  caption: boolean;
  bib: boolean;
}

function readStyles(xml: string | null): Map<string, StyleDef> {
  const map = new Map<string, StyleDef>();
  if (!xml) return map;
  let doc: Document;
  try {
    doc = parseXml(xml);
  } catch {
    return map;
  }
  const all = doc.getElementsByTagNameNS(W, "style");
  for (let k = 0; k < all.length; k++) {
    const s = all[k];
    const type = wAttr(s, "type");
    if (type && type !== "paragraph") continue;
    const id = wAttr(s, "styleId") ?? "";
    const pPr = wChild(s, "pPr");
    const ol = wAttr(wChild(pPr, "outlineLvl"), "val");
    const numPr = wChild(pPr, "numPr");
    const numId = wAttr(wChild(numPr, "numId"), "val");
    map.set(id, {
      id,
      name: wAttr(wChild(s, "name"), "val") ?? "",
      basedOn: wAttr(wChild(s, "basedOn"), "val") ?? undefined,
      outline: ol !== null && /^\d+$/.test(ol) ? Number(ol) : undefined,
      num: numPr ? numId !== "0" : undefined,
    });
  }
  return map;
}

type Cat = "toc" | "caption" | "bib" | "list" | { heading: number };
function categorize(n: string): Cat | null {
  const s = n.trim();
  if (!s) return null;
  if (/^(?:toc|tm)\s*[1-9]$/i.test(s) || /^toc\s*heading$/i.test(s) || /^table\s*of\s*figures$/i.test(s)) return "toc";
  const h = s.match(/^(?:heading|titre|عنوان)\s*([1-9])$/i);
  if (h) return { heading: Number(h[1]) };
  if (/^(?:caption|l[ée]gende|lgende)$/i.test(s)) return "caption";
  if (/^bibliograph(?:y|ie)$/i.test(s)) return "bib";
  if (/^list/i.test(s) || /^paragraphe\s*de\s*liste$/i.test(s)) return "list";
  return null;
}

function styleInfo(styles: Map<string, StyleDef>, id: string | null): StyleInfo {
  let outline: number | undefined;
  let num: boolean | undefined;
  let cat: Cat | null = null;
  const seen = new Set<string>();
  for (let s = id ? styles.get(id) : undefined; s && !seen.has(s.id); s = s.basedOn ? styles.get(s.basedOn) : undefined) {
    seen.add(s.id);
    if (outline === undefined) outline = s.outline;
    if (num === undefined) num = s.num;
    if (!cat) cat = categorize(s.name) ?? categorize(s.id);
  }
  if (!cat && id && !styles.has(id)) cat = categorize(id); // style missing from styles.xml: trust its id
  const special = cat === "toc" || cat === "caption";
  const level = special ? undefined : outline !== undefined ? (outline < 9 ? outline + 1 : undefined) : typeof cat === "object" && cat ? cat.heading : undefined;
  return { level, num: !!num, list: cat === "list", toc: cat === "toc", caption: cat === "caption", bib: cat === "bib" };
}

/* ---------------- body walk ---------------- */

interface Slot {
  el: Element;
  table: boolean;
  toc: boolean;
  refs: boolean;
}

/** Every body-level w:p in document order, including those in content controls (w:sdt) and tables. */
function walkBody(body: Element): Slot[] {
  const out: Slot[] = [];
  const visit = (n: Element, table: boolean, toc: boolean, refs: boolean) => {
    for (const c of kids(n)) {
      if (c.namespaceURI !== W) continue; // mc:AlternateContent and friends at block level: left alone
      switch (c.localName) {
        case "p":
          out.push({ el: c, table, toc, refs });
          break;
        case "tbl":
          visit(c, true, toc, refs);
          break;
        case "sdt": {
          const pr = wChild(c, "sdtPr");
          const gal = pr ? allW(pr, "docPartGallery").map((g) => wAttr(g, "val") ?? "").join(" ") : "";
          const content = wChild(c, "sdtContent");
          if (content) visit(content, table, toc || /table of contents/i.test(gal), refs || /bibliograph/i.test(gal) || (!!pr && hasW(pr, "bibliography")));
          break;
        }
        case "sectPr":
        case "tblPr":
        case "tblGrid":
        case "trPr":
        case "tcPr":
        case "tblPrEx":
        case "customXmlPr":
          break;
        default:
          visit(c, table, toc, refs); // tr, tc, customXml, …
      }
    }
  };
  visit(body, false, false, false);
  return out;
}

/* ---------------- visible text ---------------- */

interface Field {
  code: boolean;
  instr: string;
  toc: boolean;
  bib: boolean;
}
interface Scan {
  out: string[];
  stack: Field[];
  obj: boolean;
  toc: boolean;
  bib: boolean;
  pageBreak: boolean;
}
const newScan = (stack: Field[] = []): Scan => ({ out: [], stack, obj: false, toc: false, bib: false, pageBreak: false });
const visible = (s: Scan) => s.stack.every((f) => !f.code);
const TOC_INSTR = /^\s*TOC\b/i;
const BIB_INSTR = /\b(?:BIBLIOGRAPHY|ZOTERO_BIBL|CSL_BIBLIOGRAPHY|EN\.REFLIST)\b/i;

function noteField(f: { instr: string; toc?: boolean; bib?: boolean }, s: Scan) {
  if (TOC_INSTR.test(f.instr)) s.toc = f.toc = true;
  if (BIB_INSTR.test(f.instr)) s.bib = f.bib = true;
}

/**
 * Visible text of one element: w:t (also inside insertions, hyperlinks, simple fields' results),
 * tabs and breaks as spaces; no deleted text, no field codes (only what sits between a complex
 * field's "separate" and "end" counts). Drawings, VML, embedded objects and equations set `obj`.
 */
function scanNode(c: Element, s: Scan): void {
  const ns = c.namespaceURI;
  const ln = c.localName;
  if (ns === MATH) {
    if (ln === "oMath" || ln === "oMathPara") s.obj = true;
    return;
  }
  if (ns === MC) {
    if (hasW(c, "drawing") || hasW(c, "pict") || hasW(c, "object")) s.obj = true;
    return;
  }
  if (ns !== W) {
    for (const k of kids(c)) scanNode(k, s);
    return;
  }
  switch (ln) {
    case "t":
      if (visible(s)) s.out.push(c.textContent ?? "");
      return;
    case "tab":
    case "ptab":
    case "cr":
      if (visible(s)) s.out.push(" ");
      return;
    case "br":
      if (visible(s)) s.out.push(" ");
      if (wAttr(c, "type") === "page") s.pageBreak = true;
      return;
    case "noBreakHyphen":
      if (visible(s)) s.out.push("-");
      return;
    case "instrText": {
      const f = s.stack[s.stack.length - 1];
      if (f?.code) f.instr += c.textContent ?? "";
      return;
    }
    case "fldChar": {
      const type = wAttr(c, "fldCharType");
      if (type === "begin") s.stack.push({ code: true, instr: "", toc: false, bib: false });
      else if (type === "separate") {
        const f = s.stack[s.stack.length - 1];
        if (f?.code) {
          f.code = false;
          noteField(f, s);
        }
      } else if (type === "end") {
        const f = s.stack.pop();
        if (f?.code) noteField(f, s);
      }
      return;
    }
    case "fldSimple":
      noteField({ instr: wAttr(c, "instr") ?? "" }, s);
      break; // its children are the visible result
    case "drawing":
    case "pict":
    case "object":
      s.obj = true;
      return;
    case "del":
    case "moveFrom":
    case "delText":
    case "pPr":
    case "rPr":
    case "sdtPr":
    case "sdtEndPr":
    case "softHyphen":
    case "lastRenderedPageBreak":
    case "customXmlPr":
    case "smartTagPr":
      return;
  }
  for (const k of kids(c)) scanNode(k, s);
}

function textOf(nodes: Node[]): string {
  const s = newScan();
  for (const n of nodes) if (n.nodeType === 1) scanNode(n as Element, s);
  return collapse(s.out.join("")).trim();
}

/* ---------------- read ---------------- */

interface PInfo {
  text: string;
  obj: boolean;
  toc: boolean;
  bib: boolean;
  unsafe: boolean;
  pageBreak: boolean;
  breakBefore: boolean;
  level?: number;
  list: boolean;
  style: StyleInfo;
}

function readInfos(slots: Slot[], styles: Map<string, StyleDef>, carry: boolean): { infos: PInfo[]; open: boolean } {
  let stack: Field[] = [];
  const infos = slots.map(({ el }) => {
    if (!carry) stack = [];
    const startDepth = stack.length;
    const s = newScan(stack);
    s.toc = stack.some((f) => f.toc);
    s.bib = stack.some((f) => f.bib);
    for (const k of kids(el)) scanNode(k, s);
    const pPr = wChild(el, "pPr");
    const style = styleInfo(styles, wAttr(wChild(pPr, "pStyle"), "val"));
    const ol = wAttr(wChild(pPr, "outlineLvl"), "val");
    const level = ol !== null && /^\d+$/.test(ol) ? (Number(ol) < 9 ? Number(ol) + 1 : undefined) : style.level;
    const numPr = wChild(pPr, "numPr");
    const numId = wAttr(wChild(numPr, "numId"), "val");
    const list = numPr ? (numId === null ? style.num || style.list : numId !== "0") : style.num || style.list;
    const pbb = wChild(pPr, "pageBreakBefore");
    return {
      text: collapse(s.out.join("")).trim(),
      obj: s.obj,
      toc: s.toc,
      bib: s.bib,
      unsafe: startDepth > 0 || stack.length > 0,
      pageBreak: s.pageBreak || !!wChild(pPr, "sectPr"),
      breakBefore: !!pbb && !/^(?:0|false|off)$/.test(wAttr(pbb, "val") ?? ""),
      level,
      list,
      style,
    };
  });
  return { infos, open: stack.length > 0 };
}

async function loadMain(bytes: ArrayBuffer) {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(bytes);
  const p = await parts(zip);
  const main = zip.file(p.main);
  if (!main) throw new Error("not a docx");
  const doc = parseXml(await main.async("string"));
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (!body) throw new Error("not a docx");
  return { zip, doc, body, path: p.main, stylesPath: p.styles };
}

const blockOf = (p: DocxPara) => (p.kind === "heading" ? `${"#".repeat(Math.min(p.level ?? 1, 6))} ${p.text}` : p.kind === "list" ? `- ${p.text}` : p.text);

export async function readDocx(bytes: ArrayBuffer, name: string): Promise<DocxSource> {
  const { zip, body, stylesPath } = await loadMain(bytes);
  const styles = readStyles((await zip.file(stylesPath)?.async("string")) ?? null);
  const slots = walkBody(body);
  let { infos, open } = readInfos(slots, styles, true);
  if (open) infos = readInfos(slots, styles, false).infos; // a field that never ends: judge each paragraph on its own

  const structured = infos.some((f, i) => !slots[i].table && f.text && (slots[i].toc || f.toc || f.style.toc || f.level));
  let seen = false; // first heading or table of contents reached
  let cover = true; // still on the cover / front matter
  let front = 0;
  let refsLevel: number | undefined;
  const paras: DocxPara[] = infos.map((f, i) => {
    const slot = slots[i];
    const kept = (why: DocxPara["why"]): DocxPara => ({ i, kind: "kept", text: f.text, why });
    if (!structured && f.breakBefore && i > 0) cover = false;
    let out: DocxPara;
    if (slot.table) out = kept("table");
    else if (!f.text) out = kept(f.obj ? "object" : "empty");
    else if (slot.toc || f.toc || f.style.toc) {
      out = kept("toc");
      seen = true;
    } else if (slot.refs || f.bib || f.style.bib) out = kept("refs");
    else if (f.unsafe) out = kept("object"); // inside a field that spans paragraphs: not safe to touch
    else if (f.level) {
      out = { i, kind: "heading", level: f.level, text: f.text };
      seen = true;
      if (refsLevel !== undefined && f.level <= refsLevel) refsLevel = undefined;
      if (REFS_RE.test(f.text)) refsLevel = f.level;
    } else if (f.obj) out = kept("object");
    else if (f.style.caption || CAPTION_RE.test(f.text)) out = kept("caption");
    else if (refsLevel !== undefined) out = kept("refs");
    else if (!seen && cover && wordCount(f.text) < 12) out = kept("cover");
    else out = { i, kind: f.list ? "list" : "body", text: f.text };
    // without any heading or TOC, the cover ends at the first page/section break, a long paragraph or the 12th paragraph
    if (!structured && !slot.table && f.text && (f.pageBreak || wordCount(f.text) >= 40 || ++front >= 12)) cover = false;
    return out;
  });

  const map: number[] = [];
  const blocks: string[] = [];
  for (const p of paras) {
    if (p.kind === "kept") continue;
    map.push(p.i);
    blocks.push(blockOf(p));
  }
  return { name, bytes, paras, input: blocks.join("\n\n"), map, kept: paras.filter((p) => p.kind === "kept" && p.text).length };
}

/* ---------------- alignment ---------------- */

/** Words (3+ letters) and character trigrams of a block, as sorted integer ids: intersections are a merge. */
interface Feat {
  w: Uint32Array;
  t: Uint32Array;
  s: string;
}
class Dict {
  private m = new Map<string, number>();
  ids(keys: Iterable<string>): Uint32Array {
    const out = new Set<number>();
    for (const k of keys) {
      let v = this.m.get(k);
      if (v === undefined) this.m.set(k, (v = this.m.size));
      out.add(v);
    }
    return Uint32Array.from(out).sort();
  }
}
const stripMarks = (s: string) => s.replace(/^#{1,6}\s+/, "").replace(LIST_MARK, "");
function feat(raw: string, dict: Dict): Feat {
  const s = collapse(stripMarks(raw)).toLowerCase().trim();
  const tri: string[] = [];
  for (let i = 0; i + 3 <= s.length; i++) tri.push(s.slice(i, i + 3));
  return { w: dict.ids(words(s).filter((x) => x.length > 2)), t: dict.ids(tri), s };
}
function inter(a: Uint32Array, b: Uint32Array): number {
  let n = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      n++;
      i++;
      j++;
    } else if (a[i] < b[j]) i++;
    else j++;
  }
  return n;
}
function merge(a: Uint32Array, b: Uint32Array): Uint32Array {
  const out = new Uint32Array(a.length + b.length);
  let k = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) out[k++] = a[i] === b[j] ? (j++, a[i++]) : a[i] < b[j] ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out.slice(0, k);
}
const union = (a: Feat, b: Feat): Feat => ({ w: merge(a.w, b.w), t: merge(a.t, b.t), s: `${a.s} ${b.s}` });
const dice = (n: number, a: number, b: number) => (a && b ? (2 * n) / (a + b) : 0);
/**
 * Word + character-trigram similarity (as in doc.ts), but Dice-normalised so that a merged pair
 * does not look as close as the single block it really matches. `ti` = shared trigrams, if known.
 */
function sim(a: Feat, b: Feat, ti = inter(a.t, b.t)): number {
  if (!a.w.length || !b.w.length) return a.s === b.s ? 1 : 0.5 * dice(ti, a.t.length, b.t.length);
  return 0.5 * dice(inter(a.w, b.w), a.w.length, b.w.length) + 0.5 * dice(ti, a.t.length, b.t.length);
}
/**
 * Two blocks taken together against one: their similarity, scaled down when one of the two is
 * barely present (c0, c1 = share of each one's trigrams found on the other side), so that a
 * dropped paragraph next to an exact match does not pass for a merge.
 */
function pairSim(s: number, c0: number, c1: number): number {
  const hi = Math.max(c0, c1);
  return hi ? s * Math.min(1, Math.min(c0, c1) / hi / 0.6) : 0;
}

/** Monotone alignment (1-1, 1-0, 0-1, 1-2, 2-1) of input blocks to output blocks; returns the moves. */
function alignBlocks(a: string[], b: string[], dict: Dict): [number, number][] {
  const n = a.length;
  const m = b.length;
  const fa = a.map((x) => feat(x, dict));
  const fb = b.map((x) => feat(x, dict));
  const ha = a.map((x) => HEAD.test(x));
  const hb = b.map((x) => HEAD.test(x));
  const cols = m + 1;
  const pa = new Map<number, Feat>();
  const pb = new Map<number, Feat>();
  const pairA = (i: number) => pa.get(i) ?? (pa.set(i, union(fa[i], fa[i + 1])), pa.get(i)!);
  const pairB = (j: number) => pb.get(j) ?? (pb.set(j, union(fb[j], fb[j + 1])), pb.get(j)!);
  const tri = new Map<number, number>(); // shared trigrams of input i and output j
  const T = (i: number, j: number) => tri.get(i * cols + j) ?? (tri.set(i * cols + j, inter(fa[i].t, fb[j].t)), tri.get(i * cols + j)!);
  const share = (n: number, x: Feat) => (x.t.length ? n / x.t.length : 0);
  const SKIP = 0.8;
  const MOVES: [number, number][] = [
    [1, 1],
    [1, 0],
    [0, 1],
    [1, 2],
    [2, 1],
  ];
  const cost = new Float64Array((n + 1) * cols).fill(Infinity);
  const back = new Int8Array((n + 1) * cols).fill(-1);
  cost[0] = 0;
  const band = Math.max(30, Math.abs(n - m) + 15); // the path stays near the diagonal
  for (let i = 0; i <= n; i++) {
    const center = n ? (i * m) / n : 0;
    const lo = Math.max(0, Math.floor(center - band));
    const hi = Math.min(m, Math.ceil(center + band));
    for (let j = lo; j <= hi; j++) {
      const c = cost[i * cols + j];
      if (c === Infinity) continue;
      const relax = (mv: number, add: number) => {
        const k = (i + MOVES[mv][0]) * cols + j + MOVES[mv][1];
        if (c + add < cost[k]) {
          cost[k] = c + add;
          back[k] = mv;
        }
      };
      if (i < n && j < m) relax(0, 1 - sim(fa[i], fb[j], T(i, j)) + (ha[i] !== hb[j] ? 0.5 : 0));
      if (i < n) relax(1, SKIP);
      if (j < m) relax(2, SKIP);
      // headings are units of their own: never merged or split
      if (i < n && j + 1 < m && !ha[i] && !hb[j] && !hb[j + 1]) relax(3, 2.3 - 2 * pairSim(sim(fa[i], pairB(j)), share(T(i, j), fb[j]), share(T(i, j + 1), fb[j + 1])));
      if (i + 1 < n && j < m && !ha[i] && !ha[i + 1] && !hb[j]) relax(4, 2.3 - 2 * pairSim(sim(pairA(i), fb[j]), share(T(i, j), fa[i]), share(T(i + 1, j), fa[i + 1])));
    }
  }
  const moves: [number, number][] = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const mv = back[i * cols + j];
    if (mv < 0) break;
    moves.unshift(MOVES[mv]);
    i -= MOVES[mv][0];
    j -= MOVES[mv][1];
  }
  return moves;
}

/** Output blocks: blank-line blocks, with heading and list-item lines split off on their own. */
function outputBlocks(output: string): string[] {
  const res: string[] = [];
  for (const b of splitBlocks(output)) {
    let cur: string[] = [];
    const push = () => {
      if (cur.length) res.push(cur.join(" "));
      cur = [];
    };
    for (const line of b.split("\n")) {
      if (HEAD.test(line) || LIST_MARK.test(line)) push();
      cur.push(line.trim());
      if (HEAD.test(line)) push();
    }
    push();
  }
  return res.map((s) => s.trim()).filter(Boolean);
}

/**
 * Split an output block the model merged from two input paragraphs: at the sentence (or ":" / ";")
 * boundary where each side best matches its original, or at the best word boundary when the
 * merged text is a single sentence.
 */
function splitFor(text: string, a: string, b: string, dict: Dict): [string, string | null] {
  const fa = feat(a, dict);
  const fb = feat(b, dict);
  const cands = new Set(splitSentences(text).slice(1).map((s) => s.start));
  for (const mt of text.matchAll(/[:;]\s+/g)) cands.add(mt.index + mt[0].length);
  if (!cands.size) for (const mt of text.matchAll(/\s+/g)) cands.add(mt.index + mt[0].length);
  let best = -1;
  let score = -Infinity;
  for (const c of cands) {
    if (c <= 0 || c >= text.length) continue;
    const s = sim(feat(text.slice(0, c), dict), fa) + sim(feat(text.slice(c), dict), fb);
    if (s > score) {
      score = s;
      best = c;
    }
  }
  return best < 0 ? [text, null] : [text.slice(0, best).trim(), text.slice(best).trim()];
}

/** Output text for a paragraph: one line, no block marker, no markdown bold the original did not have. */
function cleanText(t: string, kind: DocxKind, orig: string): string {
  let s = collapse(t.replace(/\r?\n/g, " ")).trim().replace(/^#{1,6}\s+/, "");
  if (kind === "list") s = s.replace(LIST_MARK, "");
  if (!orig.includes("**")) s = s.replace(/\*\*(\S(?:[^*]*?\S)?)\*\*/g, "$1");
  return s.trim();
}

/** paragraph index → new text, for body and list paragraphs whose text changes. */
function planRewrite(src: DocxSource, output: string): Map<number, string> {
  const a = src.map.map((i) => blockOf(src.paras[i]));
  const b = outputBlocks(output);
  const n = a.length;
  const assign: (string | null)[] = new Array(n).fill(null);
  const prose = (k: number) => src.paras[src.map[k]].kind === "body" || src.paras[src.map[k]].kind === "list";
  if (b.length === n && a.every((x, k) => HEAD.test(x) === HEAD.test(b[k]))) b.forEach((x, k) => (assign[k] = x));
  else if (n && b.length) {
    let i = 0;
    let j = 0;
    let last = -1; // last input block that received output
    const pending: string[] = []; // extra output with no prose paragraph before it yet
    const give = (k: number, text: string) => {
      assign[k] = prose(k) && pending.length ? [...pending.splice(0), text].join(" ") : text;
      last = k;
    };
    const dict = new Dict();
    for (const [di, dj] of alignBlocks(a, b, dict)) {
      if (di === 1 && dj === 1) give(i, b[j]);
      else if (di === 1 && dj === 2) give(i, `${b[j]} ${b[j + 1]}`);
      else if (di === 2 && dj === 1) {
        const [x, y] = splitFor(b[j], a[i], a[i + 1], dict);
        give(i, x);
        if (y) give(i + 1, y);
      } else if (di === 0 && dj === 1 && !HEAD.test(b[j])) {
        // extra output block: appended to the previous matched paragraph (invented headings are dropped)
        if (last >= 0 && prose(last) && assign[last] !== null) assign[last] += ` ${b[j]}`;
        else pending.push(b[j]);
      }
      i += di;
      j += dj;
    }
    if (pending.length) {
      for (let k = n - 1; k >= 0; k--)
        if (prose(k) && assign[k] !== null) {
          assign[k] += ` ${pending.join(" ")}`;
          break;
        }
    }
  }
  const plan = new Map<number, string>();
  assign.forEach((t, k) => {
    const p = src.paras[src.map[k]];
    if (t === null || (p.kind !== "body" && p.kind !== "list")) return;
    const clean = cleanText(t, p.kind, p.text);
    if (clean && clean !== p.text) plan.set(p.i, clean);
  });
  return plan;
}

/* ---------------- write ---------------- */

type Item = { k: "text"; text: string; rPr: Element | null } | { k: "atom"; nodes: Node[]; anchor: string; soft: boolean; pos: number };

const URL_TEXT = /^(?:https?:\/\/|www\.)\S+$/i;
const HARD_INSIDE = ["footnoteReference", "endnoteReference", "fldChar", "fldSimple", "bookmarkStart", "commentRangeStart", "commentReference"];
const DROP = /^(?:proofErr|pPr|del|moveFrom|customXmlPr|smartTagPr|(?:moveFrom|moveTo)Range(?:Start|End)|customXml(?:Ins|Del|MoveFrom|MoveTo)Range(?:Start|End))$/;

const fldTypes = (r: Element) => allW(r, "fldChar").map((f) => wAttr(f, "fldCharType"));

/**
 * Flatten a paragraph into text pieces (with their run properties) and "atoms": XML that must
 * survive the rewrite as is (fields, footnote/endnote references, bookmarks, comment marks,
 * URL hyperlinks, citation content controls, page breaks). Tracked changes are flattened:
 * insertions accepted, deletions dropped. Returns null when the paragraph cannot be safely
 * rebuilt (a complex field that does not close inside it). Has no side effects.
 */
function linearize(p: Element): { items: Item[]; total: number } | null {
  const doc = p.ownerDocument;
  const pre = p.prefix ? `${p.prefix}:` : "";
  const leaves: Element[] = [];
  const flat = (n: Element) => {
    for (const c of kids(n)) {
      if (c.namespaceURI === W) {
        if (DROP.test(c.localName)) continue;
        if (/^(?:ins|moveTo|smartTag|customXml|dir|bdo)$/.test(c.localName)) {
          flat(c);
          continue;
        }
        if (c.localName === "sdt") {
          const pr = wChild(c, "sdtPr");
          const content = wChild(c, "sdtContent");
          if (!(pr && (hasW(pr, "citation") || hasW(pr, "bibliography"))) && content) {
            flat(content); // an ordinary inline content control: keep its text, drop the wrapper
            continue;
          }
        }
      }
      leaves.push(c);
    }
  };
  flat(p);

  const items: Item[] = [];
  let pos = 0;
  const atom = (nodes: Node[], anchor: string, soft = false) => {
    items.push({ k: "atom", nodes, anchor, soft, pos });
    pos += anchor.length;
  };
  const text = (t: string, rPr: Element | null) => {
    items.push({ k: "text", text: t, rPr });
    pos += t.length;
  };
  const runWith = (rPr: Element | null, c: Element) => {
    const r = doc.createElementNS(W, `${pre}r`);
    if (rPr) r.appendChild(rPr.cloneNode(true));
    r.appendChild(c.cloneNode(true));
    return r;
  };
  /** A complex field, begin to end. An old-style HYPERLINK field with worded text is a link like any other. */
  const fieldAtom = (nodes: Element[]) => {
    const t = textOf(nodes);
    const instr = nodes.map((n) => allW(n, "instrText").map((x) => x.textContent ?? "").join("")).join("");
    const inner = HARD_INSIDE.filter((h) => h !== "fldChar").some((h) => nodes.some((n) => isW(n, h) || hasW(n, h)));
    atom(nodes, t, /^\s*HYPERLINK\b/i.test(instr) && !!t && !URL_TEXT.test(t) && !inner);
  };

  let field: Element[] | null = null;
  let depth = 0;
  for (const leaf of leaves) {
    if (field) {
      field.push(leaf);
      if (isW(leaf, "r")) for (const t of fldTypes(leaf)) depth += t === "begin" ? 1 : t === "end" ? -1 : 0;
      if (depth <= 0) {
        fieldAtom(field);
        field = null;
      }
      continue;
    }
    if (leaf.namespaceURI !== W) {
      atom([leaf], textOf([leaf]));
      continue;
    }
    switch (leaf.localName) {
      case "r": {
        const types = fldTypes(leaf);
        if (types[0] === "begin") {
          field = [leaf];
          depth = 0;
          for (const t of types) depth += t === "begin" ? 1 : t === "end" ? -1 : 0;
          if (depth <= 0) {
            fieldAtom(field);
            field = null;
          }
          break;
        }
        if (types.length || hasW(leaf, "instrText")) return null; // the field began in another paragraph
        const rPr = wChild(leaf, "rPr");
        for (const c of kids(leaf)) {
          if (c.namespaceURI !== W) {
            atom([runWith(rPr, c)], textOf([c]));
            continue;
          }
          switch (c.localName) {
            case "rPr":
            case "lastRenderedPageBreak":
            case "softHyphen":
            case "delText":
            case "instrText":
              break;
            case "t":
              text(c.textContent ?? "", rPr);
              break;
            case "tab":
            case "ptab":
            case "cr":
              text(" ", rPr);
              break;
            case "br": {
              const type = wAttr(c, "type");
              if (type === "page" || type === "column") atom([runWith(rPr, c)], "");
              else text(" ", rPr);
              break;
            }
            case "noBreakHyphen":
              text("-", rPr);
              break;
            default: // footnote/endnote/comment references, symbols, …
              atom([runWith(rPr, c)], textOf([c]));
          }
        }
        break;
      }
      case "hyperlink": {
        const t = textOf([leaf]);
        // a URL comes back verbatim; any other link text is reworded, so the link only survives if found again
        atom([leaf], t, !!t && !URL_TEXT.test(t) && !HARD_INSIDE.some((h) => hasW(leaf, h)));
        break;
      }
      default: // fldSimple, citation sdt, bookmarks, comment ranges, permissions, unknown
        atom([leaf], textOf([leaf]));
    }
  }
  if (field) return null;
  return { items, total: pos };
}

const WORDCH = /[\p{L}\p{N}]/u;
/**
 * Where the anchor text sits in the new text, not overlapping anchors already placed. A match
 * must stand on word boundaries ("2" is not found inside "2021"); anchors of 4+ characters may
 * also match glued to a word, as they often are in the original ("avril1995").
 */
function findAnchor(t: string, a: string, from: number, claimed: [number, number][]): number {
  for (const strict of [true, false]) {
    if (!strict && a.length < 4) break;
    for (let idx = t.indexOf(a, from); idx >= 0; idx = t.indexOf(a, idx + 1)) {
      const e = idx + a.length;
      const okL = !strict || !WORDCH.test(a[0]) || idx === 0 || !WORDCH.test(t[idx - 1]);
      const okR = !strict || !WORDCH.test(a[a.length - 1]) || e === t.length || !WORDCH.test(t[e]);
      if (okL && okR && claimed.every(([s, x]) => e <= s || idx >= x)) return idx;
    }
  }
  return -1;
}

/** Move forward to the end of the current word (a position before whitespace, or the end). */
function snap(t: string, p: number): number {
  let q = Math.max(0, Math.min(t.length, p));
  if (q === 0) return 0;
  while (q < t.length && !/\s/.test(t[q])) q++;
  return q;
}

/**
 * Replace a paragraph's text, keeping its w:pPr and its atoms. The new text takes the run
 * properties of the formatting that covers the most characters: inline bold/italic/colour
 * changes inside one paragraph are lost, since the rewrite cannot say which words they belonged
 * to. Atoms with visible text (citation fields, URL links) go where that exact text appears in
 * the new text; the others go at the same relative position, snapped to the next word end.
 */
function rewriteParagraph(p: Element, text: string): boolean {
  const lin = linearize(p);
  if (!lin) return false;
  const { items, total } = lin;
  const doc = p.ownerDocument;
  const pre = p.prefix ? `${p.prefix}:` : "";

  const weight = new Map<string, { el: Element | null; n: number }>();
  const ser = new XMLSerializer();
  for (const it of items) {
    if (it.k !== "text") continue;
    const key = it.rPr ? ser.serializeToString(it.rPr) : "";
    const w = weight.get(key) ?? { el: it.rPr, n: 0 };
    w.n += it.text.trim().length;
    weight.set(key, w);
  }
  let best: Element | null = null;
  let most = -1;
  for (const w of weight.values()) if (w.n > most) ((most = w.n), (best = w.el));
  const rPr = best ? (best as Element).cloneNode(true) : null;

  const T = text;
  const L = T.length;
  const atoms = items.filter((it): it is Extract<Item, { k: "atom" }> => it.k === "atom");
  const claimed: [number, number][] = [];
  const events: { s: number; e: number; nodes: Node[]; ord: number; pad: boolean }[] = [];
  const placed = new Set<number>();
  let cursor = 0;
  atoms.forEach((a, ord) => {
    if (!a.anchor) return;
    let idx = findAnchor(T, a.anchor, cursor, claimed);
    if (idx < 0) idx = findAnchor(T, a.anchor, 0, claimed);
    if (idx < 0) return;
    const e = idx + a.anchor.length;
    claimed.push([idx, e]);
    events.push({ s: idx, e, nodes: a.nodes, ord, pad: false });
    placed.add(ord);
    cursor = e;
  });
  atoms.forEach((a, ord) => {
    if (placed.has(ord) || a.soft) return; // a reworded link's words are already in the new text
    let q = a.pos <= 0 ? 0 : a.pos >= total ? L : snap(T, Math.round((a.pos / Math.max(1, total)) * L));
    for (const [s, e] of claimed) if (q > s && q < e) q = e;
    events.push({ s: q, e: q, nodes: a.nodes, ord, pad: !!a.anchor });
  });
  events.sort((x, y) => x.s - y.s || x.ord - y.ord);

  const run = (s: string) => {
    const r = doc.createElementNS(W, `${pre}r`);
    if (rPr) r.appendChild(rPr.cloneNode(true));
    const t = doc.createElementNS(W, `${pre}t`);
    t.setAttributeNS(XML_NS, "xml:space", "preserve");
    t.appendChild(doc.createTextNode(s));
    r.appendChild(t);
    return r;
  };
  const out: Node[] = [];
  let c = 0;
  for (const ev of events) {
    if (ev.s > c) {
      out.push(run(T.slice(c, ev.s)));
      c = ev.s;
    }
    if (ev.pad && c > 0 && !/\s/.test(T[c - 1])) out.push(run(" ")); // re-inserted citation: keep it off the previous word
    out.push(...ev.nodes);
    c = Math.max(c, ev.e);
  }
  if (c < L) out.push(run(T.slice(c)));

  const pPr = wChild(p, "pPr");
  for (let n = p.firstChild; n; ) {
    const next = n.nextSibling;
    if (n !== pPr) p.removeChild(n);
    n = next;
  }
  for (const n of out) p.appendChild(n);
  return true;
}

export async function writeDocx(src: DocxSource, output: string): Promise<Blob> {
  const { zip, doc, body, path } = await loadMain(src.bytes);
  const slots = walkBody(body);
  if (slots.length !== src.paras.length) throw new Error("docx changed");
  let changed = 0;
  for (const [i, text] of planRewrite(src, output)) if (rewriteParagraph(slots[i].el, text)) changed++;
  if (!changed) return new Blob([src.bytes], { type: DOCX_MIME });
  zip.file(path, serializeXml(doc), { createFolders: false }); // no extra folder entry: only the document part changes
  const buf = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", mimeType: DOCX_MIME });
  return new Blob([buf], { type: DOCX_MIME });
}
