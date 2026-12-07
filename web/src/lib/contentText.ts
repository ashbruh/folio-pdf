/**
 * Real text removal for "edit existing text" / white-out.
 *
 * Parses a page's content stream, replays the text state (fonts, sizes, Tm/CTM, spacing) to find
 * where every glyph lands on the displayed page, and rewrites the text-showing operators so that
 * glyphs inside the target regions are deleted from the file. Remaining glyphs keep their exact
 * positions (removed glyphs are replaced by equivalent TJ spacing).
 */
import {
  PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream,
  decodePDFRawStream, type PDFDocument, type PDFPage,
} from "pdf-lib";
import { Encodings, Font as StdFont } from "@pdf-lib/standard-fonts";
import { compose, pageViewport, type Mat } from "./geometry";

export type FontFamily = "helvetica" | "times" | "courier";

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GlyphStyle {
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  /** effective size in display units */
  size: number;
  color: string;
  baseFont: string;
}

interface Tok {
  t: "num" | "name" | "str" | "hex" | "arr" | "dict" | "op" | "bool" | "null" | "inline";
  v: any;
  s: number; // start offset in source
  e: number; // end offset
}

// ------------------------------------------------------------------ tokenizer
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  const stack: { start: number; items: Tok[]; kind: "arr" | "dict" }[] = [];
  const push = (tok: Tok) => (stack.length ? stack[stack.length - 1].items.push(tok) : out.push(tok));
  while (i < n) {
    const c = src.charCodeAt(i);
    if (WS.has(c)) { i++; continue; }
    if (c === 37 /* % */) { while (i < n && src[i] !== "\n" && src[i] !== "\r") i++; continue; }
    const start = i;
    if (c === 40 /* ( */) {
      let depth = 1; i++;
      let bytes = "";
      while (i < n && depth > 0) {
        const ch = src[i];
        if (ch === "\\") {
          const nx = src[i + 1];
          if (nx === undefined) { i++; break; }
          if (/[0-7]/.test(nx)) {
            let oct = nx; i += 2;
            while (oct.length < 3 && /[0-7]/.test(src[i])) oct += src[i++];
            bytes += String.fromCharCode(parseInt(oct, 8) & 255);
            continue;
          }
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" };
          if (nx === "\r") { i += src[i + 2] === "\n" ? 3 : 2; continue; }
          if (nx === "\n") { i += 2; continue; }
          bytes += map[nx] ?? nx; i += 2; continue;
        }
        if (ch === "(") depth++;
        else if (ch === ")") { depth--; if (depth === 0) { i++; break; } }
        bytes += ch; i++;
      }
      push({ t: "str", v: bytes, s: start, e: i });
      continue;
    }
    if (c === 60 /* < */) {
      if (src[i + 1] === "<") { stack.push({ start, items: [], kind: "dict" }); i += 2; continue; }
      i++;
      let hex = "";
      while (i < n && src[i] !== ">") { if (!WS.has(src.charCodeAt(i))) hex += src[i]; i++; }
      i++;
      if (hex.length % 2) hex += "0";
      let bytes = "";
      for (let k = 0; k < hex.length; k += 2) bytes += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16) || 0);
      push({ t: "hex", v: bytes, s: start, e: i });
      continue;
    }
    if (c === 62 /* > */ && src[i + 1] === ">") {
      i += 2;
      const fr = stack.pop();
      if (fr) push({ t: "dict", v: fr.items, s: fr.start, e: i });
      continue;
    }
    if (c === 91 /* [ */) { stack.push({ start, items: [], kind: "arr" }); i++; continue; }
    if (c === 93 /* ] */) {
      i++;
      const fr = stack.pop();
      if (fr) push({ t: "arr", v: fr.items, s: fr.start, e: i });
      continue;
    }
    if (c === 47 /* / */) {
      i++;
      while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
      push({ t: "name", v: src.slice(start + 1, i), s: start, e: i });
      continue;
    }
    // number or operator / keyword
    while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
    if (i === start) { i++; continue; } // stray delimiter
    const word = src.slice(start, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) push({ t: "num", v: parseFloat(word), s: start, e: i });
    else if (word === "true" || word === "false") push({ t: "bool", v: word === "true", s: start, e: i });
    else if (word === "null") push({ t: "null", v: null, s: start, e: i });
    else if (word === "BI" && !stack.length) {
      // inline image: skip until EI that follows binary data
      const id = src.indexOf("ID", i);
      let j = id < 0 ? n : id + 3;
      while (j < n) {
        const k = src.indexOf("EI", j);
        if (k < 0) { j = n; break; }
        const before = src.charCodeAt(k - 1), after = src.charCodeAt(k + 2);
        if (WS.has(before) && (k + 2 >= n || WS.has(after))) { j = k + 2; break; }
        j = k + 2;
      }
      out.push({ t: "inline", v: null, s: start, e: j });
      i = j;
    } else push({ t: "op", v: word, s: start, e: i });
  }
  return out;
}

