import { useEffect, useMemo, useRef, useState } from "react";
import { FileChip, FileDrop, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { loadPdfFile, type LoadedPdf } from "../lib/usePdf";
import { download, stripExt } from "../lib/util";
import { buildOps, cleanupOps, DEFAULT_OPTIONS, normalize, summarize, tokenize, type CompareOptions, type CompareResult, type Token } from "./redline/engine";
import { buildRedlineReport, buildSideBySide, type Mark } from "./redline/export";
import { CompareView } from "./redline/CompareView";

export interface Comparison {
  A: Token[];
  B: Token[];
  sizesA: { w: number; h: number }[];
  sizesB: { w: number; h: number }[];
  result: CompareResult;
  marksA: (Mark & { change: number })[];
  marksB: (Mark & { change: number })[];
}

function runDiff(a: string[], b: string[]): Promise<{ count: number; added?: boolean; removed?: boolean }[]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./redline/diff.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e) => {
      w.terminate();
      e.data.ok ? resolve(e.data.changes) : reject(new Error(e.data.error));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "Comparison worker failed"));
    };
    w.postMessage({ a, b });
  });
}

export default function Redline() {
  const [a, setA] = useState<LoadedPdf | null>(null);
  const [b, setB] = useState<LoadedPdf | null>(null);
  const [opts, setOpts] = useState<CompareOptions>(DEFAULT_OPTIONS);
  const [cmp, setCmp] = useState<Comparison | null>(null);
  const { status, run, busy, setStatus } = useStatus();
  const [paper, setPaper] = useState<"a4" | "letter">(() => (/^en-(US|CA)|^es-MX/.test(navigator.language) ? "letter" : "a4"));
  const docs = useRef<LoadedPdf[]>([]);

  useEffect(() => () => docs.current.forEach((d) => d.doc.loadingTask.destroy()), []);

  const pick = (which: "a" | "b") => async (files: File[]) => {
    try {
      const p = await loadPdfFile(files[0]);
      docs.current.push(p);
      (which === "a" ? setA : setB)(p);
      setCmp(null);
    } catch (e: any) {
      setStatus({ kind: "error", msg: e.message });
    }
  };

  const compare = () =>
    run("Reading documents…", async () => {
      const ta = await tokenize(a!.doc, opts, (p) => setStatus({ kind: "busy", msg: `Reading original… ${Math.round(p * 100)}%` }));
      const tb = await tokenize(b!.doc, opts, (p) => setStatus({ kind: "busy", msg: `Reading revised… ${Math.round(p * 100)}%` }));
      setStatus({ kind: "busy", msg: "Comparing…" });
      const keepA: number[] = [], keepB: number[] = [];
      ta.tokens.forEach((t, i) => (!opts.ignorePunctuation || !t.punct) && keepA.push(i));
      tb.tokens.forEach((t, i) => (!opts.ignorePunctuation || !t.punct) && keepB.push(i));
      const raw = await runDiff(
        keepA.map((i) => normalize(ta.tokens[i].text, opts)),
        keepB.map((i) => normalize(tb.tokens[i].text, opts)),
      );
      const ops = cleanupOps(buildOps(raw, keepA, keepB, ta.tokens.length, tb.tokens.length), ta.tokens, tb.tokens);
      const result = summarize(ops, ta.tokens, tb.tokens);
      const marksA: Comparison["marksA"] = [];
      const marksB: Comparison["marksB"] = [];
      for (const c of result.changes) {
        for (let i = c.a[0]; i < c.a[1]; i++) for (const r of ta.tokens[i].rects) marksA.push({ ...r, kind: "delete", change: c.id });
        for (let i = c.b[0]; i < c.b[1]; i++) for (const r of tb.tokens[i].rects) marksB.push({ ...r, kind: "insert", change: c.id });
      }
      setCmp({ A: ta.tokens, B: tb.tokens, sizesA: ta.sizes, sizesB: tb.sizes, result, marksA: mergeMarks(marksA), marksB: mergeMarks(marksB) });
      if (!ta.tokens.length && !tb.tokens.length) return "Neither document has extractable text. Run OCR first, or use the Visual comparison.";
      return result.changes.length ? `Found ${result.changes.length} change${result.changes.length > 1 ? "s" : ""}.` : "No textual differences found.";
    });

  const exportReport = () =>
    run("Generating redline PDF…", async () => {
      const bytes = await buildRedlineReport({ A: cmp!.A, B: cmp!.B, result: cmp!.result, nameA: a!.name, nameB: b!.name, paper, includeChangeTable: true });
      download(bytes, `redline-${stripExt(a!.name)}-vs-${stripExt(b!.name)}.pdf`);
      return "Redline report downloaded.";
    });
  const exportSide = () =>
    run("Generating side-by-side PDF…", async () => {
      const bytes = await buildSideBySide({ bytesA: a!.bytes, bytesB: b!.bytes, marksA: cmp!.marksA, marksB: cmp!.marksB, nameA: a!.name, nameB: b!.name });
      download(bytes, `compare-${stripExt(a!.name)}-vs-${stripExt(b!.name)}.pdf`);
      return "Side-by-side comparison downloaded.";
    });
  const exportCsv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = [["#", "Type", "Original page", "Revised page", "Original text", "Revised text"].join(",")];
    for (const c of cmp!.result.changes) rows.push([c.id + 1, c.type, c.aPage + 1, c.bPage + 1, esc(c.aText), esc(c.bText)].join(","));
    download(new Blob(["﻿" + rows.join("\r\n")], { type: "text/csv" }), `changes-${stripExt(a!.name)}-vs-${stripExt(b!.name)}.csv`);
  };

  const ready = a && b;

  if (cmp && a && b) {
    return (
      <CompareView
        a={a}
        b={b}
        cmp={cmp}
        status={status}
        busy={busy}
        paper={paper}
        setPaper={setPaper}
        onBack={() => setCmp(null)}
        onExportReport={exportReport}
        onExportSide={exportSide}
        onExportCsv={exportCsv}
      />
    );
  }

  return (
    <div className="tool">
      <ToolHeader
        title="Redline / Compare"
        desc="Compare an original and a revised PDF word-by-word. Review insertions and deletions side by side or as a classic redline, then export a redline PDF."
      />
      <div className="compare-pick">
        <div>
          <h3 className="pick-title"><span className="tag tag-del">A</span> Original</h3>
          {a ? <FileChip name={a.name} pages={a.pageCount} size={a.size} onClear={() => { setA(null); setCmp(null); }} /> : <FileDrop onFiles={pick("a")} label="Drop the original PDF" />}
        </div>
        <button
          className="icon-btn swap"
          title="Swap documents"
          disabled={!a && !b}
          onClick={() => {
            setA(b);
            setB(a);
            setCmp(null);
          }}
        >
          ⇄
        </button>
        <div>
          <h3 className="pick-title"><span className="tag tag-ins">B</span> Revised</h3>
          {b ? <FileChip name={b.name} pages={b.pageCount} size={b.size} onClear={() => { setB(null); setCmp(null); }} /> : <FileDrop onFiles={pick("b")} label="Drop the revised PDF" />}
        </div>
      </div>

      <div className="options">
        <label className="check"><input type="checkbox" checked={opts.ignoreCase} onChange={(e) => setOpts({ ...opts, ignoreCase: e.target.checked })} /> Ignore case</label>
        <label className="check"><input type="checkbox" checked={opts.ignorePunctuation} onChange={(e) => setOpts({ ...opts, ignorePunctuation: e.target.checked })} /> Ignore punctuation</label>
        <label className="check">
          Ignore headers &amp; footers
          <select value={opts.marginPct} onChange={(e) => setOpts({ ...opts, marginPct: +e.target.value })}>
            <option value={0}>Off</option>
            <option value={5}>Top/bottom 5%</option>
            <option value={8}>Top/bottom 8%</option>
            <option value={12}>Top/bottom 12%</option>
          </select>
        </label>
      </div>
      <div className="row">
        <button className="btn primary big" disabled={!ready || busy} onClick={compare}>
          Compare documents
        </button>
      </div>
      <StatusBar status={status} />
      <p className="muted small">
        Text is extracted and compared locally in your browser. Whitespace, line breaks, re-flowed paragraphs, curly vs straight quotes and hyphenation at line ends are ignored.
        Scanned documents need OCR first — or use the Visual tab after comparing to diff pages pixel by pixel.
      </p>
    </div>
  );
}

/** Merge per-token rectangles on the same line into longer bars. */
function mergeMarks<T extends Mark & { change: number }>(marks: T[]): T[] {
  const out: T[] = [];
  for (const m of marks) {
    const last = out[out.length - 1];
    if (last && last.change === m.change && last.page === m.page && Math.abs(last.y - m.y) < m.h * 0.5 && m.x >= last.x - 1 && m.x - (last.x + last.w) < m.h * 0.8) {
      const x1 = Math.max(last.x + last.w, m.x + m.w);
      last.y = Math.min(last.y, m.y);
      last.h = Math.max(last.h, m.h);
      last.w = x1 - last.x;
    } else out.push({ ...m });
  }
  return out;
}
