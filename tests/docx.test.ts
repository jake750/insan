import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { readDocx, writeDocx, type DocxSource } from "../src/engine/docx";
import { groupLines, importDocument, isPageNumber, isTocLine, pdfText, stripRunning, stripToc, type PdfPage } from "../src/ui/files";

// docx.ts uses the browser's DOMParser / XMLSerializer; node gets them from xmldom
const g = globalThis as unknown as Record<string, unknown>;
g.DOMParser ??= DOMParser;
g.XMLSerializer ??= XMLSerializer;

/* ---------------- fixture ---------------- */

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS = `xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
const run = (t: string, rPr = "") => `<w:r>${rPr}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const para = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const pStyle = (id: string) => `<w:pStyle w:val="${id}"/>`;
const SZ = `<w:rPr><w:sz w:val="24"/></w:rPr>`;
const cell = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${para(run(t))}</w:tc>`;

const BODY1 = "Le projet vise à automatiser la gestion des stocks dans une PME.";
const BODY1B = " Il repose sur une architecture web moderne et sur une base de données relationnelle.";
const BODY2A = "Selon les travaux récents ";
const BODY2B = ", les systèmes ERP réduisent nettement les erreurs de saisie dans les entrepôts.";
const LIST = "Réduire les ruptures de stock et les surstocks.";
const ARABIC = "يهدف هذا المشروع إلى تحسين إدارة المخزون في المؤسسات الصغيرة والمتوسطة.";
const CITATION = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ADDIN ZOTERO_ITEM CSL_CITATION {"citationID":"a1"} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>[2]</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${[
  para(run("Université de Tunis — Rapport de PFE"), `<w:jc w:val="center"/>`),
  `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>`,
  para(run("Table des matières"), pStyle("TOCHeading")),
  para(
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:hyperlink w:anchor="_Toc1"><w:r><w:t>Introduction</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>1</w:t></w:r></w:hyperlink>`,
    pStyle("TOC1"),
  ),
  para(`<w:hyperlink w:anchor="_Toc2"><w:r><w:t>Références</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>3</w:t></w:r></w:hyperlink><w:r><w:fldChar w:fldCharType="end"/></w:r>`, pStyle("TOC1")),
  `</w:sdtContent></w:sdt>`,
  para(`<w:bookmarkStart w:id="0" w:name="_Toc1"/>${run("Introduction")}<w:bookmarkEnd w:id="0"/>`, pStyle("Heading1")),
  para(run(BODY1, SZ) + `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>` + run(BODY1B, SZ)),
  para(run(BODY2A, SZ) + CITATION + run(BODY2B, SZ)),
  para(run(LIST), pStyle("ListParagraph") + `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`),
  para(`<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"/></w:drawing></w:r>`, `<w:jc w:val="center"/>`),
  para(run("Figure ") + `<w:fldSimple w:instr=" SEQ Figure \\* ARABIC "><w:r><w:t>1</w:t></w:r></w:fldSimple>` + run(" : Architecture"), pStyle("Caption")),
  para(run("Tableau 1 : Comparaison des solutions")),
  `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>`,
  `<w:tr>${cell("Critère")}${cell("Valeur")}</w:tr><w:tr>${cell("Coût annuel")}${cell("1200 €")}</w:tr></w:tbl>`,
  para(run(ARABIC, `<w:rPr><w:rtl/></w:rPr>`), `<w:bidi/>`),
  `<w:p/>`,
  para(run("Références"), pStyle("Heading1")),
  para(run("[1] Dupont, J. (2021). Gestion des stocks. Paris : Dunod.")),
  `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`,
].join("")}</w:body></w:document>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS}>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
</w:styles>`;

async function fixture(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>`,
  );
  zip.file("word/document.xml", DOCUMENT);
  zip.file("word/styles.xml", STYLES);
  zip.file(
    "word/footnotes.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${NS}><w:footnote w:id="1"><w:p><w:r><w:t>Source : enquête interne, 2023.</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  );
  zip.file(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Étudiant</dc:creator></cp:coreProperties>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

const IN = {
  body1: BODY1 + BODY1B,
  body2: `${BODY2A}[2]${BODY2B}`,
};
const NEW1 = "Ce projet cherche à automatiser le suivi des stocks d'une PME. Il s'appuie sur une architecture web récente et une base relationnelle.";
const NEW2 = "D'après des études récentes [2], les ERP diminuent fortement les fautes de saisie en entrepôt.";
const NEWLIST = "Limiter les ruptures et les surstocks.";
const NEWAR = "يسعى هذا المشروع إلى تطوير تسيير المخزون داخل المؤسسات الصغيرة والمتوسطة.";
const EXTRA = "Cette phrase supplémentaire complète le paragraphe précédent.";
const PROSE = [5, 6, 7, 15]; // body1, body2, list, Arabic

/* ---------------- helpers ---------------- */

const parse = (xml: string) => new DOMParser().parseFromString(xml, "text/xml") as unknown as Document;
const ser = (n: Node) => new XMLSerializer().serializeToString(n as never);
const ps = (doc: Document) => Array.from({ length: doc.getElementsByTagNameNS(W, "p").length }, (_, k) => doc.getElementsByTagNameNS(W, "p")[k]);
const ts = (n: Element) => Array.from({ length: n.getElementsByTagNameNS(W, "t").length }, (_, k) => n.getElementsByTagNameNS(W, "t")[k].textContent).join("");
const runs = (p: Element) => {
  const out: Element[] = [];
  for (let c = p.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (c as Element).localName === "r") out.push(c as Element);
  return out;
};

async function roundTrip(src: DocxSource, output: string) {
  const blob = await writeDocx(src, output);
  const bytes = await blob.arrayBuffer();
  const a = await JSZip.loadAsync(src.bytes);
  const b = await JSZip.loadAsync(bytes);
  return {
    blob,
    bytes,
    re: await readDocx(bytes, "out.docx"),
    before: parse(await a.file("word/document.xml")!.async("string")),
    after: parse(await b.file("word/document.xml")!.async("string")),
    a,
    b,
  };
}

/* ---------------- docx: read ---------------- */

test("readDocx: kinds, input blocks and kept count", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  const summary = src.paras.map((p) => (p.kind === "kept" ? `kept:${p.why}` : p.kind));
  assert.deepEqual(summary, [
    "kept:cover",
    "kept:toc",
    "kept:toc",
    "kept:toc",
    "heading",
    "body",
    "body",
    "list",
    "kept:object",
    "kept:caption",
    "kept:caption",
    "kept:table",
    "kept:table",
    "kept:table",
    "kept:table",
    "body",
    "kept:empty",
    "heading",
    "kept:refs",
  ]);
  assert.equal(src.paras[4].level, 1);
  assert.equal(src.paras[9].text, "Figure 1 : Architecture");
  assert.deepEqual(src.input.split("\n\n"), ["# Introduction", IN.body1, IN.body2, `- ${LIST}`, ARABIC, "# Références"]);
  assert.deepEqual(src.map, [4, 5, 6, 7, 15, 17]);
  assert.equal(src.kept, 11); // cover 1 + TOC 3 + captions 2 + table cells 4 + references 1
  for (const s of ["Table des matières", "Critère", "Figure", "Tableau", "Dupont", "Université", "TOC"]) assert.ok(!src.input.includes(s), s);
});

/* ---------------- docx: write ---------------- */

test("writeDocx: same block count replaces prose, keeps layout, atoms and other parts", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  const output = ["# Introduction générale", NEW1, NEW2, `- ${NEWLIST}`, NEWAR, "# Références"].join("\n\n");
  const { blob, re, before, after, a, b } = await roundTrip(src, output);
  assert.equal(blob.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");

  assert.equal(re.paras[5].text, NEW1);
  assert.equal(re.paras[6].text, NEW2);
  assert.equal(re.paras[7].text, NEWLIST);
  assert.equal(re.paras[7].kind, "list");
  assert.equal(re.paras[15].text, NEWAR);
  assert.equal(re.paras[4].text, "Introduction"); // headings never change
  assert.deepEqual(
    re.paras.map((p) => p.kind + (p.why ?? "")),
    src.paras.map((p) => p.kind + (p.why ?? "")),
  );

  // untouched paragraphs, the TOC, the table and the section properties: identical XML
  const pb = ps(before);
  const pa = ps(after);
  assert.equal(pa.length, pb.length);
  pb.forEach((p, k) => {
    if (!PROSE.includes(k)) assert.equal(ser(pa[k]), ser(p), `paragraph ${k}`);
  });
  for (const tag of ["sdt", "tbl", "sectPr"]) assert.equal(ser(after.getElementsByTagNameNS(W, tag)[0]), ser(before.getElementsByTagNameNS(W, tag)[0]), tag);

  // run properties of the main text are kept; RTL too
  assert.ok(ser(pa[5]).includes(`<w:sz w:val="24"/>`));
  assert.ok(ser(pa[15]).includes("<w:rtl/>") && ser(pa[15]).includes("<w:bidi/>"));

  // footnote reference survives, on a word boundary
  const r5 = runs(pa[5]);
  const fn = r5.findIndex((r) => r.getElementsByTagNameNS(W, "footnoteReference").length);
  assert.ok(fn > 0, "footnote reference kept");
  assert.equal(r5[fn].getElementsByTagNameNS(W, "footnoteReference")[0].getAttribute("w:id"), "1");
  assert.ok(ser(r5[fn]).includes("FootnoteReference"));
  const beforeFn = r5.slice(0, fn).map(ts).join("");
  const afterFn = r5.slice(fn + 1).map(ts).join("");
  assert.equal(beforeFn + afterFn, NEW1);
  assert.match(beforeFn, /\S$/);
  assert.ok(afterFn === "" || afterFn.startsWith(" "));

  // the citation field sits where "[2]" is in the new text
  const r6 = runs(pa[6]);
  const begin = r6.findIndex((r) => ser(r).includes(`w:fldCharType="begin"`));
  const end = r6.findIndex((r) => ser(r).includes(`w:fldCharType="end"`));
  assert.ok(begin > 0 && end > begin);
  assert.equal(r6.slice(0, begin).map(ts).join(""), "D'après des études récentes ");
  assert.equal(r6.slice(end + 1).map(ts).join(""), ", les ERP diminuent fortement les fautes de saisie en entrepôt.");
  assert.ok(r6.slice(begin, end + 1).some((r) => ser(r).includes("ZOTERO_ITEM")));
  assert.equal(r6.slice(begin, end + 1).map(ts).join(""), "[2]");

  // every other zip part: identical bytes
  const names = Object.keys(a.files).filter((n) => !a.files[n].dir);
  assert.deepEqual(Object.keys(b.files).filter((n) => !b.files[n].dir).sort(), names.sort());
  for (const n of names) if (n !== "word/document.xml") assert.deepEqual(await b.file(n)!.async("uint8array"), await a.file(n)!.async("uint8array"), n);
});

test("writeDocx: a missing output block leaves that paragraph as it was", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  const { re, after } = await roundTrip(src, ["# Introduction", NEW1, `- ${NEWLIST}`, NEWAR, "# Références"].join("\n\n"));
  assert.equal(re.paras[5].text, NEW1);
  assert.equal(re.paras[6].text, IN.body2);
  assert.equal(re.paras[7].text, NEWLIST);
  assert.equal(re.paras[15].text, NEWAR);
  assert.ok(ser(ps(after)[6]).includes("ZOTERO_ITEM"));
});