// ------------------------------------------------------------------ fonts
const winAnsiCodeToName: Record<number, string> = {};
for (const [, [code, name]] of Object.entries((Encodings.WinAnsi as any).unicodeMappings as Record<string, [number, string]>)) {
  if (winAnsiCodeToName[code] === undefined) winAnsiCodeToName[code] = name;
}
const standardCodeToName = { ...winAnsiCodeToName, 39: "quoteright", 96: "quoteleft" };

const STD_ALIASES: Record<string, string> = {
  Arial: "Helvetica", "Arial,Bold": "Helvetica-Bold", "Arial,Italic": "Helvetica-Oblique", "Arial,BoldItalic": "Helvetica-BoldOblique",
  ArialMT: "Helvetica", "Arial-BoldMT": "Helvetica-Bold", "Arial-ItalicMT": "Helvetica-Oblique", "Arial-BoldItalicMT": "Helvetica-BoldOblique",
  TimesNewRoman: "Times-Roman", "TimesNewRoman,Bold": "Times-Bold", "TimesNewRoman,Italic": "Times-Italic", "TimesNewRoman,BoldItalic": "Times-BoldItalic",
  TimesNewRomanPSMT: "Times-Roman", "TimesNewRomanPS-BoldMT": "Times-Bold", "TimesNewRomanPS-ItalicMT": "Times-Italic", "TimesNewRomanPS-BoldItalicMT": "Times-BoldItalic",
  CourierNew: "Courier", CourierNewPSMT: "Courier", "CourierNewPS-BoldMT": "Courier-Bold",
};
const STD_NAMES = new Set(["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique", "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique", "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Symbol", "ZapfDingbats"]);
const stdCache = new Map<string, StdFont>();

interface FontInfo {
  twoByte: boolean;
  /** horizontal advance of a code, in text space units per 1 unit of font size */
  width(code: number): number;
  baseFont: string;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
}

function num(o: any): number {
  return o instanceof PDFNumber ? o.asNumber() : typeof o === "number" ? o : 0;
}

