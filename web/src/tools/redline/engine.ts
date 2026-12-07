import { getTextBoxes, type PDFDocumentProxy, type TextBox } from "../../lib/pdfjs";

export interface Rect {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Token {
  text: string;
  /** whitespace precedes this token in the source */
  space: boolean;
  /** paragraph (block) break precedes this token */
  para: boolean;
  /** first token on a new page */
  pageStart: boolean;
  rects: Rect[];
  punct: boolean;
}

export interface CompareOptions {
  ignoreCase: boolean;
  ignorePunctuation: boolean;
  /** Ignore text in the top/bottom N % of every page (headers, footers, page numbers). */
  marginPct: number;
}

export const DEFAULT_OPTIONS: CompareOptions = { ignoreCase: false, ignorePunctuation: false, marginPct: 0 };

const WORD = /[\p{L}\p{N}\p{M}_][\p{L}\p{N}\p{M}_'’.,:/@-]*[\p{L}\p{N}\p{M}_]|[\p{L}\p{N}\p{M}_]|[^\s]/gu;
const PUNCT_ONLY = /^[^\p{L}\p{N}]+$/u;

interface LineChar {
  ch: string;
  box: TextBox | null;
  /** index of char inside box.str */
  i: number;
}

/** Extract word tokens (with geometry) from a whole document. */
export async function tokenize(doc: PDFDocumentProxy, opts: CompareOptions, onProgress?: (p: number) => void): Promise<{ tokens: Token[]; sizes: { w: number; h: number }[] }> {
  const tokens: Token[] = [];
  const sizes: { w: number; h: number }[] = [];
  let pendingPara = true;
  let prevLine: { top: number; h: number; left: number; fs: number; short: boolean; page: number } | null = null;
  for (let p = 0; p < doc.numPages; p++) {
    const page = await doc.getPage(p + 1);
    const vp = page.getViewport({ scale: 1 });
    sizes.push({ w: vp.width, h: vp.height });
    const m = (opts.marginPct / 100) * vp.height;
    const boxes = (await getTextBoxes(page)).filter((b) => {
      const cy = b.y + b.h / 2;
      return cy >= m && cy <= vp.height - m;
    });
    page.cleanup();

    // Build visual lines
    const lines: TextBox[][] = [];
    let cur: TextBox[] = [];
    for (const b of boxes) {
      const prev = cur[cur.length - 1];
      const newLine = prev && (prev.eol || Math.abs(b.y + b.h - (prev.y + prev.h)) > Math.max(b.h, prev.h) * 0.6);
      if (newLine && !prev.eol) {
        lines.push(cur);
        cur = [];
      }
      if (b.str.length) cur.push(b);
      if (b.eol) {
        if (cur.length) lines.push(cur);
        cur = [];
      }
    }
    if (cur.length) lines.push(cur);

    let pageStart = true;
    const metrics = lines.map((line) => ({
      top: Math.min(...line.map((b) => b.y)),
      h: Math.max(...line.map((b) => b.h)),
      left: Math.min(...line.map((b) => b.x)),
      right: Math.max(...line.map((b) => b.x + b.w)),
      fs: Math.max(...line.map((b) => b.fontSize)),
    }));
    const pageRight = metrics.length ? Math.max(...metrics.map((m) => m.right)) : 0;
    const pageLeft = metrics.length ? Math.min(...metrics.map((m) => m.left)) : 0;
    for (const [li, line] of lines.entries()) {
      const cm = metrics[li];
      if (prevLine) {
        const sameSize = Math.abs(cm.fs - prevLine.fs) / Math.max(cm.fs, prevLine.fs) < 0.12;
        if (!sameSize) pendingPara = true;
        else if (prevLine.short) pendingPara = true;
        else if (prevLine.page === p) {
          const gap = cm.top - (prevLine.top + prevLine.h);
          if (gap > prevLine.h * 0.75 || gap < -prevLine.h * 2) pendingPara = true;
          else if (cm.left - prevLine.left > cm.h * 1.5) pendingPara = true; // indented first line
        }
      }
      const chars: LineChar[] = [];
      let lastEnd: number | null = null;
      for (const b of line) {
        if (lastEnd !== null) {
          const gap = b.x - lastEnd;
          const lastCh = chars[chars.length - 1]?.ch;
          if (gap > b.fontSize * 0.12 && lastCh !== " " && !/^\s/.test(b.str)) chars.push({ ch: " ", box: null, i: 0 });
        }
        for (let i = 0; i < b.str.length; i++) chars.push({ ch: b.str[i], box: b, i });
        lastEnd = b.x + b.w;
      }
      const text = chars.map((c) => c.ch).join("");
      // a line that stops well short of the text block's right edge ends a paragraph
      const short = pageRight - pageLeft > cm.fs * 20 && cm.right < pageRight - Math.max(cm.fs * 5, (pageRight - pageLeft) * 0.12);
      prevLine = { top: cm.top, h: cm.h, left: cm.left, fs: cm.fs, short, page: p };

      WORD.lastIndex = 0;
      let mm: RegExpExecArray | null;
      let first = true;
      while ((mm = WORD.exec(text))) {
        const s = mm.index, e = s + mm[0].length;
        const rects = charRects(chars, s, e, p);
        const t = mm[0];
        // join words hyphenated across a line break: "agree-" + "ment"
        const last = tokens[tokens.length - 1];
        if (first && last && !pendingPara && /\p{L}-$/u.test(last.text) && /^\p{Ll}/u.test(t)) {
          last.text = last.text.slice(0, -1) + t;
          last.rects.push(...rects);
          first = false;
          continue;
        }
        const space = first ? true : /\s/.test(text[s - 1] ?? " ");
        tokens.push({ text: t, space, para: first && pendingPara, pageStart: first && pageStart, rects, punct: PUNCT_ONLY.test(t) });
        if (first) {
          pendingPara = false;
          pageStart = false;
        }
        first = false;
      }
    }
    onProgress?.((p + 1) / doc.numPages);
  }
  return { tokens, sizes };
}

function charRects(chars: LineChar[], s: number, e: number, page: number): Rect[] {
  const map = new Map<TextBox, { a: number; z: number }>();
  for (let k = s; k < e; k++) {
    const c = chars[k];
    if (!c.box) continue;
    const r = map.get(c.box);
    if (r) {
      r.a = Math.min(r.a, c.i);
      r.z = Math.max(r.z, c.i + 1);
    } else map.set(c.box, { a: c.i, z: c.i + 1 });
  }
  const out: Rect[] = [];
  for (const [b, { a, z }] of map) {
    const n = Math.max(1, b.str.length);
    out.push({ page, x: b.x + (b.w * a) / n, y: b.y, w: (b.w * (z - a)) / n, h: b.h });
  }
  return out;
}

export function normalize(t: string, opts: CompareOptions) {
  let s = t.normalize("NFKC").replace(/[’‘`´]/g, "'").replace(/[“”„]/g, '"').replace(/[‐‑‒–—―]/g, "-");
  if (opts.ignoreCase) s = s.toLocaleLowerCase();
  return s;
}

export type OpType = "equal" | "insert" | "delete";
export interface Op {
  type: OpType;
  /** token indices in A (delete/equal) */
  a: [number, number];
  /** token indices in B (insert/equal) */
  b: [number, number];
}

export interface Change {
  id: number;
  type: "insert" | "delete" | "replace";
  a: [number, number];
  b: [number, number];
  aText: string;
  bText: string;
  /** page used for navigation in each document */
  aPage: number;
  bPage: number;
}

export interface CompareResult {
  ops: Op[];
  changes: Change[];
  stats: { insertedWords: number; deletedWords: number; changes: number; aWords: number; bWords: number; similarity: number };
}

/** Diff raw changes (from jsdiff, over filtered sequences) into ops over original token indices. */
export function buildOps(
  raw: { count?: number; added?: boolean; removed?: boolean }[],
  aMap: number[],
  bMap: number[],
  aLen: number,
  bLen: number,
): Op[] {
  const ops: Op[] = [];
  let ai = 0, bi = 0; // indices in filtered sequences
  let aOrig = 0, bOrig = 0; // next original index not yet emitted
  const push = (type: OpType, a: [number, number], b: [number, number]) => {
    const last = ops[ops.length - 1];
    if (last && last.type === type && last.a[1] === a[0] && last.b[1] === b[0]) {
      last.a[1] = a[1];
      last.b[1] = b[1];
    } else if (a[1] > a[0] || b[1] > b[0]) ops.push({ type, a, b });
  };
  for (const r of raw) {
    const n = r.count ?? 0;
    if (!n) continue;
    if (r.removed) {
      const s = aMap[ai], e = aMap[ai + n - 1] + 1;
      // tokens in A between aOrig and s were ignored (punctuation) – skip them silently
      push("delete", [s, e], [bOrig, bOrig]);
      aOrig = e;
      ai += n;
    } else if (r.added) {
      const s = bMap[bi], e = bMap[bi + n - 1] + 1;
      if (s > bOrig) push("equal", [aOrig, aOrig], [bOrig, s]);
      push("insert", [aOrig, aOrig], [s, e]);
      bOrig = e;
      bi += n;
    } else {
      const as = aMap[ai], ae = aMap[ai + n - 1] + 1;
      const bs = bMap[bi], be = bMap[bi + n - 1] + 1;
      push("equal", [aOrig, ae], [bOrig, be]);
      void as; void bs;
      aOrig = ae;
      bOrig = be;
      ai += n;
      bi += n;
    }
  }
  if (aOrig < aLen || bOrig < bLen) push("equal", [aOrig, aLen], [bOrig, bLen]);
  return ops;
}

/** Merge tiny equal runs sandwiched between edits so the redline reads naturally. */
export function cleanupOps(ops: Op[], A: Token[], B: Token[]): Op[] {
  const out: Op[] = [];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const prev = out[out.length - 1];
    const next = ops[i + 1];
    if (op.type === "equal" && prev && prev.type !== "equal" && next && next.type !== "equal") {
      const n = op.b[1] - op.b[0];
      const chars = B.slice(op.b[0], op.b[1]).reduce((s, t) => s + t.text.length, 0);
      if (n <= 1 && chars <= 4) {
        out.push({ type: "delete", a: [op.a[0], op.a[1]], b: [op.b[0], op.b[0]] });
        out.push({ type: "insert", a: [op.a[1], op.a[1]], b: [op.b[0], op.b[1]] });
        continue;
      }
    }
    out.push({ ...op, a: [...op.a] as [number, number], b: [...op.b] as [number, number] });
  }
  // Re-order each block of consecutive edits as: all deletes, then all inserts (merged)
  const merged: Op[] = [];
  let i = 0;
  while (i < out.length) {
    if (out[i].type === "equal") {
      merged.push(out[i++]);
      continue;
    }
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    let aAt = out[i].a[0], bAt = out[i].b[0];
    while (i < out.length && out[i].type !== "equal") {
      const o = out[i];
      if (o.type === "delete" && o.a[1] > o.a[0]) { a0 = Math.min(a0, o.a[0]); a1 = Math.max(a1, o.a[1]); }
      if (o.type === "insert" && o.b[1] > o.b[0]) { b0 = Math.min(b0, o.b[0]); b1 = Math.max(b1, o.b[1]); }
      aAt = o.a[1];
      bAt = o.b[1];
      i++;
    }
    if (a1 > a0) merged.push({ type: "delete", a: [a0, a1], b: [b0 === Infinity ? bAt : b0, b0 === Infinity ? bAt : b0] });
    if (b1 > b0) merged.push({ type: "insert", a: [a1 > a0 ? a1 : aAt, a1 > a0 ? a1 : aAt], b: [b0, b1] });
  }
  void A;
  return merged;
}

export function joinTokens(tokens: Token[]) {
  return tokens.map((t, i) => (i && t.space ? " " : "") + t.text).join("");
}

export function summarize(ops: Op[], A: Token[], B: Token[]): CompareResult {
  const changes: Change[] = [];
  let ins = 0, del = 0;
  let i = 0;
  const pageNear = (toks: Token[], idx: number) => {
    const t = toks[Math.min(idx, toks.length - 1)] ?? toks[toks.length - 1];
    return t?.rects[0]?.page ?? 0;
  };
  while (i < ops.length) {
    if (ops[i].type === "equal") {
      i++;
      continue;
    }
    let d: Op | null = null, n: Op | null = null;
    while (i < ops.length && ops[i].type !== "equal") {
      if (ops[i].type === "delete") d = ops[i];
      else n = ops[i];
      i++;
    }
    const a: [number, number] = d ? d.a : [n!.a[0], n!.a[0]];
    const b: [number, number] = n ? n.b : [d!.b[0], d!.b[0]];
    const aToks = A.slice(a[0], a[1]), bToks = B.slice(b[0], b[1]);
    if (!aToks.length && !bToks.length) continue;
    del += aToks.filter((t) => !t.punct).length;
    ins += bToks.filter((t) => !t.punct).length;
    changes.push({
      id: changes.length,
      type: aToks.length && bToks.length ? "replace" : aToks.length ? "delete" : "insert",
      a,
      b,
      aText: joinTokens(aToks),
      bText: joinTokens(bToks),
      aPage: pageNear(A, a[0]),
      bPage: pageNear(B, b[0]),
    });
  }
  const aWords = A.filter((t) => !t.punct).length;
  const bWords = B.filter((t) => !t.punct).length;
  const similarity = aWords + bWords ? 1 - (ins + del) / (aWords + bWords) : 1;
  return { ops, changes, stats: { insertedWords: ins, deletedWords: del, changes: changes.length, aWords, bWords, similarity: Math.max(0, similarity) } };
}