test("writeDocx: an extra output block is appended to the previous paragraph", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  const { re, after } = await roundTrip(src, ["# Introduction", NEW1, EXTRA, NEW2, `- ${NEWLIST}`, NEWAR, "# Références"].join("\n\n"));
  assert.equal(re.paras[5].text, `${NEW1} ${EXTRA}`);
  assert.equal(re.paras[6].text, NEW2);
  assert.equal(re.paras[7].text, NEWLIST);
  assert.equal(re.paras[15].text, NEWAR);
  assert.equal(ps(after)[5].getElementsByTagNameNS(W, "footnoteReference").length, 1);
});

test("writeDocx: two paragraphs merged by the model are split back at a sentence boundary", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  const { re } = await roundTrip(src, ["# Introduction", `${NEW1} ${NEW2}`, `- ${NEWLIST}`, NEWAR, "# Références"].join("\n\n"));
  assert.equal(re.paras[5].text, NEW1);
  assert.equal(re.paras[6].text, NEW2);
  assert.equal(re.paras[15].text, NEWAR);
});

test("writeDocx: a heading glued to its paragraph and an unchanged text", async () => {
  const src = await readDocx(await fixture(), "rapport.docx");
  // "# Heading\ntext" on consecutive lines is still two blocks
  const { re } = await roundTrip(src, [`# Introduction\n${NEW1}`, NEW2, `- ${NEWLIST}`, NEWAR, "# Références"].join("\n\n"));
  assert.equal(re.paras[5].text, NEW1);
  assert.equal(re.paras[6].text, NEW2);
  // nothing changed: the original file comes back
  const same = await writeDocx(src, src.input);
  assert.equal(same.size, src.bytes.byteLength);
});