function fontInfo(doc: PDFDocument, fontDict: PDFDict | undefined): FontInfo {
  const ctx = doc.context;
  const get = (d: PDFDict | undefined, k: string) => (d ? ctx.lookup(d.get(PDFName.of(k))) : undefined);
  const nameOf = (o: any) => (o instanceof PDFName ? o.decodeText() : "");
  const subtype = nameOf(get(fontDict, "Subtype"));
  let baseFont = nameOf(get(fontDict, "BaseFont")).replace(/^[A-Z]{6}\+/, "");
  let descriptor = get(fontDict, "FontDescriptor") as PDFDict | undefined;
  let widthFn: (code: number) => number;
  let twoByte = false;

  if (subtype === "Type0") {
    twoByte = true;
    const desc = get(fontDict, "DescendantFonts");
    const cid = (desc instanceof PDFArray ? ctx.lookup(desc.get(0)) : undefined) as PDFDict | undefined;
    if (!baseFont) baseFont = nameOf(get(cid, "BaseFont")).replace(/^[A-Z]{6}\+/, "");
    descriptor = (get(cid, "FontDescriptor") as PDFDict | undefined) ?? descriptor;
    const dw = get(cid, "DW");
    const defaultW = dw ? num(dw) : 1000;
    const map = new Map<number, number>();
    const W = get(cid, "W");
    if (W instanceof PDFArray) {
      let k = 0;
      while (k < W.size()) {
        const first = num(ctx.lookup(W.get(k)));
        const nxt = ctx.lookup(W.get(k + 1));
        if (nxt instanceof PDFArray) {
          for (let m = 0; m < nxt.size(); m++) map.set(first + m, num(ctx.lookup(nxt.get(m))));
          k += 2;
        } else {
          const last = num(nxt), w = num(ctx.lookup(W.get(k + 2)));
          for (let c = first; c <= last && c - first < 65536; c++) map.set(c, w);
          k += 3;
        }
      }
    }
    widthFn = (code) => (map.get(code) ?? defaultW) / 1000;
  } else {
    let scale = 0.001;
    if (subtype === "Type3") {
      const fm = get(fontDict, "FontMatrix");
      if (fm instanceof PDFArray) scale = num(ctx.lookup(fm.get(0)));
    }
    const widths = get(fontDict, "Widths");
    const firstChar = num(get(fontDict, "FirstChar"));
    const missing = descriptor ? num(get(descriptor, "MissingWidth")) : 0;
    // code -> glyph name (for standard 14 fonts without /Widths)
    const enc = get(fontDict, "Encoding");
    let codeToName: Record<number, string> = standardCodeToName;
    const diffs: Record<number, string> = {};
    if (enc instanceof PDFName) {
      if (enc.decodeText() === "WinAnsiEncoding" || enc.decodeText() === "MacRomanEncoding") codeToName = winAnsiCodeToName;
    } else if (enc instanceof PDFDict) {
      const base = get(enc, "BaseEncoding");
      if (base instanceof PDFName && base.decodeText() !== "StandardEncoding") codeToName = winAnsiCodeToName;
      const d = get(enc, "Differences");
      if (d instanceof PDFArray) {
        let code = 0;
        for (let k = 0; k < d.size(); k++) {
          const it = ctx.lookup(d.get(k));
          if (it instanceof PDFNumber) code = it.asNumber();
          else if (it instanceof PDFName) diffs[code++] = it.decodeText();
        }
      }
    }
    const stdName = STD_ALIASES[baseFont] ?? baseFont;
    let std: StdFont | undefined;
    if (!(widths instanceof PDFArray) && STD_NAMES.has(stdName)) {
      if (!stdCache.has(stdName)) stdCache.set(stdName, StdFont.load(stdName as any));
      std = stdCache.get(stdName);
    }
    widthFn = (code) => {
      if (widths instanceof PDFArray) {
        const idx = code - firstChar;
        if (idx >= 0 && idx < widths.size()) return num(ctx.lookup(widths.get(idx))) * scale;
        return missing * scale;
      }
      if (std) {
        const name = diffs[code] ?? codeToName[code];
        const w = name ? std.getWidthOfGlyph(name) : undefined;
        return (typeof w === "number" ? w : 500) / 1000;
      }
      return (missing || 500) * scale;
    };
  }

  const flags = descriptor ? num(get(descriptor, "Flags")) : 0;
  const weight = descriptor ? num(get(descriptor, "FontWeight")) : 0;
  const italicAngle = descriptor ? num(get(descriptor, "ItalicAngle")) : 0;
  const lname = baseFont.toLowerCase();
  const family: FontFamily = /courier|mono|consol|code|typewriter/.test(lname) || flags & 1
    ? "courier"
    : /sans|arial|helvet|verdana|calibri|segoe|tahoma|roboto|inter|open|lato|aptos|gothic/.test(lname)
      ? "helvetica"
      : /times|serif|roman|georgia|garamond|cambria|book|minion|palatino|baskerville|caslon/.test(lname) || flags & 2
        ? "times"
        : "helvetica";
  return {
    twoByte,
    width: widthFn,
    baseFont,
    family,
    bold: /bold|black|heavy|semibold|demi/.test(lname) || weight >= 600 || !!(flags & (1 << 18)),
    italic: /italic|oblique/.test(lname) || italicAngle !== 0 || !!(flags & (1 << 6)),
  };
}

// ------------------------------------------------------------------ interpreter
interface GState {
  ctm: Mat;
  fill: string;
  Tc: number;
  Tw: number;
  Th: number;
  TL: number;
  Ts: number;
  Tr: number;
  font: FontInfo | null;
  fontSize: number;
}

