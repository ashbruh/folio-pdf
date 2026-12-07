import { useEffect, useState } from "react";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { collectGarbage, inspect, sanitize, type Inspection, type SanitizeOptions } from "../lib/pdfclean";
import { usePdf } from "../lib/usePdf";
import { download, formatBytes, loadPdfLib, outName } from "../lib/util";

const ALL: SanitizeOptions = { info: true, xmp: true, javascript: true, attachments: true, comments: false, links: false, flattenForms: false, privateData: true, documentId: true };

export default function Sanitize() {
  const { pdf, load, clear, error } = usePdf();
  const [ins, setIns] = useState<Inspection | null>(null);
  const [opts, setOpts] = useState<SanitizeOptions>(ALL);
  const [meta, setMeta] = useState({ title: "", author: "", subject: "", keywords: "" });
  const [tab, setTab] = useState<"clean" | "edit">("clean");
  const { status, run, busy, setStatus } = useStatus();

  useEffect(() => {
    if (!pdf) return setIns(null);
    loadPdfLib(pdf.bytes)
      .then((d) => {
        const i = inspect(d);
        setIns(i);
        setMeta({ title: i.info.Title ?? "", author: i.info.Author ?? "", subject: i.info.Subject ?? "", keywords: i.info.Keywords ?? "" });
      })
      .catch((e) => setStatus({ kind: "error", msg: e.message }));
  }, [pdf, setStatus]);

  const clean = () =>
    run("Sanitizing…", async () => {
      const doc = await loadPdfLib(pdf!.bytes);
      sanitize(doc, opts);
      const out = await doc.save({ useObjectStreams: true });
      download(out, outName(pdf!.name, "clean"));
      const after = inspect(await loadPdfLib(out));
      setIns(after);
      return `Clean copy downloaded (${formatBytes(pdf!.size)} → ${formatBytes(out.length)}).`;
    });

  const saveMeta = () =>
    run("Saving…", async () => {
      const doc = await loadPdfLib(pdf!.bytes);
      doc.setTitle(meta.title);
      doc.setAuthor(meta.author);
      doc.setSubject(meta.subject);
      doc.setKeywords(meta.keywords.split(/[,;]\s*/).filter(Boolean));
      doc.setModificationDate(new Date());
      collectGarbage(doc);
      download(await doc.save(), outName(pdf!.name, "meta"));
      return "Saved with updated properties.";
    });

  const opt = (k: keyof SanitizeOptions, label: string, hint?: string, count?: number | boolean) => (
    <label className="check opt">
      <input type="checkbox" checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />
      <span>
        {label}
        {count !== undefined && count !== 0 && count !== false && <span className="pill">{count === true ? "found" : count}</span>}
        {hint && <span className="muted small block">{hint}</span>}
      </span>
    </label>
  );

  return (
    <div className="tool">
      <ToolHeader title="Metadata & sanitize" desc="See what hidden information a PDF carries and produce a clean copy before you share it." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} size={pdf.size} onClear={clear} />
          {ins && (
            <div className="inspect">
              <h3>Document properties</h3>
              {Object.keys(ins.info).length ? (
                <dl>
                  {Object.entries(ins.info).map(([k, v]) => (
                    <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
                  ))}
                </dl>
              ) : (
                <p className="muted">No document-info metadata.</p>
              )}
              <div className="chips">
                <span className={`chip ${ins.hasXmp ? "warn" : ""}`}>XMP metadata: {ins.hasXmp ? "yes" : "no"}</span>
                <span className={`chip ${ins.javascript ? "warn" : ""}`}>Scripts / actions: {ins.javascript}</span>
                <span className={`chip ${ins.embeddedFiles ? "warn" : ""}`}>Attachments: {ins.embeddedFiles}</span>
                <span className="chip">Comments: {ins.annotations}</span>
                <span className="chip">Links: {ins.links}</span>
                <span className="chip">Form fields: {ins.widgets}</span>
                <span className={`chip ${ins.pieceInfo ? "warn" : ""}`}>Private app data: {ins.pieceInfo}</span>
                <span className="chip">Document ID: {ins.hasId ? "yes" : "no"}</span>
              </div>
            </div>
          )}
          <div className="seg">
            <button className={tab === "clean" ? "active" : ""} onClick={() => setTab("clean")}>Sanitize</button>
            <button className={tab === "edit" ? "active" : ""} onClick={() => setTab("edit")}>Edit properties</button>
          </div>
          {tab === "clean" ? (
            <>
              <div className="opt-grid">
                {opt("info", "Document properties", "Title, author, software, dates", ins ? Object.keys(ins.info).length : undefined)}
                {opt("xmp", "XMP metadata", "Embedded XML metadata incl. edit history", ins?.hasXmp)}
                {opt("javascript", "JavaScript & actions", "Scripts, auto-open actions, launch/submit actions", ins?.javascript)}
                {opt("attachments", "Embedded files", "Attached documents", ins?.embeddedFiles)}
                {opt("privateData", "Private application data", "PieceInfo and page thumbnails", ins?.pieceInfo)}
                {opt("documentId", "Document ID", "A unique fingerprint that can link copies together", ins?.hasId)}
                {opt("comments", "Comments & markup", "Notes, highlights, stamps (keeps links and form fields)", ins?.annotations)}
                {opt("links", "Links", "Hyperlinks and internal links", ins?.links)}
                {opt("flattenForms", "Flatten form fields", "Answers become static content", ins?.widgets)}
              </div>
              <p className="muted small">Unreferenced objects (e.g. old revisions from incremental saves) are always removed.</p>
              <button className="btn primary big" disabled={busy} onClick={clean}>Download clean copy</button>
            </>
          ) : (
            <>
              <div className="options">
                <Field label="Title"><input value={meta.title} onChange={(e) => setMeta({ ...meta, title: e.target.value })} /></Field>
                <Field label="Author"><input value={meta.author} onChange={(e) => setMeta({ ...meta, author: e.target.value })} /></Field>
                <Field label="Subject"><input value={meta.subject} onChange={(e) => setMeta({ ...meta, subject: e.target.value })} /></Field>
                <Field label="Keywords" hint="Comma-separated"><input value={meta.keywords} onChange={(e) => setMeta({ ...meta, keywords: e.target.value })} /></Field>
              </div>
              <button className="btn primary big" disabled={busy} onClick={saveMeta}>Save properties</button>
            </>
          )}
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
