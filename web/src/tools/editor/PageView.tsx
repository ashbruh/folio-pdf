import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "../../lib/pdfjs";
import { getTextBoxes, type TextBox } from "../../lib/pdfjs";
import { LINE_HEIGHT, cssFamily } from "../../lib/fonts";
import { arrowHead, inkPath, isRectLike, type Annot, type TextAnnot, type ToolKind } from "./types";

export interface PageViewProps {
  doc: PDFDocumentProxy;
  index: number;
  width: number;
  height: number;
  zoom: number;
  annots: Annot[];
  tool: ToolKind;
  selectedId: string | null;
  editingId: string | null;
  onPointerDownEmpty: (page: number, x: number, y: number, e: React.PointerEvent) => void;
  onPointerDownAnnot: (id: string, x: number, y: number, e: React.PointerEvent, handle: string | null) => void;
  onPointerMove: (x: number, y: number, e: React.PointerEvent) => void;
  onPointerUp: (x: number, y: number, e: React.PointerEvent) => void;
  onDoubleClickAnnot: (id: string) => void;
  onTextInput: (id: string, text: string) => void;
  onTextDone: (id: string) => void;
  onEditExisting: (page: number, box: TextBox, pageBoxes: TextBox[]) => void;
}

function PageViewInner(p: PageViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [boxes, setBoxes] = useState<TextBox[] | null>(null);
  const W = p.width * p.zoom;
  const H = p.height * p.zoom;

  useEffect(() => {
    const el = wrapRef.current!;
    const io = new IntersectionObserver((es) => setVisible(es.some((e) => e.isIntersecting)), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let task: any;
    let cancelled = false;
    (async () => {
      const page = await p.doc.getPage(p.index + 1);
      if (cancelled) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: p.zoom * dpr });
      const off = document.createElement("canvas");
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      task = page.render({ canvas: off, viewport, background: "white" });
      await task.promise;
      if (cancelled || !canvasRef.current) return;
      const c = canvasRef.current;
      c.width = off.width;
      c.height = off.height;
      c.getContext("2d")!.drawImage(off, 0, 0);
      setRendered(true);
    })().catch(() => {});
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {}
    };
  }, [visible, p.doc, p.index, p.zoom]);

  useEffect(() => {
    if (p.tool !== "edittext" || boxes || !visible) return;
    p.doc.getPage(p.index + 1).then(getTextBoxes).then((b) => setBoxes(b.filter((x) => x.str.trim())));
  }, [p.tool, visible, boxes, p.doc, p.index]);

  const toPage = (e: React.PointerEvent | React.MouseEvent) => {
    const r = overlayRef.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / p.zoom, (e.clientY - r.top) / p.zoom] as const;
  };

  const drawing = p.tool !== "select" && p.tool !== "edittext";

  return (
    <div ref={wrapRef} className="ed-page" style={{ width: W, height: H }} data-page={p.index}>
      <canvas ref={canvasRef} style={{ width: W, height: H }} className={rendered ? "" : "pending"} />
      <div
        ref={overlayRef}
        className={`ed-overlay tool-${p.tool}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const [x, y] = toPage(e);
          const t = e.target as Element;
          if (t.closest("[data-editing]")) return;
          // Stop the browser from moving focus (which would end text editing immediately).
          e.preventDefault();
          const ann = t.closest("[data-id]");
          const handle = t.closest("[data-handle]")?.getAttribute("data-handle") ?? null;
          overlayRef.current!.setPointerCapture(e.pointerId);
          if (ann && !drawing) p.onPointerDownAnnot(ann.getAttribute("data-id")!, x, y, e, handle);
          else p.onPointerDownEmpty(p.index, x, y, e);
        }}
        onPointerMove={(e) => {
          const [x, y] = toPage(e);
          p.onPointerMove(x, y, e);
        }}
        onPointerUp={(e) => {
          const [x, y] = toPage(e);
          p.onPointerUp(x, y, e);
        }}
        onDoubleClick={(e) => {
          const ann = (e.target as Element).closest("[data-id]");
          if (ann) p.onDoubleClickAnnot(ann.getAttribute("data-id")!);
        }}
      >
        <svg className="ed-svg" width={W} height={H} viewBox={`0 0 ${p.width} ${p.height}`}>
          {p.annots.map((a) => (a.kind === "text" ? null : <AnnotSvg key={a.id} a={a} selected={a.id === p.selectedId} zoom={p.zoom} />))}
        </svg>
        {p.annots.map((a) =>
          a.kind === "text" ? (
            <TextView
              key={a.id}
              a={a}
              zoom={p.zoom}
              selected={a.id === p.selectedId}
              editing={a.id === p.editingId}
              onInput={(t) => p.onTextInput(a.id, t)}
              onDone={() => p.onTextDone(a.id)}
            />
          ) : null,
        )}
        {p.tool === "edittext" &&
          boxes?.map((b, i) => (
            <div
              key={i}
              className="ed-textbox"
              title="Click to replace this text"
              aria-label={b.str}
              style={{ left: b.x * p.zoom, top: b.y * p.zoom, width: b.w * p.zoom, height: b.h * p.zoom }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                p.onEditExisting(p.index, b, boxes);
              }}
            />
          ))}
      </div>
      <div className="ed-page-num">{p.index + 1}</div>
    </div>
  );
}

export const PageView = memo(PageViewInner);

function Handle({ x, y, name, zoom }: { x: number; y: number; name: string; zoom: number }) {
  const s = 9 / zoom;
  return <rect data-handle={name} className="ed-handle" x={x - s / 2} y={y - s / 2} width={s} height={s} />;
}

function AnnotSvg({ a, selected, zoom }: { a: Annot; selected: boolean; zoom: number }) {
  const sel = selected ? "ed-selected" : "";
  const outline = isRectLike(a) && selected && (
    <>
      <rect className="ed-outline" x={a.x} y={a.y} width={a.w} height={a.h} strokeWidth={1 / zoom} />
      <Handle x={a.x + a.w} y={a.y + a.h} name="se" zoom={zoom} />
    </>
  );
  switch (a.kind) {
    case "rect":
      return (
        <g data-id={a.id} className={sel}>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill={a.fill ?? "transparent"} stroke={a.stroke} strokeWidth={a.strokeWidth} opacity={a.opacity} pointerEvents="all" />
          {outline}
        </g>
      );
    case "ellipse":
      return (
        <g data-id={a.id} className={sel}>
          <ellipse cx={a.x + a.w / 2} cy={a.y + a.h / 2} rx={a.w / 2} ry={a.h / 2} fill={a.fill ?? "transparent"} stroke={a.stroke} strokeWidth={a.strokeWidth} opacity={a.opacity} pointerEvents="all" />
          {outline}
        </g>
      );
    case "highlight":
      return (
        <g data-id={a.id} className={sel}>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill={a.color} opacity={a.opacity} style={{ mixBlendMode: "multiply" }} />
          {outline}
        </g>
      );
    case "whiteout":
      return (
        <g data-id={a.id} className={sel}>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="#fff" stroke={selected ? "none" : "#c9d1e3"} strokeDasharray={`${3 / zoom}`} strokeWidth={0.6 / zoom} />
          {outline}
        </g>
      );
    case "erase":
      return (
        <g data-id={a.group ? undefined : a.id} className={sel}>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="#fff" />
          {outline}
        </g>
      );
    case "redact":
      return (
        <g data-id={a.id} className={sel}>
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="#000" opacity={0.82} />
          <line x1={a.x} y1={a.y} x2={a.x + a.w} y2={a.y + a.h} stroke="#e5484d" strokeWidth={1 / zoom} />
          <line x1={a.x + a.w} y1={a.y} x2={a.x} y2={a.y + a.h} stroke="#e5484d" strokeWidth={1 / zoom} />
          {outline}
        </g>
      );
    case "image":
      return (
        <g data-id={a.id} className={sel}>
          <image href={a.src} x={a.x} y={a.y} width={a.w} height={a.h} preserveAspectRatio="none" />
          <rect x={a.x} y={a.y} width={a.w} height={a.h} fill="transparent" />
          {outline}
        </g>
      );
    case "line":
    case "arrow": {
      const head = a.kind === "arrow" ? arrowHead(a) : null;
      return (
        <g data-id={a.id} className={sel} opacity={a.opacity}>
          <line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} stroke="transparent" strokeWidth={Math.max(a.strokeWidth, 10 / zoom)} />
          <line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} stroke={a.stroke} strokeWidth={a.strokeWidth} strokeLinecap="round" />
          {head && head.map(([hx, hy], i) => <line key={i} x1={a.x2} y1={a.y2} x2={hx} y2={hy} stroke={a.stroke} strokeWidth={a.strokeWidth} strokeLinecap="round" />)}
          {selected && (
            <>
              <Handle x={a.x1} y={a.y1} name="p1" zoom={zoom} />
              <Handle x={a.x2} y={a.y2} name="p2" zoom={zoom} />
            </>
          )}
        </g>
      );
    }
    case "ink":
      return (
        <g data-id={a.id} className={sel}>
          <path d={inkPath(a.points)} stroke="transparent" strokeWidth={Math.max(a.strokeWidth, 10 / zoom)} fill="none" />
          <path d={inkPath(a.points)} stroke={a.stroke} strokeWidth={a.strokeWidth} fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={a.opacity} />
          {selected && <InkBounds a={a} zoom={zoom} />}
        </g>
      );
    default:
      return null;
  }
}

function InkBounds({ a, zoom }: { a: Extract<Annot, { kind: "ink" }>; zoom: number }) {
  const xs = a.points.map((p) => p[0]);
  const ys = a.points.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return <rect className="ed-outline" x={x - 3} y={y - 3} width={Math.max(...xs) - x + 6} height={Math.max(...ys) - y + 6} strokeWidth={1 / zoom} />;
}

function TextView(props: { a: TextAnnot; zoom: number; selected: boolean; editing: boolean; onInput: (t: string) => void; onDone: () => void }) {
  const { a, zoom } = props;
  const ref = useRef<HTMLDivElement>(null);
  const style: React.CSSProperties = {
    left: a.x * zoom,
    top: a.y * zoom,
    fontSize: a.size * zoom,
    lineHeight: LINE_HEIGHT,
    color: a.color,
    fontWeight: a.bold ? 700 : 400,
    fontStyle: a.italic ? "italic" : "normal",
    fontFamily: cssFamily(a.font),
  };
  useLayoutEffect(() => {
    if (props.editing && ref.current) {
      ref.current.innerText = a.text;
      ref.current.focus();
      const range = document.createRange();
      range.selectNodeContents(ref.current);
      const s = window.getSelection();
      s?.removeAllRanges();
      s?.addRange(range);
    }
    // only when entering edit mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.editing]);

  if (props.editing) {
    return (
      <div
        ref={ref}
        data-editing
        className="ed-text editing"
        style={style}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        spellCheck={false}
        onInput={(e) => props.onInput((e.currentTarget as HTMLDivElement).innerText.replace(/\n$/, ""))}
        onBlur={props.onDone}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") (e.currentTarget as HTMLDivElement).blur();
        }}
      />
    );
  }
  return (
    <div data-id={a.group ? undefined : a.id} className={`ed-text ${props.selected ? "selected" : ""} ${a.group ? "ed-follow" : ""}`} style={style}>
      {a.text || " "}
    </div>
  );
}
