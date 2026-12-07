import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { StatusBar, type Status } from "../../components/ui";
import { renderPage, type PDFDocumentProxy } from "../../lib/pdfjs";
import type { LoadedPdf } from "../../lib/usePdf";
import type { Comparison } from "../Redline";
import type { Mark } from "./export";

type MarkC = Mark & { change: number };

export function CompareView(props: {
  a: LoadedPdf;
  b: LoadedPdf;
  cmp: Comparison;
  status: Status;
  busy: boolean;
  paper: "a4" | "letter";
  setPaper: (p: "a4" | "letter") => void;
  onBack: () => void;
  onExportReport: () => void;
  onExportSide: () => void;
  onExportCsv: () => void;
}) {
  const { cmp } = props;
  const [tab, setTab] = useState<"side" | "inline" | "visual">("side");
  const [active, setActive] = useState<number | null>(cmp.result.changes.length ? 0 : null);
  const [filter, setFilter] = useState<"all" | "insert" | "delete" | "replace">("all");
  const [jumpTick, setJumpTick] = useState(0);
  const changes = cmp.result.changes;
  const s = cmp.result.stats;

  const go = useCallback((id: number | null) => {
    setActive(id);
    setJumpTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) return;
      if (e.key === "n" || e.key === "j") go(active === null ? 0 : Math.min(changes.length - 1, active + 1));
      if (e.key === "p" || e.key === "k") go(active === null ? 0 : Math.max(0, active - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, changes.length, go]);

  const visibleChanges = changes.filter((c) => filter === "all" || c.type === filter);

  return (
    <div className="cmp">
      <div className="cmp-top">
        <button className="btn" onClick={props.onBack}>← New comparison</button>
        <div className="seg">
          <button className={tab === "side" ? "active" : ""} onClick={() => setTab("side")}>Side by side</button>
          <button className={tab === "inline" ? "active" : ""} onClick={() => setTab("inline")}>Redline</button>
          <button className={tab === "visual" ? "active" : ""} onClick={() => setTab("visual")}>Visual</button>
        </div>
        {tab !== "visual" && (
          <div className="cmp-nav">
            <button className="tb" disabled={!changes.length} onClick={() => go(active === null ? 0 : Math.max(0, active - 1))} title="Previous change (P)">‹</button>
            <span>{changes.length ? `${(active ?? 0) + 1} / ${changes.length}` : "No changes"}</span>
            <button className="tb" disabled={!changes.length} onClick={() => go(active === null ? 0 : Math.min(changes.length - 1, active + 1))} title="Next change (N)">›</button>
          </div>
        )}
        <span className="grow" />
        <div className="cmp-stats">
          <span className="stat ins">+{s.insertedWords}</span>
          <span className="stat del">−{s.deletedWords}</span>
          <span className="stat">{Math.round(s.similarity * 100)}% similar</span>
        </div>
        <details className="menu">
          <summary className="btn primary">Export ▾</summary>
          <div className="menu-pop">
            <button onClick={props.onExportReport} disabled={props.busy}>
              <strong>Redline report (PDF)</strong>
              <span>Inline insertions/deletions + summary table</span>
            </button>
            <button onClick={props.onExportSide} disabled={props.busy}>
              <strong>Side-by-side (PDF)</strong>
              <span>Both documents with changes highlighted</span>
            </button>
            <button onClick={props.onExportCsv}>
              <strong>Change list (CSV)</strong>
              <span>For spreadsheets and review trackers</span>
            </button>
            <label className="menu-opt">
              Paper
              <select value={props.paper} onChange={(e) => props.setPaper(e.target.value as "a4" | "letter")}>
                <option value="a4">A4</option>
                <option value="letter">US Letter</option>
              </select>
            </label>
          </div>
        </details>
      </div>
      <StatusBar status={props.status} />

      {tab === "visual" ? (
        <VisualDiff a={props.a} b={props.b} />
      ) : (
        <div className="cmp-body">
          {tab === "side" ? (
            <div className="cmp-panes">
              <Pane title="Original" tag="A" cls="del" pdf={props.a} sizes={cmp.sizesA} marks={cmp.marksA} active={active} jumpTick={jumpTick} onPick={go} anchor={active !== null ? anchorFor(cmp, active, "a") : null} />
              <Pane title="Revised" tag="B" cls="ins" pdf={props.b} sizes={cmp.sizesB} marks={cmp.marksB} active={active} jumpTick={jumpTick} onPick={go} anchor={active !== null ? anchorFor(cmp, active, "b") : null} />
            </div>
          ) : (
            <InlineView cmp={cmp} active={active} jumpTick={jumpTick} onPick={go} />
          )}
          <aside className="cmp-list">
            <div className="cmp-filter">
              {(["all", "replace", "insert", "delete"] as const).map((f) => (
                <button key={f} className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>
                  {f === "all" ? `All ${changes.length}` : f === "replace" ? "Replaced" : f === "insert" ? "Inserted" : "Deleted"}
                </button>
              ))}
            </div>
            <ChangeList changes={visibleChanges} active={active} onPick={go} />
          </aside>
        </div>
      )}
    </div>
  );
}

function anchorFor(cmp: Comparison, id: number, side: "a" | "b") {
  const c = cmp.result.changes[id];
  const toks = side === "a" ? cmp.A : cmp.B;
  const range = side === "a" ? c.a : c.b;
  const idx = range[1] > range[0] ? range[0] : Math.max(0, range[0] - 1);
  const t = toks[idx];
  const r = t?.rects[0];
  return r ? { page: r.page, y: r.y } : { page: side === "a" ? c.aPage : c.bPage, y: 0 };
}

const ChangeList = memo(function ChangeList(props: { changes: Comparison["result"]["changes"]; active: number | null; onPick: (id: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [props.active]);
  if (!props.changes.length) return <p className="muted small" style={{ padding: 12 }}>No changes in this category.</p>;
  return (
    <div ref={ref} className="cmp-items">
      {props.changes.slice(0, 3000).map((c) => (
        <button key={c.id} className={`cmp-item ${props.active === c.id ? "active" : ""}`} onClick={() => props.onPick(c.id)}>
          <div className="cmp-item-head">
            <span className={`tag tag-${c.type === "insert" ? "ins" : c.type === "delete" ? "del" : "rep"}`}>
              {c.type === "insert" ? "Inserted" : c.type === "delete" ? "Deleted" : "Replaced"}
            </span>
            <span className="muted small">#{c.id + 1} · p.{c.aPage + 1}→{c.bPage + 1}</span>
          </div>
          {c.aText && <div className="cmp-del">{clip(c.aText)}</div>}
          {c.bText && <div className="cmp-ins">{clip(c.bText)}</div>}
        </button>
      ))}
    </div>
  );
});

const clip = (s: string) => (s.length > 220 ? s.slice(0, 220) + "…" : s);

function Pane(props: {
  title: string;
  tag: string;
  cls: string;
  pdf: LoadedPdf;
  sizes: { w: number; h: number }[];
  marks: MarkC[];
  active: number | null;
  jumpTick: number;
  onPick: (id: number) => void;
  anchor: { page: number; y: number } | null;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const fit = () => setZoom(Math.max(0.3, Math.min(2, (el.clientWidth - 28) / Math.max(...props.sizes.map((s) => s.w), 1))));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.sizes]);
  const byPage = useMemo(() => {
    const m = new Map<number, MarkC[]>();
    for (const k of props.marks) {
      if (!m.has(k.page)) m.set(k.page, []);
      m.get(k.page)!.push(k);
    }
    return m;
  }, [props.marks]);

  useEffect(() => {
    if (!props.anchor || !scroller.current) return;
    const pageEl = scroller.current.querySelector<HTMLElement>(`[data-page="${props.anchor.page}"]`);
    if (!pageEl) return;
    const target = pageEl.offsetTop + props.anchor.y * zoom - scroller.current.clientHeight / 3;
    scroller.current.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.jumpTick]);

  return (
    <div className="pane">
      <div className="pane-head">
        <span className={`tag tag-${props.cls}`}>{props.tag}</span> {props.title}: <span className="muted ellipsis">{props.pdf.name}</span>
      </div>
      <div className="pane-scroll" ref={scroller}>
        {props.sizes.map((s, i) => (
          <MarkedPage key={i} doc={props.pdf.doc} index={i} w={s.w} h={s.h} zoom={zoom} marks={byPage.get(i)} active={props.active} onPick={props.onPick} />
        ))}
      </div>
    </div>
  );
}

const MarkedPage = memo(function MarkedPage(props: { doc: PDFDocumentProxy; index: number; w: number; h: number; zoom: number; marks?: MarkC[]; active: number | null; onPick: (id: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)), { rootMargin: "800px 0px" });
    io.observe(wrap.current!);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      const page = await props.doc.getPage(props.index + 1);
      const c = await renderPage(page, props.zoom * Math.min(2, window.devicePixelRatio || 1));
      if (cancelled || !ref.current) return;
      ref.current.width = c.width;
      ref.current.height = c.height;
      ref.current.getContext("2d")!.drawImage(c, 0, 0);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, props.zoom, props.doc, props.index]);
  const z = props.zoom;
  return (
    <div ref={wrap} className="mk-page" style={{ width: props.w * z, height: props.h * z }} data-page={props.index}>
      <canvas ref={ref} style={{ width: props.w * z, height: props.h * z }} />
      {props.marks?.map((m, i) => (
        <div
          key={i}
          className={`mk mk-${m.kind} ${props.active === m.change ? "active" : ""}`}
          style={{ left: m.x * z - 1, top: m.y * z - 1, width: m.w * z + 2, height: m.h * z + 2 }}
          onClick={() => props.onPick(m.change)}
          title={`Change #${m.change + 1}`}
        />
      ))}
      <div className="ed-page-num">{props.index + 1}</div>
    </div>
  );
});

