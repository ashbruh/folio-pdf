import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { PDFDocumentProxy } from "../lib/pdfjs";
import { renderPage } from "../lib/pdfjs";

export function FileDrop(props: {
  accept?: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  label?: ReactNode;
  hint?: ReactNode;
  compact?: boolean;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={`drop ${over ? "over" : ""} ${props.compact ? "compact" : ""}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) props.onFiles(props.multiple ? files : files.slice(0, 1));
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
    >
      <input
        ref={input}
        type="file"
        hidden
        accept={props.accept ?? "application/pdf,.pdf"}
        multiple={props.multiple}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) props.onFiles(files);
        }}
      />
      <div className="drop-icon" aria-hidden>
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 16V4M7 9l5-5 5 5" />
          <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
        </svg>
      </div>
      <div className="drop-label">{props.label ?? (props.multiple ? "Drop PDFs here or click to choose" : "Drop a PDF here or click to choose")}</div>
      {props.hint && <div className="drop-hint">{props.hint}</div>}
    </div>
  );
}

export type Status = { kind: "idle" } | { kind: "busy"; msg?: string } | { kind: "error"; msg: string } | { kind: "ok"; msg: string };

export function useStatus() {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const run = useCallback(async (msg: string, fn: () => Promise<string | void>) => {
    setStatus({ kind: "busy", msg });
    try {
      const done = await fn();
      setStatus(done ? { kind: "ok", msg: done } : { kind: "idle" });
    } catch (e: any) {
      console.error(e);
      setStatus({ kind: "error", msg: e?.message ?? String(e) });
    }
  }, []);
  return { status, setStatus, run, busy: status.kind === "busy" };
}

export function StatusBar({ status }: { status: Status }) {
  if (status.kind === "idle") return null;
  return (
    <div className={`status status-${status.kind}`} role={status.kind === "error" ? "alert" : "status"}>
      {status.kind === "busy" && <span className="spinner" aria-hidden />}
      <span>{status.kind === "busy" ? status.msg ?? "Working…" : status.msg}</span>
    </div>
  );
}

export function ToolHeader(props: { title: string; desc: ReactNode; server?: boolean; children?: ReactNode }) {
  return (
    <header className="tool-header">
      <div>
        <h1>
          {props.title}{" "}
          {props.server ? (
            <span className="badge badge-server" title="Processed by your own Folio server in a temporary folder that is deleted immediately after the response is sent.">
              Runs on your server
            </span>
          ) : (
            <span className="badge badge-local" title="Processed entirely inside this browser tab. Your file is never uploaded.">
              Stays in your browser
            </span>
          )}
        </h1>
        <p className="muted">{props.desc}</p>
      </div>
      {props.children && <div className="tool-header-actions">{props.children}</div>}
    </header>
  );
}

/** Lazily rendered page thumbnail. */
export function Thumb(props: { doc: PDFDocumentProxy; index: number; width?: number; rotate?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const width = props.width ?? 140;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    (async () => {
      const page = await props.doc.getPage(props.index + 1);
      const vp = page.getViewport({ scale: 1 });
      const scale = (width / vp.width) * Math.min(2, window.devicePixelRatio || 1);
      const c = document.createElement("canvas");
      await renderPage(page, scale, c);
      if (cancelled || !ref.current) return;
      ref.current.width = c.width;
      ref.current.height = c.height;
      ref.current.getContext("2d")!.drawImage(c, 0, 0);
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible, props.doc, props.index, width]);

  return (
    <div ref={wrap} className={`thumb ${props.className ?? ""}`} style={{ width, height: width * 1.3 }}>
      <canvas ref={ref} style={{ transform: `rotate(${props.rotate ?? 0}deg)` }} />
    </div>
  );
}

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? "wide" : ""}`} role="dialog" aria-modal aria-label={props.title}>
        <div className="modal-head">
          <h2>{props.title}</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
      </div>
    </div>
  );
}

export function Field(props: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="field-hint">{props.hint}</span>}
    </label>
  );
}

export function FileChip(props: { name: string; size?: number; pages?: number; onClear?: () => void }) {
  return (
    <div className="file-chip">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
        <path d="M14 3v5h5" />
      </svg>
      <span className="file-chip-name" title={props.name}>
        {props.name}
      </span>
      {props.pages != null && <span className="muted">{props.pages} pages</span>}
      {props.size != null && <span className="muted">{(props.size / 1024 / 1024).toFixed(2)} MB</span>}
      {props.onClear && (
        <button className="icon-btn" onClick={props.onClear} aria-label="Remove file" title="Close file">
          ×
        </button>
      )}
    </div>
  );
}
