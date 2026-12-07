import { BlendMode, concatTransformationMatrix, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { compose, pageViewport, type Mat } from "../../lib/geometry";
import { embedUnicodeFont } from "../../lib/fonts";
import { createPdf, loadPdfLib } from "../../lib/util";
import type { CompareResult, Rect, Token } from "./engine";

const INK = rgb(0.13, 0.13, 0.16);
const MUTED = rgb(0.42, 0.45, 0.5);
const DEL = rgb(0.78, 0.13, 0.16);
const INS = rgb(0.1, 0.32, 0.82);
const RULE = rgb(0.85, 0.87, 0.9);

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      const cand = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(cand, size) <= width) line = cand;
      else {
        if (line) out.push(line);
        // hard-break very long words
        let w = word;
        while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
          let k = w.length - 1;
          while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
          out.push(w.slice(0, k));
          w = w.slice(k);
        }
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

/** Strip characters the embedded font cannot render (control chars etc.). */
function safe(s: string) {
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f�]/g, "");
}

export async function buildRedlineReport(args: {
  A: Token[];
  B: Token[];
  result: CompareResult;
  nameA: string;
  nameB: string;
  paper: "a4" | "letter";
  includeChangeTable: boolean;
}): Promise<Uint8Array> {
  const { A, B, result } = args;
  const doc = await createPdf();
  doc.setTitle(`Redline: ${args.nameA} vs ${args.nameB}`);
  doc.setCreator("Folio PDF");
  doc.setProducer("Folio PDF");
  const font = await embedUnicodeFont(doc, false);
  const bold = await embedUnicodeFont(doc, true);
  const [PW, PH] = PAGE_SIZES[args.paper];
  const M = 56;
  const left = M, right = PW - M, top = PH - M, bottom = M + 18;
  const size = 10.5, lh = 15.5;

  let page: PDFPage = doc.addPage([PW, PH]);
  let y = top;
  const newPage = () => {
    page = doc.addPage([PW, PH]);
    y = top;
  };

  // ---- cover / summary ----
  page.drawText("Redline comparison", { x: left, y: y - 22, size: 22, font: bold, color: INK });
  y -= 44;
  const meta: [string, string][] = [
    ["Original", args.nameA],
    ["Revised", args.nameB],
    ["Generated", new Date().toLocaleString()],
  ];
  for (const [k, v] of meta) {
    page.drawText(k, { x: left, y, size: 9.5, font: bold, color: MUTED });
    const lines = wrap(safe(v), font, 10, right - left - 80);
    lines.forEach((l, i) => page.drawText(l, { x: left + 80, y: y - i * 13, size: 10, font, color: INK }));
    y -= 13 * lines.length + 5;
  }
  y -= 10;
  const s = result.stats;
  const boxes: [string, string, typeof INK][] = [
    [String(s.changes), "changes", INK],
    [String(s.insertedWords), "words inserted", INS],
    [String(s.deletedWords), "words deleted", DEL],
    [`${Math.round(s.similarity * 100)}%`, "similarity", INK],
  ];
  const bw = (right - left - 30) / 4;
  boxes.forEach(([n, l, c], i) => {
    const x = left + i * (bw + 10);
    page.drawRectangle({ x, y: y - 52, width: bw, height: 52, borderColor: RULE, borderWidth: 1, color: rgb(0.98, 0.98, 0.99) });
    page.drawText(n, { x: x + 10, y: y - 28, size: 18, font: bold, color: c });
    page.drawText(l, { x: x + 10, y: y - 44, size: 8.5, font, color: MUTED });
  });
  y -= 76;
  // legend
  page.drawText("Legend:", { x: left, y, size: 9.5, font: bold, color: MUTED });
  let lx = left + 48;
  page.drawText("inserted text", { x: lx, y, size: 9.5, font, color: INS });
  const iw = font.widthOfTextAtSize("inserted text", 9.5);
  page.drawLine({ start: { x: lx, y: y - 2 }, end: { x: lx + iw, y: y - 2 }, thickness: 0.7, color: INS });
  page.drawLine({ start: { x: lx, y: y - 4 }, end: { x: lx + iw, y: y - 4 }, thickness: 0.7, color: INS });
  lx += iw + 20;
  page.drawText("deleted text", { x: lx, y, size: 9.5, font, color: DEL });
  const dw = font.widthOfTextAtSize("deleted text", 9.5);
  page.drawLine({ start: { x: lx, y: y + 3.2 }, end: { x: lx + dw, y: y + 3.2 }, thickness: 0.8, color: DEL });
  y -= 18;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.8, color: RULE });
  y -= 22;

  // ---- inline redline body ----
  type Style = "equal" | "insert" | "delete";
  const pieces: { text: string; style: Style; space: boolean; para: boolean }[] = [];
  for (const op of result.ops) {
    const [src, range, style]: [Token[], [number, number], Style] =
      op.type === "delete" ? [A, op.a, "delete"] : op.type === "insert" ? [B, op.b, "insert"] : [B, op.b, "equal"];
    for (let i = range[0]; i < range[1]; i++) {
      const t = src[i];
      const text = safe(t.text);
      if (!text) continue;
      const prev = pieces[pieces.length - 1];
      // keep a visible gap between a deletion and the insertion that replaces it
      const space = t.space || (!!prev && prev.style !== style && style !== "equal" && !t.punct);
      pieces.push({ text, style, space, para: t.para });
    }
  }
  // Group pieces that are not separated by whitespace so they wrap together (e.g. "(" + "60" + ")").
  const units: (typeof pieces)[] = [];
  for (const pc of pieces) {
    if (!units.length || pc.space || pc.para) units.push([pc]);
    else units[units.length - 1].push(pc);
  }
  const spaceW = font.widthOfTextAtSize(" ", size);
  const color = (st: Style) => (st === "equal" ? INK : st === "insert" ? INS : DEL);
  let x = left;
  let lineHasContent = false;
  let prevStyle: Style | null = null;
  const nextLine = (extra = 0) => {
    y -= lh + extra;
    x = left;
    lineHasContent = false;
    prevStyle = null;
    if (y < bottom) newPage();
  };
  units.forEach((unit, ui) => {
    if (unit[0].para && ui > 0) nextLine(lh * 0.45);
    const width = unit.reduce((sum, pc) => sum + font.widthOfTextAtSize(pc.text, size), 0);
    const sp = lineHasContent ? spaceW : 0;
    if (lineHasContent && x + sp + width > right) nextLine();
    let cx = x + (lineHasContent ? spaceW : 0);
    unit.forEach((pc, pi) => {
      const w = font.widthOfTextAtSize(pc.text, size);
      // extend the underline/strike across the preceding space when the style continues
      const decoFrom = pi === 0 && prevStyle === pc.style && lineHasContent ? x : cx;
      page.drawText(pc.text, { x: cx, y, size, font, color: color(pc.style) });
      if (pc.style === "insert") {
        page.drawLine({ start: { x: decoFrom, y: y - 2 }, end: { x: cx + w, y: y - 2 }, thickness: 0.6, color: INS });
        page.drawLine({ start: { x: decoFrom, y: y - 3.8 }, end: { x: cx + w, y: y - 3.8 }, thickness: 0.6, color: INS });
      } else if (pc.style === "delete") {
        page.drawLine({ start: { x: decoFrom, y: y + size * 0.3 }, end: { x: cx + w, y: y + size * 0.3 }, thickness: 0.8, color: DEL });
      }
      cx += w;
      prevStyle = pc.style;
    });
    x = cx;
    lineHasContent = true;
  });
  if (!pieces.length) page.drawText("Both documents contain no extractable text. Run OCR on scanned files first.", { x: left, y, size, font, color: MUTED });

  // ---- change table ----
  if (args.includeChangeTable && result.changes.length) {
    newPage();
    page.drawText("Summary of changes", { x: left, y: y - 16, size: 16, font: bold, color: INK });
    y -= 40;
    const cols = [left, left + 28, left + 92, left + 92 + (right - left - 92) / 2];
    const colW = (right - left - 92) / 2 - 10;
    const header = () => {
      ["#", "Location", "Original", "Revised"].forEach((h, i) => page.drawText(h, { x: cols[i], y, size: 9, font: bold, color: MUTED }));
      y -= 6;
      page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.8, color: RULE });
      y -= 13;
    };
    header();
    for (const c of result.changes) {
      const trunc = (s: string) => (s.length > 600 ? s.slice(0, 600) + "…" : s);
      const la = c.aText ? wrap(safe(trunc(c.aText)), font, 8.8, colW) : ["—"];
      const lb = c.bText ? wrap(safe(trunc(c.bText)), font, 8.8, colW) : ["—"];
      const rows = Math.max(la.length, lb.length, 2);
      const need = rows * 11.5 + 10;
      if (y - need < bottom) {
        newPage();
        header();
      }
      page.drawText(String(c.id + 1), { x: cols[0], y, size: 8.8, font: bold, color: INK });
      const label = c.type === "insert" ? "Inserted" : c.type === "delete" ? "Deleted" : "Replaced";
      page.drawText(label, { x: cols[1], y, size: 8.8, font, color: c.type === "insert" ? INS : c.type === "delete" ? DEL : INK });
      page.drawText(`p. ${c.aPage + 1} / ${c.bPage + 1}`, { x: cols[1], y: y - 11.5, size: 8, font, color: MUTED });
      la.forEach((l, i) => page.drawText(l, { x: cols[2], y: y - i * 11.5, size: 8.8, font, color: c.aText ? DEL : MUTED }));
      lb.forEach((l, i) => page.drawText(l, { x: cols[3], y: y - i * 11.5, size: 8.8, font, color: c.bText ? INS : MUTED }));
      y -= rows * 11.5 + 4;
      page.drawLine({ start: { x: left, y: y + 2 }, end: { x: right, y: y + 2 }, thickness: 0.4, color: RULE });
      y -= 9;
    }
  }

  // ---- footers ----
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const label = `Redline · ${safe(args.nameA)} → ${safe(args.nameB)}`;
    const t = label.length > 90 ? label.slice(0, 89) + "…" : label;
    p.drawText(t, { x: left, y: M - 22, size: 7.5, font, color: MUTED });
    const n = `${i + 1} / ${pages.length}`;
    p.drawText(n, { x: right - font.widthOfTextAtSize(n, 7.5), y: M - 22, size: 7.5, font, color: MUTED });
  });
  return doc.save();
}

