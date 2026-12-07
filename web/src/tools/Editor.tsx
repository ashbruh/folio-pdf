import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileChip, FileDrop, Modal, StatusBar, Thumb, ToolHeader, useStatus } from "../components/ui";
import { usePdf } from "../lib/usePdf";
import { getTextBoxes, type TextBox } from "../lib/pdfjs";
import { download, outName, uid } from "../lib/util";
import { baselineFor, measureText } from "../lib/fonts";
import { styleAt } from "../lib/contentText";
import { loadPdfLib } from "../lib/util";
import type { PDFDocument } from "pdf-lib";
import { PageView } from "./editor/PageView";
import { SignatureModal } from "./editor/SignatureModal";
import { exportEdited } from "./editor/save";
import { DEFAULT_STYLE, isRectLike, type Annot, type ReflowItem, type Style, type TextAnnot, type ToolKind } from "./editor/types";

/**
 * When replaced text becomes wider or narrower, shift the rest of the original line with it:
 * the following words are deleted from the file too and redrawn at their new position.
 */
function reflowAll(list: Annot[]): Annot[] {
  const leaders = list.filter((a): a is TextAnnot => a.kind === "text" && !!a.reflow);
  if (!leaders.length) return list;
  let out = list.filter((a) => !("group" in a && a.group));
  for (const l of leaders) {
    if (!out.some((a) => a.id === l.id) || !l.reflow!.items.length) continue;
    const delta = measureText(l.text, l.font, l.bold, !!l.italic, l.size) - l.reflow!.origW;
    if (Math.abs(delta) < 0.5) continue;
    const gen: Annot[] = [];
    l.reflow!.items.forEach((it, k) => {
      gen.push({ id: `${l.id}-e${k}`, page: l.page, kind: "erase", ...it.region, group: l.id });
      gen.push({ id: `${l.id}-t${k}`, page: l.page, kind: "text", x: it.x + delta, y: it.baseline - it.size * baselineFor(it.font), text: it.str, size: it.size, color: it.color, bold: it.bold, italic: it.italic, font: it.font, group: l.id });
    });
    const idx = out.findIndex((a) => a.id === l.id);
    out = [...out.slice(0, idx + 1), ...gen, ...out.slice(idx + 1)];
  }
  return out;
}