function InlineView(props: { cmp: Comparison; active: number | null; jumpTick: number; onPick: (id: number) => void }) {
  const { cmp } = props;
  const ref = useRef<HTMLDivElement>(null);
  const paras = useMemo(() => {
    const out: ReactNode[][] = [[]];
    let changeId = -1;
    let inBlock = false;
    let key = 0;
    let lastPage = -1;
    const emit = (t: (typeof cmp.A)[number], style: "eq" | "ins" | "del", cid: number | null, first: boolean) => {
      if (t.para && !first) out.push([]);
      const page = t.rects[0]?.page ?? lastPage;
      const cur = out[out.length - 1];
      if (style !== "del" && t.pageStart && page !== lastPage) {
        cur.push(<span key={key++} className="rl-page" data-pg={page + 1} />);
        lastPage = page;
      }
      const text = (cur.length && t.space ? " " : "") + t.text;
      if (style === "eq") cur.push(text);
      else cur.push(<span key={key++} className={`rl-${style}`} data-change={cid ?? undefined} onClick={() => cid !== null && props.onPick(cid)}>{text}</span>);
    };
    let first = true;
    for (const op of cmp.result.ops) {
      if (op.type === "equal") {
        inBlock = false;
        for (let i = op.b[0]; i < op.b[1]; i++) { emit(cmp.B[i], "eq", null, first); first = false; }
        continue;
      }
      if (!inBlock) {
        changeId++;
        inBlock = true;
      }
      if (op.type === "delete") for (let i = op.a[0]; i < op.a[1]; i++) { emit(cmp.A[i], "del", changeId, first); first = false; }
      else for (let i = op.b[0]; i < op.b[1]; i++) { emit(cmp.B[i], "ins", changeId, first); first = false; }
    }
    return out;
  }, [cmp, props.onPick]);

  useEffect(() => {
    ref.current?.querySelectorAll(".rl-ins.active, .rl-del.active").forEach((el) => el.classList.remove("active"));
    if (props.active === null) return;
    ref.current?.querySelectorAll(`[data-change="${props.active}"]`).forEach((el) => el.classList.add("active"));
  }, [props.active, paras]);

  useEffect(() => {
    if (props.active === null) return;
    ref.current?.querySelector(`[data-change="${props.active}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.jumpTick]);

  return (
    <div className="rl-scroll" ref={ref}>
      <article className="rl-doc">
        {paras.map((p, i) => (p.length ? <p key={i}>{p}</p> : null))}
        {!cmp.A.length && !cmp.B.length && <p className="muted">No extractable text in either document.</p>}
      </article>
    </div>
  );
}

function VisualDiff(props: { a: LoadedPdf; b: LoadedPdf }) {
  const [pa, setPa] = useState(0);
  const [pb, setPb] = useState(0);
  const [mode, setMode] = useState<"diff" | "a" | "b">("diff");
  const [pct, setPct] = useState<number | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    (async () => {
      const scale = 1.6;
      const [ca, cb] = await Promise.all([
        props.a.doc.getPage(pa + 1).then((p) => renderPage(p, scale)),
        props.b.doc.getPage(pb + 1).then((p) => renderPage(p, scale)),
      ]);
      if (cancelled || !canvas.current) return;
      const W = Math.max(ca.width, cb.width), H = Math.max(ca.height, cb.height);
      const out = canvas.current;
      out.width = W;
      out.height = H;
      const ctx = out.getContext("2d")!;
      const get = (c: HTMLCanvasElement) => {
        const t = document.createElement("canvas");
        t.width = W;
        t.height = H;
        const x = t.getContext("2d")!;
        x.fillStyle = "#fff";
        x.fillRect(0, 0, W, H);
        x.drawImage(c, 0, 0);
        return x.getImageData(0, 0, W, H);
      };
      const A = get(ca), B = get(cb);
      if (mode !== "diff") {
        ctx.putImageData(mode === "a" ? A : B, 0, 0);
      } else {
        const o = ctx.createImageData(W, H);
        let diff = 0;
        for (let i = 0; i < A.data.length; i += 4) {
          const la = (A.data[i] * 0.3 + A.data[i + 1] * 0.59 + A.data[i + 2] * 0.11) / 255;
          const lb = (B.data[i] * 0.3 + B.data[i + 1] * 0.59 + B.data[i + 2] * 0.11) / 255;
          const d = lb - la;
          if (Math.abs(d) < 0.12) {
            const v = 255 - (1 - Math.min(la, lb)) * 110; // unchanged content: faint grey
            o.data[i] = o.data[i + 1] = o.data[i + 2] = v;
          } else if (d > 0) {
            // darker in A -> removed
            o.data[i] = 220; o.data[i + 1] = 40; o.data[i + 2] = 50;
            diff++;
          } else {
            o.data[i] = 30; o.data[i + 1] = 90; o.data[i + 2] = 230;
            diff++;
          }
          o.data[i + 3] = 255;
        }
        ctx.putImageData(o, 0, 0);
        setPct((diff / (W * H)) * 100);
      }
      setBusy(false);
    })().catch(() => setBusy(false));
    return () => {
      cancelled = true;
    };
  }, [pa, pb, mode, props.a, props.b]);

  return (
    <div className="visual">
      <div className="row wrap">
        <label>Original page <select value={pa} onChange={(e) => { setPa(+e.target.value); if (pb === pa) setPb(Math.min(+e.target.value, props.b.pageCount - 1)); }}>{Array.from({ length: props.a.pageCount }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select></label>
        <label>Revised page <select value={pb} onChange={(e) => setPb(+e.target.value)}>{Array.from({ length: props.b.pageCount }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}</select></label>
        <div className="seg">
          <button className={mode === "diff" ? "active" : ""} onClick={() => setMode("diff")}>Difference</button>
          <button className={mode === "a" ? "active" : ""} onClick={() => setMode("a")}>Original</button>
          <button className={mode === "b" ? "active" : ""} onClick={() => setMode("b")}>Revised</button>
        </div>
        {mode === "diff" && (
          <span className="small">
            <span className="legend-swatch" style={{ background: "#dc2832" }} /> only in original <span className="legend-swatch" style={{ background: "#1e5ae6" }} /> only in revised
            {pct !== null && <> · {pct < 0.01 ? "identical" : `${pct.toFixed(2)}% of pixels differ`}</>}
          </span>
        )}
        {busy && <span className="spinner" />}
      </div>
      <div className="visual-canvas">
        <canvas ref={canvas} />
      </div>
    </div>
  );
}