/* ---------------- PDF layout helpers ---------------- */

test("pdf: lines from items (superscripts, gaps, space items, right-to-left, reversed lam-alef)", () => {
  const lines = groupLines([
    { str: "continue", x: 119, y: 700, w: 40, h: 12 },
    { str: "Le texte", x: 72, y: 700, w: 40, h: 12 },
    { str: "1", x: 112, y: 704, w: 4, h: 7 },
    { str: "Suite au format", x: 72, y: 686, w: 70, h: 12 },
    { str: " ", x: 142, y: 686, w: 2, h: 0 }, // pdfjs: the space is its own zero-height item, gap below 0.2 × height
    { str: ".tflite", x: 144, y: 686, w: 30, h: 12 },
    { str: "بالعالم", x: 240, y: 500, w: 50, h: 12, dir: "rtl" },
    { str: "مرحبا", x: 300, y: 500, w: 40, h: 12, dir: "rtl" },
    { str: "اإلهداء واألشكال", x: 300, y: 480, w: 80, h: 12, dir: "rtl" },
  ]);
  assert.deepEqual(
    lines.map((l) => [l.text, l.y, l.h]),
    [
      ["Le texte1 continue", 700, 12],
      ["Suite au format .tflite", 686, 12],
      ["مرحبا بالعالم", 500, 12],
      ["الإهداء والأشكال", 480, 12],
    ],
  );
});