export interface Mark extends Rect {
  kind: "insert" | "delete";
}

/** Side-by-side PDF: original (left) and revised (right) with changes highlighted, as vectors. */
export async function buildSideBySide(args: {
  bytesA: Uint8Array;
  bytesB: Uint8Array;
  marksA: Mark[];
  marksB: Mark[];
  nameA: string;
  nameB: string;
}): Promise<Uint8Array> {
  const [srcA, srcB] = await Promise.all([loadPdfLib(args.bytesA), loadPdfLib(args.bytesB)]);
  const out = await createPdf();
  out.setTitle(`Comparison: ${args.nameA} vs ${args.nameB}`);
  out.setProducer("Folio PDF");
  const font = await embedUnicodeFont(out, true);
  const n = Math.max(srcA.getPageCount(), srcB.getPageCount());
  const gutter = 24, head = 30, pad = 18;

  for (let i = 0; i < n; i++) {
    const pa = i < srcA.getPageCount() ? srcA.getPage(i) : null;
    const pb = i < srcB.getPageCount() ? srcB.getPage(i) : null;
    const va = pa ? pageViewport(pa) : null;
    const vb = pb ? pageViewport(pb) : null;
    const wA = va?.width ?? vb!.width, hA = va?.height ?? vb!.height;
    const wB = vb?.width ?? va!.width, hB = vb?.height ?? va!.height;
    const W = pad + wA + gutter + wB + pad;
    const H = head + Math.max(hA, hB) + pad;
    const page = out.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(0.93, 0.94, 0.96) });

    const place = async (src: typeof pa, vp: typeof va, ox: number, w: number, h: number, marks: Mark[], label: string, labelColor: ReturnType<typeof rgb>) => {
      const oy = head;
      page.drawText(label, { x: ox, y: H - 20, size: 10, font, color: labelColor });
      if (!src || !vp) {
        page.drawRectangle({ x: ox, y: H - oy - h, width: w, height: h, borderColor: RULE, borderWidth: 1, color: rgb(1, 1, 1) });
        page.drawText("(no page)", { x: ox + w / 2 - 25, y: H - oy - h / 2, size: 10, font, color: MUTED });
        return;
      }
      page.drawRectangle({ x: ox, y: H - oy - h, width: w, height: h, color: rgb(1, 1, 1) });
      const crop = src.getCropBox();
      const emb = await out.embedPage(src, { left: crop.x, bottom: crop.y, right: crop.x + crop.width, top: crop.y + crop.height });
      const G: Mat = [1, 0, 0, -1, ox, H - oy];
      const m = compose(G, compose(vp.transform, [1, 0, 0, 1, crop.x, crop.y]));
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
      page.drawPage(emb, { x: 0, y: 0 });
      page.pushOperators(popGraphicsState());
      for (const mk of marks) {
        if (mk.page !== i) continue;
        const color = mk.kind === "insert" ? rgb(0.25, 0.55, 1) : rgb(1, 0.3, 0.3);
        page.drawRectangle({ x: ox + mk.x, y: H - oy - mk.y - mk.h, width: mk.w, height: mk.h, color, opacity: 0.32, blendMode: BlendMode.Multiply });
        if (mk.kind === "delete") {
          page.drawLine({ start: { x: ox + mk.x, y: H - oy - mk.y - mk.h * 0.55 }, end: { x: ox + mk.x + mk.w, y: H - oy - mk.y - mk.h * 0.55 }, thickness: 0.9, color: DEL });
        } else {
          page.drawLine({ start: { x: ox + mk.x, y: H - oy - mk.y - mk.h - 0.5 }, end: { x: ox + mk.x + mk.w, y: H - oy - mk.y - mk.h - 0.5 }, thickness: 0.9, color: INS });
        }
      }
    };
    await place(pa, va, pad, wA, hA, args.marksA, `ORIGINAL · page ${i + 1}`, DEL);
    await place(pb, vb, pad + wA + gutter, wB, hB, args.marksB, `REVISED · page ${i + 1}`, INS);
  }
  return out.save();
}