interface Glyph {
  bytes: string;
  code: number;
  /** advance in text space (already includes Tc/Tw/Th) */
  tx: number;
  /** glyph centre, display coordinates */
  cx: number;
  cy: number;
  size: number;
  invisible: boolean;
}

interface ShowOp {
  op: string; // Tj TJ ' "
  s: number;
  e: number;
  /** TJ parts in order: glyph runs and numbers */
  parts: ({ glyphs: Glyph[] } | { adj: number })[];
  fontSize: number;
  Th: number;
  font: FontInfo | null;
  fill: string;
  prefix: string; // operators to re-emit for ' and "
}

const toHex = (n: number) => n.toString(16).padStart(2, "0");
function rgbHex(r: number, g: number, b: number) {
  const c = (v: number) => toHex(Math.max(0, Math.min(255, Math.round(v * 255))));
  return `#${c(r)}${c(g)}${c(b)}`;
}

interface Analysis {
  src: string;
  ops: ShowOp[];
}

function readContents(doc: PDFDocument, page: PDFPage): string | null {
  const ctx = doc.context;
  const raw = page.node.get(PDFName.of("Contents"));
  if (!raw) return "";
  const resolved = ctx.lookup(raw);
  const streams: PDFStream[] = [];
  if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const s = ctx.lookup(resolved.get(i));
      if (s instanceof PDFStream) streams.push(s);
    }
  } else if (resolved instanceof PDFStream) streams.push(resolved);
  let out = "";
  for (const s of streams) {
    let bytes: Uint8Array;
    try {
      bytes = s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : (s as any).getContents();
    } catch {
      return null; // unsupported filter
    }
    let str = "";
    for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192));
    out += str + "\n";
  }
  return out;
}