test("pdf: page numbers and table-of-contents lines", () => {
  for (const s of ["12", "- 12 -", "Page 12", "12/80", "page 3 sur 80", "١٢", "iv"]) assert.ok(isPageNumber(s), s);
  for (const s of ["Introduction", "2023 a été une année", "12 étudiants"]) assert.ok(!isPageNumber(s), s);
  for (const s of ["Introduction ........ 3", "1.2 Contexte . . . . . 12", "Conclusion………… 45", "المقدمة ........ ٣"]) assert.ok(isTocLine(s), s);
  for (const s of ["Introduction générale", "Le coût est de 3 dinars."]) assert.ok(!isTocLine(s), s);
});

test("pdf: running headers, footers and page numbers are removed", () => {
  const page = (n: number): PdfPage => ({
    top: 842,
    bottom: 0,
    lines: [
      { text: "Rapport de PFE 2024", x0: 72, x1: 300, y: 805, h: 9 },
      { text: `Texte unique de la page ${n}.`, x0: 72, x1: 400, y: 400, h: 12 },
      { text: `Page ${n} sur 4`, x0: 250, x1: 330, y: 30, h: 9 },
    ],
  });
  const out = stripRunning([1, 2, 3, 4].map(page));
  assert.deepEqual(
    out.map((p) => p.lines.map((l) => l.text)),
    [1, 2, 3, 4].map((n) => [`Texte unique de la page ${n}.`]),
  );
  // a lone number at the foot of a short document goes too
  const two = stripRunning([{ top: 842, bottom: 0, lines: [{ text: "Bonjour.", x0: 72, x1: 200, y: 700, h: 12 }, { text: "- 2 -", x0: 290, x1: 310, y: 30, h: 9 }] }]);
  assert.deepEqual(two[0].lines.map((l) => l.text), ["Bonjour."]);
  // a header lower than the 8% zone still goes when it is each page's first line
  const low = stripRunning(
    ["Premier paragraphe.", "Deuxième partie du texte.", "Fin du chapitre."].map((body) => ({
      top: 842,
      bottom: 0,
      lines: [
        { text: "Stage : Tunisie Telecom", x0: 72, x1: 300, y: 758, h: 11 },
        { text: body, x0: 72, x1: 300, y: 600, h: 12 },
      ],
    })),
  );
  assert.deepEqual(low.map((p) => p.lines.length), [1, 1, 1]);
});