const TOOLBAR: { id: ToolKind; label: string; key?: string; icon: string }[] = [
  { id: "select", label: "Select / move (V)", key: "v", icon: "M5 3l14 8-6 2-2 6z" },
  { id: "text", label: "Add text (T)", key: "t", icon: "M5 5h14M12 5v14" },
  { id: "edittext", label: "Edit existing text (E)", key: "e", icon: "M4 20h4L19 9l-4-4L4 16z" },
  { id: "highlight", label: "Highlight (H)", key: "h", icon: "M4 15h16v4H4zM8 15l2-10h4l2 10" },
  { id: "underline", label: "Underline", icon: "M7 4v6a5 5 0 0 0 10 0V4M5 20h14" },
  { id: "strike", label: "Strikethrough", icon: "M4 12h16M7 6a5 3 0 0 1 10 0M7 18a5 3 0 0 0 10 0" },
  { id: "rect", label: "Rectangle (R)", key: "r", icon: "M4 6h16v12H4z" },
  { id: "ellipse", label: "Ellipse (O)", key: "o", icon: "M12 5a8 7 0 1 0 0 14a8 7 0 1 0 0-14" },
  { id: "line", label: "Line (L)", key: "l", icon: "M5 19L19 5" },
  { id: "arrow", label: "Arrow (A)", key: "a", icon: "M5 19L19 5M10 5h9v9" },
  { id: "ink", label: "Freehand (P)", key: "p", icon: "M3 17c3-6 5-8 7-6s-1 6 2 6 4-8 9-9" },
  { id: "check", label: "Check mark", icon: "M5 12l4 4 10-10" },
  { id: "cross", label: "Cross mark", icon: "M6 6l12 12M18 6L6 18" },
  { id: "date", label: "Date stamp", icon: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" },
  { id: "whiteout", label: "White-out (cover & delete text)", icon: "M4 6h16v12H4z" },
  { id: "redact", label: "Redact (permanently remove)", key: "x", icon: "M4 6h16v12H4zM4 6l16 12M20 6L4 18" },
];

type Drag =
  | { mode: "draw"; id: string; sx: number; sy: number }
  | { mode: "move"; id: string; sx: number; sy: number; orig: Annot }
  | { mode: "resize"; id: string; sx: number; sy: number; orig: Annot; handle: string };

const PRESETS: Record<string, { label: string; re: RegExp }> = {
  email: { label: "Email addresses", re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
  phone: { label: "Phone numbers", re: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}/g },
  ssn: { label: "US SSNs", re: /\b\d{3}-\d{2}-\d{4}\b/g },
  card: { label: "Card numbers", re: /\b(?:\d[ -]?){13,19}\b/g },
  iban: { label: "IBANs", re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g },
};

export default function Editor() {
  const { pdf, load, clear, error, loading } = usePdf();
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [annots, setAnnots] = useState<Annot[]>([]);
  const past = useRef<Annot[][]>([]);
  const future = useRef<Annot[][]>([]);
  const [, force] = useState(0);
  const [tool, setTool] = useState<ToolKind>("select");
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [style, setStyle] = useState<Style>(DEFAULT_STYLE);
  const [zoom, setZoom] = useState(1.25);
  const [sigOpen, setSigOpen] = useState(false);
  const [pending, setPending] = useState<{ src: string; format: "png" | "jpg"; w: number; h: number } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [redactDpi, setRedactDpi] = useState(150);
  const drag = useRef<Drag | null>(null);
  const annotsRef = useRef(annots);
  annotsRef.current = annots;
  const scroller = useRef<HTMLDivElement>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const { status, run, busy } = useStatus();
  const libDoc = useRef<Promise<PDFDocument> | null>(null);
  useEffect(() => {
    libDoc.current = null;
  }, [pdf]);
  const getLib = () => (libDoc.current ??= loadPdfLib(pdf!.bytes));

  useEffect(() => {
    if (!pdf) return;
    let alive = true;
    (async () => {
      const out: { w: number; h: number }[] = [];
      for (let i = 1; i <= pdf.pageCount; i++) {
        const vp = (await pdf.doc.getPage(i)).getViewport({ scale: 1 });
        out.push({ w: vp.width, h: vp.height });
      }
      if (!alive) return;
      setSizes(out);
      const avail = (scroller.current?.clientWidth ?? 900) - 48;
      setZoom(Math.max(0.5, Math.min(1.6, avail / Math.max(...out.map((s) => s.w)))));
    })();
    setAnnots([]);
    past.current = [];
    future.current = [];
    setSelected(null);
    setEditing(null);
    return () => {
      alive = false;
    };
  }, [pdf]);

  // ---------- history ----------
  const snapshot = useCallback(() => {
    past.current.push(annotsRef.current);
    if (past.current.length > 200) past.current.shift();
    future.current = [];
    force((n) => n + 1);
  }, []);
  const commit = useCallback(
    (next: Annot[]) => {
      snapshot();
      setAnnots(reflowAll(next));
    },
    [snapshot],
  );
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(annotsRef.current);
    setAnnots(prev);
    setEditing(null);
    force((n) => n + 1);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(annotsRef.current);
    setAnnots(next);
    force((n) => n + 1);
  }, []);
  const update = useCallback((id: string, patch: Partial<Annot>) => {
    setAnnots((list) => list.map((a) => (a.id === id ? ({ ...a, ...patch } as Annot) : a)));
  }, []);
  const remove = useCallback(
    (id: string) => {
      commit(annotsRef.current.filter((a) => a.id !== id && !("group" in a && a.group === id)));
      setSelected(null);
      setEditing(null);
    },
    [commit],
  );

  const selectedAnnot = annots.find((a) => a.id === selected) ?? null;

  /** Leave text-edit mode, dropping the box if it ended up empty. */
  const finishEditing = useCallback(() => {
    setEditing((cur) => {
      if (cur) {
        const a = annotsRef.current.find((v) => v.id === cur);
        if (a?.kind === "text" && !a.text.trim()) setAnnots((l) => l.filter((v) => v.id !== cur));
      }
      return null;
    });
  }, []);

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        e.preventDefault();
        remove(selected);
      } else if (e.key === "Escape") {
        setSelected(null);
        setTool("select");
        setPending(null);
      } else if (selected && e.key.startsWith("Arrow")) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0;
        const dy = e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0;
        const a = annotsRef.current.find((x) => x.id === selected);
        if (a) commit(annotsRef.current.map((x) => (x.id === selected ? moveAnnot(a, dx, dy) : x)));
      } else if (!mod && !e.altKey) {
        const hit = TOOLBAR.find((b) => b.key === e.key.toLowerCase());
        if (hit) setTool(hit.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, undo, redo, remove, commit]);

  // ---------- pointer handling ----------
  const onPointerDownEmpty = useCallback(
    (page: number, x: number, y: number) => {
      const s = style;
      const id = uid();
      finishEditing();
      switch (tool) {
        case "select":
        case "edittext":
          setSelected(null);
          return;
        case "text": {
          const a: Annot = { id, page, kind: "text", x, y: y - s.textSize * 0.6, text: "", size: s.textSize, color: s.textColor, bold: s.bold };
          commit([...annotsRef.current, a]);
          setSelected(id);
          setEditing(id);
          setTool("select");
          return;
        }
        case "check":
        case "cross":
        case "date": {
          const text = tool === "check" ? "✓" : tool === "cross" ? "✗" : new Date().toLocaleDateString();
          const size = tool === "date" ? s.textSize : Math.max(s.textSize, 16);
          const color = tool === "date" ? s.textColor : tool === "check" ? "#1a7f37" : "#d1242f";
          commit([...annotsRef.current, { id, page, kind: "text", x: x - size * 0.3, y: y - size * 0.6, text, size, color, bold: tool !== "date" }]);
          setSelected(id);
          return;
        }
        case "place": {
          if (!pending) return;
          const a: Annot = { id, page, kind: "image", x: x - pending.w / 2, y: y - pending.h / 2, w: pending.w, h: pending.h, src: pending.src, format: pending.format };
          commit([...annotsRef.current, a]);
          setSelected(id);
          setPending(null);
          setTool("select");
          return;
        }
        case "rect":
        case "ellipse":
          commit([...annotsRef.current, { id, page, kind: tool, x, y, w: 0, h: 0, stroke: s.stroke, fill: s.fill, strokeWidth: s.strokeWidth, opacity: s.opacity }]);
          break;
        case "highlight":
          commit([...annotsRef.current, { id, page, kind: "highlight", x, y, w: 0, h: 0, color: s.highlight, opacity: 0.4 }]);
          break;
        case "whiteout":
        case "redact":
          commit([...annotsRef.current, { id, page, kind: tool, x, y, w: 0, h: 0 }]);
          break;
        case "line":
        case "arrow":
        case "underline":
        case "strike":
          commit([
            ...annotsRef.current,
            { id, page, kind: tool === "arrow" ? "arrow" : "line", x1: x, y1: y, x2: x, y2: y, stroke: s.stroke, strokeWidth: tool === "underline" || tool === "strike" ? Math.max(1, s.strokeWidth * 0.75) : s.strokeWidth, opacity: s.opacity },
          ]);
          break;
        case "ink":
          commit([...annotsRef.current, { id, page, kind: "ink", points: [[x, y]], stroke: s.stroke, strokeWidth: s.strokeWidth, opacity: s.opacity }]);
          break;
      }
      drag.current = { mode: "draw", id, sx: x, sy: y };
    },
    [tool, style, commit, pending, finishEditing],
  );

  const onPointerDownAnnot = useCallback(
    (id: string, x: number, y: number, _e: React.PointerEvent, handle: string | null) => {
      const a = annotsRef.current.find((v) => v.id === id);
      if (!a) return;
      if (editing && editing !== id) finishEditing();
      setSelected(id);
      snapshot();
      drag.current = handle ? { mode: "resize", id, sx: x, sy: y, orig: a, handle } : { mode: "move", id, sx: x, sy: y, orig: a };
    },
    [snapshot, editing, finishEditing],
  );

  const onPointerMove = useCallback(
    (x: number, y: number, e: React.PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (d.mode === "draw") {
        setAnnots((list) =>
          list.map((a) => {
            if (a.id !== d.id) return a;
            if (isRectLike(a)) return { ...a, x: Math.min(d.sx, x), y: Math.min(d.sy, y), w: Math.abs(x - d.sx), h: Math.abs(y - d.sy) };
            if (a.kind === "line" || a.kind === "arrow") {
              if (tool === "underline" || tool === "strike" || e.shiftKey) {
                const horizontal = tool !== "line" && tool !== "arrow" ? true : Math.abs(x - d.sx) > Math.abs(y - d.sy);
                return horizontal ? { ...a, x2: x, y2: d.sy } : { ...a, x2: d.sx, y2: y };
              }
              return { ...a, x2: x, y2: y };
            }
            if (a.kind === "ink") return { ...a, points: [...a.points, [x, y] as [number, number]] };
            return a;
          }),
        );
      } else if (d.mode === "move") {
        const dx = x - d.sx, dy = y - d.sy;
        setAnnots((list) => list.map((a) => (a.id === d.id ? moveAnnot(d.orig, dx, dy) : a)));
      } else if (d.mode === "resize") {
        const o = d.orig;
        const dx = x - d.sx, dy = y - d.sy;
        setAnnots((list) =>
          list.map((a) => {
            if (a.id !== d.id) return a;
            if (isRectLike(o)) {
              const w = Math.max(4, o.w + dx);
              const h = o.kind === "image" && !e.shiftKey ? (w * o.h) / o.w : Math.max(4, o.h + dy);
              return { ...o, w, h };
            }
            if (o.kind === "line" || o.kind === "arrow") {
              return d.handle === "p1" ? { ...o, x1: o.x1 + dx, y1: o.y1 + dy } : { ...o, x2: o.x2 + dx, y2: o.y2 + dy };
            }
            return a;
          }),
        );
      }
    },
    [tool],
  );

  const onPointerUp = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.mode !== "draw") return;
    const a = annotsRef.current.find((v) => v.id === d.id);
    if (!a) return;
    const tiny =
      (isRectLike(a) && a.w < 3 && a.h < 3) ||
      ((a.kind === "line" || a.kind === "arrow") && Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 3) ||
      (a.kind === "ink" && a.points.length < 2);
    if (tiny) {
      setAnnots((list) => list.filter((v) => v.id !== d.id));
      past.current.pop();
    } else if (a.kind !== "ink") {
      setSelected(a.id);
    }
  }, []);

  const onDoubleClickAnnot = useCallback((id: string) => {
    const a = annotsRef.current.find((v) => v.id === id);
    if (a?.kind === "text") {
      setSelected(id);
      setEditing(id);
    }
  }, []);
  const onTextInput = useCallback((id: string, text: string) => setAnnots((list) => reflowAll(list.map((a) => (a.id === id ? ({ ...a, text } as Annot) : a)))), []);
  const onTextDone = useCallback((id: string) => {
    setEditing((cur) => (cur === id ? null : cur));
    const a = annotsRef.current.find((v) => v.id === id);
    if (a?.kind === "text" && !a.text.trim()) setAnnots((l) => l.filter((v) => v.id !== id));
  }, []);
  const onEditExisting = useCallback(
    async (page: number, b: TextBox, pageBoxes: TextBox[]) => {
      const baseline = b.baseline;
      // The region whose original glyphs will be deleted from the file on download.
      const regionOf = (o: TextBox) => ({ x: o.x - 0.5, y: o.baseline - o.fontSize * 0.95, w: o.w + 1, h: o.fontSize * 1.22 });
      const region = regionOf(b);
      let st: Awaited<ReturnType<typeof styleAt>> = null;
      const items: ReflowItem[] = [];
      try {
        const lib = await getLib();
        st = styleAt(lib, page, region);
        // the rest of the line (stops at a wide gap, e.g. the next table column)
        const rest = pageBoxes
          .filter((o) => o !== b && Math.abs(o.baseline - baseline) < b.fontSize * 0.3 && o.x >= b.x + b.w - 1)
          .sort((p, q) => p.x - q.x);
        let right = b.x + b.w;
        for (const o of rest) {
          if (o.x - right > Math.max(b.fontSize, o.fontSize) * 2.5) break;
          const r = regionOf(o);
          const os = styleAt(lib, page, r);
          const size = Math.round((os?.size ?? o.fontSize) * 10) / 10;
          items.push({ str: o.str, x: o.x, baseline: o.baseline, region: r, size, color: os?.color ?? "#000000", bold: !!os?.bold, italic: !!os?.italic, font: os?.family ?? "helvetica" });
          right = o.x + o.w;
        }
      } catch (e) {
        console.warn("Could not read text style", e);
      }
      const size = Math.max(4, Math.round((st?.size ?? b.fontSize) * 10) / 10);
      const font = st?.family ?? "helvetica";
      const wid = uid(), tid = uid();
      commit([
        ...annotsRef.current,
        { id: wid, page, kind: "erase", ...region },
        { id: tid, page, kind: "text", x: b.x, y: baseline - size * baselineFor(font), text: b.str, size, color: st?.color ?? "#000000", bold: !!st?.bold, italic: !!st?.italic, font, reflow: { origW: b.w, items } },
      ]);
      setTool("select");
      setSelected(tid);
      setEditing(tid);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commit, pdf],
  );

  // ---------- style bar ----------
  const applyStyle = (patch: Partial<Style>) => {
    setStyle((s) => ({ ...s, ...patch }));
    const a = selectedAnnot;
    if (!a) return;
    const p: any = {};
    if (patch.stroke !== undefined && "stroke" in a) p.stroke = patch.stroke;
    if (patch.fill !== undefined && "fill" in a) p.fill = patch.fill;
    if (patch.strokeWidth !== undefined && "strokeWidth" in a) p.strokeWidth = patch.strokeWidth;
    if (patch.opacity !== undefined && "opacity" in a && a.kind !== "highlight") p.opacity = patch.opacity;
    if (patch.textColor !== undefined && a.kind === "text") p.color = patch.textColor;
    if (patch.textSize !== undefined && a.kind === "text") p.size = patch.textSize;
    if (patch.bold !== undefined && a.kind === "text") p.bold = patch.bold;
    if (patch.highlight !== undefined && a.kind === "highlight") p.color = patch.highlight;
    if (Object.keys(p).length) commit(annotsRef.current.map((x) => (x.id === a.id ? ({ ...x, ...p } as Annot) : x)));
  };
  const showKind = selectedAnnot?.kind ?? tool;
  const showText = showKind === "text" || showKind === "date";
  const showStroke = ["rect", "ellipse", "line", "arrow", "ink", "underline", "strike"].includes(showKind);
  const showFill = showKind === "rect" || showKind === "ellipse";
  const showHl = showKind === "highlight";

  // ---------- images ----------
  const imageInput = useRef<HTMLInputElement>(null);
  const placeImage = async (file: File) => {
    const fmt = file.type === "image/jpeg" ? "jpg" : "png";
    const bmp = await createImageBitmap(file);
    let src: string;
    if (file.type === "image/jpeg" || file.type === "image/png") {
      src = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.readAsDataURL(file);
      });
    } else {
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      src = c.toDataURL("image/png");
    }
    const maxW = 220;
    const w = Math.min(maxW, bmp.width * 0.75);
    setPending({ src, format: fmt, w, h: (w * bmp.height) / bmp.width });
    bmp.close();
    setTool("place");
  };

  // ---------- scroll tracking ----------
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = () => {
      const pages = el.querySelectorAll<HTMLElement>(".ed-page");
      const mid = el.getBoundingClientRect().top + el.clientHeight / 3;
      let cur = 0;
      pages.forEach((p, i) => {
        if (p.getBoundingClientRect().top <= mid) cur = i;
      });
      setCurrentPage(cur);
    };
    el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, [sizes]);
  const goTo = (i: number) => scroller.current?.querySelector<HTMLElement>(`[data-page="${i}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });

  const byPage = useMemo(() => {
    const m = new Map<number, Annot[]>();
    for (const a of annots) {
      if (!m.has(a.page)) m.set(a.page, []);
      m.get(a.page)!.push(a);
    }
    return m;
  }, [annots]);
  const redactCount = annots.filter((a) => a.kind === "redact").length;
  const redactPages = new Set(annots.filter((a) => a.kind === "redact").map((a) => a.page)).size;

  const doSave = () =>
    run("Building your PDF…", async () => {
      setSaveOpen(false);
      const out = await exportEdited(pdf!.bytes, pdf!.doc, annots, { redactDpi });
      download(out.bytes, outName(pdf!.name, redactCount ? "redacted" : "edited"));
      let msg = "Downloaded. Your original file was not modified.";
      if (out.replaced) msg += ` ${out.replaced} text replacement${out.replaced > 1 ? "s" : ""}: original text deleted from the file.`;
      if (out.coveredOnly)
        msg += ` ${out.coveredOnly} replacement${out.coveredOnly > 1 ? "s" : ""} had no deletable text underneath (scanned image or embedded graphic) and ${out.coveredOnly > 1 ? "were" : "was"} covered instead — use Redact if that text must be gone.`;
      return msg;
    });

  if (!pdf) {
    return (
      <div className="tool">
        <ToolHeader title="Edit & sign" desc="Annotate, fill, sign, edit text and permanently redact — entirely in your browser." />
        <FileDrop onFiles={(f) => load(f[0])} />
        {loading && <p className="muted">Opening…</p>}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="editor">
      <div className="ed-topbar">
        <FileChip name={pdf.name} pages={pdf.pageCount} onClear={clear} />
        <div className="ed-tools" role="toolbar">
          {TOOLBAR.map((b) => (
            <button
              key={b.id}
              className={`tb ${tool === b.id ? "active" : ""} ${b.id === "redact" ? "tb-danger" : ""}`}
              title={b.label}
              aria-label={b.label}
              onClick={() => {
                setTool(b.id);
                setEditing(null);
              }}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d={b.icon} />
              </svg>
            </button>
          ))}
          <span className="tb-sep" />
          <button className={`tb ${tool === "place" ? "active" : ""}`} title="Insert image" onClick={() => imageInput.current?.click()}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M4 5h16v14H4zM4 15l4-4 5 5 3-3 4 4" />
            </svg>
          </button>
          <button className="tb" title="Add signature" onClick={() => setSigOpen(true)}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M3 17c2-4 4-9 6-9s0 9 2 9 2-5 4-5 1 4 3 4M3 21h18" />
            </svg>
          </button>
          <button className={`tb ${findOpen ? "active" : ""}`} title="Find & redact" onClick={() => setFindOpen((o) => !o)}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="10" cy="10" r="6" />
              <path d="M15 15l5 5" />
            </svg>
          </button>
          <input ref={imageInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) placeImage(f); }} />
          <span className="tb-sep" />
          <button className="tb" title="Undo (Ctrl+Z)" disabled={!past.current.length} onClick={undo}>↶</button>
          <button className="tb" title="Redo (Ctrl+Shift+Z)" disabled={!future.current.length} onClick={redo}>↷</button>
        </div>
        <div className="ed-zoom">
          <button className="tb" onClick={() => setZoom((z) => Math.max(0.3, +(z - 0.15).toFixed(2)))} title="Zoom out">−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button className="tb" onClick={() => setZoom((z) => Math.min(4, +(z + 0.15).toFixed(2)))} title="Zoom in">+</button>
        </div>
        <button className="btn primary" disabled={busy} onClick={() => (redactCount ? setSaveOpen(true) : doSave())}>
          Download PDF
        </button>
      </div>

      <div className="ed-propbar">
        {tool === "place" && <span className="hint">Click on a page to place the image. Esc to cancel.</span>}
        {tool === "edittext" && <span className="hint">Click any text to replace it. On download the original text is deleted from the file and your text is written in a matching font, size and colour.</span>}
        {tool === "redact" && <span className="hint danger">Drag over content to redact. On download, those pages are flattened so the hidden content is permanently removed.</span>}
        {tool === "whiteout" && <span className="hint">White-out covers the area and deletes any text underneath. Images and drawings under it are only covered — use Redact to remove everything.</span>}
        {showText && (
          <>
            <label>Colour <input type="color" value={selectedAnnot?.kind === "text" ? selectedAnnot.color : style.textColor} onChange={(e) => applyStyle({ textColor: e.target.value })} /></label>
            <label>Size <input type="number" min={4} max={200} value={selectedAnnot?.kind === "text" ? selectedAnnot.size : style.textSize} onChange={(e) => applyStyle({ textSize: Math.max(4, +e.target.value || 4) })} /></label>
            <label><input type="checkbox" checked={selectedAnnot?.kind === "text" ? selectedAnnot.bold : style.bold} onChange={(e) => applyStyle({ bold: e.target.checked })} /> Bold</label>
            {selectedAnnot?.kind === "text" && (
              <>
                <label><input type="checkbox" checked={!!selectedAnnot.italic} onChange={(e) => commit(annotsRef.current.map((x) => (x.id === selectedAnnot.id ? ({ ...x, italic: e.target.checked } as Annot) : x)))} /> Italic</label>
                <label>
                  Font
                  <select
                    value={selectedAnnot.font ?? ""}
                    onChange={(e) => {
                      const font = (e.target.value || undefined) as "helvetica" | "times" | "courier" | undefined;
                      // keep the baseline where it is when switching fonts
                      const base = selectedAnnot.y + selectedAnnot.size * baselineFor(selectedAnnot.font);
                      commit(annotsRef.current.map((x) => (x.id === selectedAnnot.id ? ({ ...x, font, y: base - selectedAnnot.size * baselineFor(font) } as Annot) : x)));
                    }}
                  >
                    <option value="">Sans (Unicode)</option>
                    <option value="helvetica">Helvetica / Arial</option>
                    <option value="times">Times</option>
                    <option value="courier">Courier</option>
                  </select>
                </label>
              </>
            )}
          </>
        )}
        {showStroke && (
          <>
            <label>Stroke <input type="color" value={selectedAnnot && "stroke" in selectedAnnot ? selectedAnnot.stroke : style.stroke} onChange={(e) => applyStyle({ stroke: e.target.value })} /></label>
            <label>Width <input type="range" min={0.5} max={12} step={0.5} value={selectedAnnot && "strokeWidth" in selectedAnnot ? selectedAnnot.strokeWidth : style.strokeWidth} onChange={(e) => applyStyle({ strokeWidth: +e.target.value })} /></label>
            <label>Opacity <input type="range" min={0.1} max={1} step={0.05} value={selectedAnnot && "opacity" in selectedAnnot ? selectedAnnot.opacity : style.opacity} onChange={(e) => applyStyle({ opacity: +e.target.value })} /></label>
          </>
        )}
        {showFill && (
          <label>
            <input type="checkbox" checked={!!(selectedAnnot && "fill" in selectedAnnot ? selectedAnnot.fill : style.fill)} onChange={(e) => applyStyle({ fill: e.target.checked ? "#ffe8e8" : null })} /> Fill{" "}
            {(selectedAnnot && "fill" in selectedAnnot ? selectedAnnot.fill : style.fill) && (
              <input type="color" value={(selectedAnnot && "fill" in selectedAnnot ? selectedAnnot.fill : style.fill) ?? "#ffffff"} onChange={(e) => applyStyle({ fill: e.target.value })} />
            )}
          </label>
        )}
        {showHl && (
          <span className="swatches">
            {["#ffd43b", "#8ce99a", "#74c0fc", "#faa2c1", "#ffa94d"].map((c) => (
              <button key={c} className={`swatch ${(selectedAnnot?.kind === "highlight" ? selectedAnnot.color : style.highlight) === c ? "on" : ""}`} style={{ background: c }} onClick={() => applyStyle({ highlight: c })} aria-label={`Highlight ${c}`} />
            ))}
          </span>
        )}
        {selectedAnnot && (
          <button className="btn small danger-outline" onClick={() => remove(selectedAnnot.id)}>
            Delete
          </button>
        )}
        <span className="grow" />
        {redactCount > 0 && <span className="pill-danger">{redactCount} redaction{redactCount > 1 ? "s" : ""} pending</span>}
        <span className="muted small">{annots.length} edit{annots.length === 1 ? "" : "s"}</span>
      </div>
      <StatusBar status={status} />

      <div className="ed-body">
        <div className="ed-thumbs">
          {sizes.map((_, i) => (
            <button key={i} className={`ed-thumb ${currentPage === i ? "active" : ""}`} onClick={() => goTo(i)}>
              <Thumb doc={pdf.doc} index={i} width={96} />
              <span>
                {i + 1}
                {byPage.get(i)?.length ? <i className="dot" /> : null}
              </span>
            </button>
          ))}
        </div>
        <div className="ed-scroll" ref={scroller}>
          {sizes.map((s, i) => (
            <PageView
              key={i}
              doc={pdf.doc}
              index={i}
              width={s.w}
              height={s.h}
              zoom={zoom}
              annots={byPage.get(i) ?? EMPTY}
              tool={tool}
              selectedId={selected}
              editingId={editing}
              onPointerDownEmpty={onPointerDownEmpty}
              onPointerDownAnnot={onPointerDownAnnot}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onDoubleClickAnnot={onDoubleClickAnnot}
              onTextInput={onTextInput}
              onTextDone={onTextDone}
              onEditExisting={onEditExisting}
            />
          ))}
        </div>
        {findOpen && (
          <FindRedact
            pdf={pdf}
            onMark={(boxes) => {
              commit([...annotsRef.current, ...boxes.map((b) => ({ id: uid(), page: b.page, kind: "redact", x: b.x, y: b.y, w: b.w, h: b.h }) as Annot)]);
            }}
            onClose={() => setFindOpen(false)}
          />
        )}
      </div>

      {sigOpen && (
        <SignatureModal
          onClose={() => setSigOpen(false)}
          onDone={(src, w, h) => {
            setSigOpen(false);
            const width = Math.min(180, w / 2);
            setPending({ src, format: "png", w: width, h: (width * h) / w });
            setTool("place");
          }}
        />
      )}
      {saveOpen && (
        <Modal title="Apply redactions" onClose={() => setSaveOpen(false)}>
          <p>
            {redactCount} redaction{redactCount > 1 ? "s" : ""} on {redactPages} page{redactPages > 1 ? "s" : ""}. To guarantee the content underneath is gone, those pages are
            converted to images with the black boxes burned in. Text on <em>those pages</em> will no longer be selectable or searchable (run OCR afterwards if needed).
            Links, comments and form fields on those pages are removed.
          </p>
          <label className="field">
            <span className="field-label">Image quality for redacted pages</span>
            <select value={redactDpi} onChange={(e) => setRedactDpi(+e.target.value)}>
              <option value={100}>Smaller file (100 dpi)</option>
              <option value={150}>Balanced (150 dpi)</option>
              <option value={220}>High (220 dpi)</option>
              <option value={300}>Print (300 dpi)</option>
            </select>
          </label>
          <p className="muted small">Tip: also run <a href="#/sanitize">Metadata &amp; sanitize</a> on the result to remove document properties and hidden data.</p>
          <div className="row end">
            <button className="btn" onClick={() => setSaveOpen(false)}>Cancel</button>
            <button className="btn primary danger" onClick={doSave}>Redact &amp; download</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

const EMPTY: Annot[] = [];

function moveAnnot(a: Annot, dx: number, dy: number): Annot {
  if ("x1" in a) return { ...a, x1: a.x1 + dx, y1: a.y1 + dy, x2: a.x2 + dx, y2: a.y2 + dy };
  if ("points" in a) return { ...a, points: a.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) };
  return { ...a, x: a.x + dx, y: a.y + dy };
}

function FindRedact(props: { pdf: { doc: any; pageCount: number }; onMark: (b: { page: number; x: number; y: number; w: number; h: number }[]) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [regex, setRegex] = useState(false);
  const [cs, setCs] = useState(false);
  const [presets, setPresets] = useState<string[]>([]);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const search = async () => {
    const patterns: RegExp[] = [];
    try {
      if (q.trim()) patterns.push(new RegExp(regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), cs ? "g" : "gi"));
    } catch (e: any) {
      setResult(`Invalid pattern: ${e.message}`);
      return;
    }
    presets.forEach((p) => patterns.push(new RegExp(PRESETS[p].re.source, PRESETS[p].re.flags)));
    if (!patterns.length) return;
    setBusy(true);
    const found: { page: number; x: number; y: number; w: number; h: number }[] = [];
    for (let i = 0; i < props.pdf.pageCount; i++) {
      const boxes = await getTextBoxes(await props.pdf.doc.getPage(i + 1));
      // group into lines so matches spanning several text runs are found
      const lines: TextBox[][] = [[]];
      for (const b of boxes) {
        lines[lines.length - 1].push(b);
        if (b.eol) lines.push([]);
      }
      for (const line of lines) {
        if (!line.length) continue;
        let text = "";
        const spans: { start: number; end: number; b: TextBox }[] = [];
        for (const b of line) {
          spans.push({ start: text.length, end: text.length + b.str.length, b });
          text += b.str;
        }
        for (const re of patterns) {
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(text))) {
            if (!m[0].length) {
              re.lastIndex++;
              continue;
            }
            const s0 = m.index, s1 = m.index + m[0].length;
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const sp of spans) {
              const a = Math.max(s0, sp.start), z = Math.min(s1, sp.end);
              if (a >= z) continue;
              const len = Math.max(1, sp.b.str.length);
              const fx0 = sp.b.x + (sp.b.w * (a - sp.start)) / len;
              const fx1 = sp.b.x + (sp.b.w * (z - sp.start)) / len;
              x0 = Math.min(x0, fx0); x1 = Math.max(x1, fx1);
              y0 = Math.min(y0, sp.b.y); y1 = Math.max(y1, sp.b.y + sp.b.h);
            }
            if (x1 > x0) found.push({ page: i, x: x0 - 1, y: y0 - 1, w: x1 - x0 + 2, h: y1 - y0 + 2 });
          }
        }
      }
    }
    setBusy(false);
    if (found.length) props.onMark(found);
    setResult(found.length ? `Marked ${found.length} match${found.length > 1 ? "es" : ""} for redaction. Review them, then download.` : "No matches found. Scanned pages have no text — run OCR first.");
  };

  return (
    <aside className="ed-side">
      <div className="row between">
        <h3>Find &amp; redact</h3>
        <button className="icon-btn" onClick={props.onClose} aria-label="Close">×</button>
      </div>
      <input placeholder="Text to find…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} />
      <label className="check"><input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regular expression</label>
      <label className="check"><input type="checkbox" checked={cs} onChange={(e) => setCs(e.target.checked)} /> Match case</label>
      <div className="muted small" style={{ marginTop: 8 }}>Also find:</div>
      {Object.entries(PRESETS).map(([k, v]) => (
        <label key={k} className="check">
          <input type="checkbox" checked={presets.includes(k)} onChange={(e) => setPresets((p) => (e.target.checked ? [...p, k] : p.filter((x) => x !== k)))} /> {v.label}
        </label>
      ))}
      <button className="btn primary" disabled={busy} onClick={search} style={{ marginTop: 10 }}>
        {busy ? "Searching…" : "Mark for redaction"}
      </button>
      {result && <p className="small">{result}</p>}
    </aside>
  );
}