function analyze(doc: PDFDocument, page: PDFPage): Analysis | null {
  const src = readContents(doc, page);
  if (src === null) return null;
  const ctx = doc.context;
  const vp = pageViewport(page);
  const resources = page.node.Resources();
  const fontsDict = resources ? (ctx.lookup(resources.get(PDFName.of("Font"))) as PDFDict | undefined) : undefined;
  const fontCache = new Map<string, FontInfo>();
  const getFont = (name: string) => {
    if (!fontCache.has(name)) {
      const ref = fontsDict?.get(PDFName.of(name));
      const d = ref ? (ctx.lookup(ref) as PDFDict) : undefined;
      fontCache.set(name, fontInfo(doc, d instanceof PDFDict ? d : undefined));
    }
    return fontCache.get(name)!;
  };

  const tokens = tokenize(src);
  let gs: GState = { ctm: [1, 0, 0, 1, 0, 0], fill: "#000000", Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0, Tr: 0, font: null, fontSize: 0 };
  const stack: GState[] = [];
  let Tm: Mat = [1, 0, 0, 1, 0, 0];
  let Tlm: Mat = [1, 0, 0, 1, 0, 0];
  const ops: ShowOp[] = [];
  let operands: Tok[] = [];

  const showString = (bytes: string, glyphs: Glyph[]) => {
    const f = gs.font;
    const step = f?.twoByte ? 2 : 1;
    for (let k = 0; k + step <= bytes.length; k += step) {
      const b = bytes.slice(k, k + step);
      const code = step === 2 ? (b.charCodeAt(0) << 8) | b.charCodeAt(1) : b.charCodeAt(0);
      const w0 = f ? f.width(code) : 0.5;
      const tx = (w0 * gs.fontSize + gs.Tc + (step === 1 && code === 32 ? gs.Tw : 0)) * gs.Th;
      const trm = compose(gs.ctm, compose(Tm, [gs.fontSize * gs.Th, 0, 0, gs.fontSize, 0, gs.Ts]));
      const px = trm[0] * (w0 / 2) + trm[2] * 0.3 + trm[4];
      const py = trm[1] * (w0 / 2) + trm[3] * 0.3 + trm[5];
      const d = vp.transform;
      glyphs.push({
        bytes: b,
        code,
        tx,
        cx: d[0] * px + d[2] * py + d[4],
        cy: d[1] * px + d[3] * py + d[5],
        size: Math.hypot(trm[2], trm[3]),
        invisible: gs.Tr === 3 || gs.Tr === 7,
      });
      Tm = compose(Tm, [1, 0, 0, 1, tx, 0]);
    }
  };
  const nextLine = () => {
    Tlm = compose(Tlm, [1, 0, 0, 1, 0, -gs.TL]);
    Tm = Tlm;
  };

  for (const tok of tokens) {
    if (tok.t !== "op") {
      if (tok.t !== "inline") operands.push(tok);
      else operands = [];
      continue;
    }
    const o = tok.v as string;
    const nums = operands.map((x) => (x.t === "num" ? x.v : 0));
    const first = operands[0];
    switch (o) {
      case "q": stack.push({ ...gs }); break;
      case "Q": if (stack.length) gs = stack.pop()!; break;
      case "cm": if (nums.length === 6) gs.ctm = compose(gs.ctm, nums as Mat); break;
      case "BT": Tm = [1, 0, 0, 1, 0, 0]; Tlm = Tm; break;
      case "Tc": gs.Tc = nums[0] ?? 0; break;
      case "Tw": gs.Tw = nums[0] ?? 0; break;
      case "Tz": gs.Th = (nums[0] ?? 100) / 100; break;
      case "TL": gs.TL = nums[0] ?? 0; break;
      case "Ts": gs.Ts = nums[0] ?? 0; break;
      case "Tr": gs.Tr = nums[0] ?? 0; break;
      case "Tf":
        if (operands.length >= 2 && first.t === "name") {
          gs.font = getFont(first.v);
          gs.fontSize = nums[1];
        }
        break;
      case "Td": Tlm = compose(Tlm, [1, 0, 0, 1, nums[0] ?? 0, nums[1] ?? 0]); Tm = Tlm; break;
      case "TD": gs.TL = -(nums[1] ?? 0); Tlm = compose(Tlm, [1, 0, 0, 1, nums[0] ?? 0, nums[1] ?? 0]); Tm = Tlm; break;
      case "Tm": if (nums.length === 6) { Tm = nums as Mat; Tlm = Tm; } break;
      case "T*": nextLine(); break;
      case "g": gs.fill = rgbHex(nums[0], nums[0], nums[0]); break;
      case "rg": gs.fill = rgbHex(nums[0], nums[1], nums[2]); break;
      case "k": { const [c, m, y, kk] = nums; gs.fill = rgbHex((1 - c) * (1 - kk), (1 - m) * (1 - kk), (1 - y) * (1 - kk)); break; }
      case "sc": case "scn": {
        const ns = operands.filter((x) => x.t === "num").map((x) => x.v as number);
        if (ns.length === 1) gs.fill = rgbHex(ns[0], ns[0], ns[0]);
        else if (ns.length === 3) gs.fill = rgbHex(ns[0], ns[1], ns[2]);
        else if (ns.length === 4) gs.fill = rgbHex((1 - ns[0]) * (1 - ns[3]), (1 - ns[1]) * (1 - ns[3]), (1 - ns[2]) * (1 - ns[3]));
        break;
      }
      case "Tj": case "'": case '"': case "TJ": {
        let prefix = "";
        if (o === "'") { nextLine(); prefix = "T* "; }
        if (o === '"') {
          gs.Tw = nums[0] ?? 0; gs.Tc = nums[1] ?? 0; nextLine();
          prefix = `${fmt(gs.Tw)} Tw ${fmt(gs.Tc)} Tc T* `;
        }
        const op: ShowOp = { op: o, s: operands[0]?.s ?? tok.s, e: tok.e, parts: [], fontSize: gs.fontSize, Th: gs.Th, font: gs.font, fill: gs.fill, prefix };
        const strTok = operands[operands.length - 1];
        if (o === "TJ") {
          if (strTok?.t === "arr") {
            for (const el of strTok.v as Tok[]) {
              if (el.t === "num") {
                op.parts.push({ adj: el.v });
                Tm = compose(Tm, [1, 0, 0, 1, (-el.v / 1000) * gs.fontSize * gs.Th, 0]);
              } else if (el.t === "str" || el.t === "hex") {
                const glyphs: Glyph[] = [];
                showString(el.v, glyphs);
                op.parts.push({ glyphs });
              }
            }
          }
        } else if (strTok && (strTok.t === "str" || strTok.t === "hex")) {
          const glyphs: Glyph[] = [];
          showString(strTok.v, glyphs);
          op.parts.push({ glyphs });
        }
        ops.push(op);
        break;
      }
    }
    operands = [];
  }
  return { src, ops };
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

const inside = (g: Glyph, regions: Region[]) => regions.some((r) => g.cx >= r.x - 0.5 && g.cx <= r.x + r.w + 0.5 && g.cy >= r.y - 0.5 && g.cy <= r.y + r.h + 0.5);

/** Style of the first visible glyph inside the region (for matching replacement text). */
const analysisCache = new WeakMap<PDFPage, Analysis | null>();
export function styleAt(doc: PDFDocument, pageIndex: number, region: Region): GlyphStyle | null {
  const page = doc.getPage(pageIndex);
  if (!analysisCache.has(page)) analysisCache.set(page, analyze(doc, page));
  const a = analysisCache.get(page);
  if (!a) return null;
  for (const op of a.ops) {
    for (const p of op.parts) {
      if (!("glyphs" in p)) continue;
      for (const g of p.glyphs) {
        if (!g.invisible && g.code !== 32 && inside(g, [region])) {
          const f = op.font;
          return { family: f?.family ?? "helvetica", bold: !!f?.bold, italic: !!f?.italic, size: g.size, color: op.fill, baseFont: f?.baseFont ?? "" };
        }
      }
    }
  }
  return null;
}

export interface RemovalResult {
  /** visible glyphs removed per region index */
  removedPerRegion: number[];
}

/**
 * Delete every glyph whose centre lies inside one of the regions (display coordinates)
 * from the page content. Returns how many visible glyphs each region removed.
 */
export function removeTextInRegions(doc: PDFDocument, page: PDFPage, regions: Region[]): RemovalResult {
  const result: RemovalResult = { removedPerRegion: regions.map(() => 0) };
  if (!regions.length) return result;
  const a = analyze(doc, page);
  if (!a) return result;
  const edits: { s: number; e: number; text: string }[] = [];
  for (const op of a.ops) {
    let touched = false;
    for (const p of op.parts) {
      if (!("glyphs" in p)) continue;
      for (const g of p.glyphs) {
        const idx = regions.findIndex((r) => inside(g, [r]));
        if (idx >= 0) {
          (g as any).remove = true;
          touched = true;
          if (!g.invisible && g.code !== 32) result.removedPerRegion[idx]++;
        }
      }
    }
    if (!touched) continue;
    const unit = op.fontSize * op.Th;
    if (!unit) continue;
    const els: string[] = [];
    let run = "";
    let pendingAdj = 0;
    const flushRun = () => {
      if (run) {
        if (pendingAdj) els.push(fmt(pendingAdj));
        pendingAdj = 0;
        els.push(`<${Array.from(run, (ch) => toHex(ch.charCodeAt(0))).join("")}>`);
        run = "";
      }
    };
    for (const p of op.parts) {
      if ("adj" in p) {
        flushRun();
        pendingAdj += p.adj;
        continue;
      }
      for (const g of p.glyphs) {
        if ((g as any).remove) {
          flushRun();
          pendingAdj += (-g.tx / unit) * 1000;
        } else {
          if (pendingAdj && !run) {
            els.push(fmt(pendingAdj));
            pendingAdj = 0;
          }
          run += g.bytes;
        }
      }
      flushRun();
    }
    if (pendingAdj) els.push(fmt(pendingAdj));
    edits.push({ s: op.s, e: op.e, text: `${op.prefix}[${els.join(" ")}] TJ` });
  }
  if (!edits.length) return result;
  edits.sort((x, y) => y.s - x.s);
  let src = a.src;
  for (const ed of edits) src = src.slice(0, ed.s) + ed.text + src.slice(ed.e);
  const bytes = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) bytes[i] = src.charCodeAt(i) & 255;
  const ref: PDFRef = doc.context.register(doc.context.flateStream(bytes));
  page.node.set(PDFName.of("Contents"), ref);
  return result;
}