test("pdf: wrapped table-of-contents entries and numbered headings", () => {
  const L = (text: string, y: number, h = 12) => ({ text, x0: 72, x1: 500, y, h });
  const toc = stripToc([
    L("Liste des tableaux", 780, 20),
    L("3.1 Résumé des bases de données utilisées pour la", 740),
    L("détection des maladies . . . . . . . . . . 34", 726),
    L("3.2 Évolution des courbes . . . . . . . . . . 41", 712),
    L("3.3 Caractéristiques techniques 52", 698),
    L("3.4 Comparaison des modèles . . . . . . . . . 55", 684),
    L("3.5 Coûts du prototype . . . . . . . . . . . 58", 670),
  ]);
  assert.deepEqual(toc.map((l) => l.text), ["Liste des tableaux"]);
  const text = pdfText([
    {
      top: 842,
      bottom: 0,
      lines: [
        L("Le modèle a été entraîné sur trois jeux de données publics et privés.", 700),
        L("3.5.5 Intégration du modèle dans l'application", 680),
        L("3.5.5.1 Chargement du modèle", 666),
        L("Le modèle est chargé au démarrage de l'application mobile.", 646),
      ],
    },
  ]);
  assert.deepEqual(text.split("\n\n"), [
    "Le modèle a été entraîné sur trois jeux de données publics et privés.",
    "### 3.5.5 Intégration du modèle dans l'application",
    "### 3.5.5.1 Chargement du modèle",
    "Le modèle est chargé au démarrage de l'application mobile.",
  ]);
});

/* ---------------- importDocument ---------------- */

test("importDocument: routing and errors", async () => {
  const txt = await importDocument(new File(["Bonjour\r\nle monde"], "note.txt"));
  assert.deepEqual([txt.kind, txt.text, txt.kept], ["txt", "Bonjour\nle monde", 0]);
  assert.equal((await importDocument(new File(["# T"], "a.md"))).kind, "md");
  await assert.rejects(importDocument(new File(["x"], "old.doc")), /^Error: doc$/);
  await assert.rejects(importDocument(new File(["x"], "slides.pptx")), /^Error: unsupported$/);
  const ole = new Uint8Array(1024);
  ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(importDocument(new File([ole], "renamed.docx")), /^Error: doc$/);
  ole.set(new Uint8Array(Buffer.from("EncryptedPackage", "utf16le")), 512);
  await assert.rejects(importDocument(new File([ole], "locked.docx")), /^Error: encrypted$/);
  const docx = await importDocument(new File([await fixture()], "rapport.docx"));
  assert.equal(docx.kind, "docx");
  assert.equal(docx.kept, 11);
  assert.ok(docx.docx && docx.text === docx.docx.input);
});

test("writeDocx: links and bookmarks", async () => {
  const zip = await JSZip.loadAsync(await fixture());
  const link = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://www.ins.tn" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>le site officiel</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const body =
    para(run("Introduction"), pStyle("Heading1")) +
    para(
      `<w:bookmarkStart w:id="7" w:name="_Ref1"/>` +
        run("Les chiffres viennent de ") +
        link +
        run(" et du portail ") +
        `<w:hyperlink r:id="rId9"><w:r><w:t>https://data.gov.tn</w:t></w:r></w:hyperlink>` +
        run(" publié en 2023.") +
        `<w:bookmarkEnd w:id="7"/>`,
    );
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`);
  const src = await readDocx(await zip.generateAsync({ type: "arraybuffer" }), "liens.docx");
  assert.deepEqual(src.input.split("\n\n"), ["# Introduction", "Les chiffres viennent de le site officiel et du portail https://data.gov.tn publié en 2023."]);

  const reworded = "Ces données proviennent du site de l'institut et du portail https://data.gov.tn mis en ligne en 2023.";
  const a = await roundTrip(src, `# Introduction\n\n${reworded}`);
  const pa = ps(a.after)[1];
  assert.equal(a.re.paras[1].text, reworded); // the reworded link text is not inserted a second time
  assert.equal(pa.getElementsByTagNameNS(W, "instrText").length, 0);
  assert.equal(ts(pa.getElementsByTagNameNS(W, "hyperlink")[0]), "https://data.gov.tn");
  assert.equal(pa.getElementsByTagNameNS(W, "bookmarkStart").length, 1);
  assert.equal(pa.getElementsByTagNameNS(W, "bookmarkEnd").length, 1);

  const kept = "Ces données viennent de le site officiel et du portail https://data.gov.tn en 2023.";
  const b = await roundTrip(src, `# Introduction\n\n${kept}`);
  assert.equal(b.re.paras[1].text, kept);
  assert.ok(ser(ps(b.after)[1]).includes("HYPERLINK"));
});

test("readDocx: without headings the cover stops after the first paragraphs", async () => {
  const zip = await JSZip.loadAsync(await fixture());
  const body = Array.from({ length: 20 }, (_, k) => para(run(`Mesure numéro ${k + 1} relevée au laboratoire.`))).join("");
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`);
  const src = await readDocx(await zip.generateAsync({ type: "arraybuffer" }), "tp.docx");
  assert.equal(src.paras.filter((p) => p.why === "cover").length, 12);
  assert.equal(src.paras.filter((p) => p.kind === "body").length, 8);
});

test("pdf: headings, paragraphs, hyphenation, page continuation, lists and footnotes", () => {
  const L = (text: string, y: number, w = 450, h = 12) => ({ text, x0: 72, x1: 72 + w, y, h });
  const pages: PdfPage[] = [
    {
      top: 842,
      bottom: 0,
      lines: [
        L("Chapitre 1 : Introduction", 760, 300, 20),
        L("Les entreprises modernes gèrent des volumes de données crois-", 700),
        L("sants et doivent automatiser leurs processus internes pour", 686),
        L("rester compétitives sur le marché.", 672, 200),
        L("Ce rapport présente la solution développée durant le stage", 650),
        L("et les résultats obtenus lors des tests réalisés en entreprise", 636),
        L("1 Source : enquête interne, 2023.", 60, 200, 9),
      ],
    },
    {
      top: 842,
      bottom: 0,
      lines: [L("auprès des utilisateurs finaux.", 780, 180), L("- Premier objectif du projet", 766, 200), L("- Second objectif du projet", 752, 200)],
    },
  ];
  assert.deepEqual(pdfText(pages).split("\n\n"), [
    "# Chapitre 1 : Introduction",
    "Les entreprises modernes gèrent des volumes de données croissants et doivent automatiser leurs processus internes pour rester compétitives sur le marché.",
    "Ce rapport présente la solution développée durant le stage et les résultats obtenus lors des tests réalisés en entreprise auprès des utilisateurs finaux.",
    "1 Source : enquête interne, 2023.",
    "- Premier objectif du projet",
    "- Second objectif du projet",
  ]);
});
