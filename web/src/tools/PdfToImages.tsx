import { useState } from "react";
import JSZip from "jszip";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { canvasToBlob, renderPage } from "../lib/pdfjs";
import { usePdf } from "../lib/usePdf";
import { download, parseRanges, stripExt } from "../lib/util";

export default function PdfToImages() {
  const { pdf, load, clear, error } = usePdf();
  const [fmt, setFmt] = useState<"png" | "jpeg">("png");
  const [dpi, setDpi] = useState(150);
  const [range, setRange] = useState("");
  const [quality, setQuality] = useState(0.9);
  const { status, run, busy, setStatus } = useStatus();

  const go = () =>
    run("Rendering…", async () => {
      const pages = range.trim() ? parseRanges(range, pdf!.pageCount) : Array.from({ length: pdf!.pageCount }, (_, i) => i);
      const base = stripExt(pdf!.name);
      const ext = fmt === "png" ? "png" : "jpg";
      const zip = new JSZip();
      let single: Blob | null = null;
      for (const [n, i] of pages.entries()) {
        setStatus({ kind: "busy", msg: `Rendering page ${i + 1} (${n + 1}/${pages.length})…` });
        const page = await pdf!.doc.getPage(i + 1);
        const c = await renderPage(page, dpi / 72);
        const blob = await canvasToBlob(c, `image/${fmt}`, fmt === "jpeg" ? quality : undefined);
        c.width = c.height = 0;
        page.cleanup();
        if (pages.length === 1) single = blob;
        else zip.file(`${base}-p${String(i + 1).padStart(3, "0")}.${ext}`, blob);
      }
      if (single) download(single, `${base}-p${pages[0] + 1}.${ext}`, single.type);
      else download(await zip.generateAsync({ type: "blob" }), `${base}-images.zip`, "application/zip");
      return `Exported ${pages.length} image${pages.length > 1 ? "s" : ""}.`;
    });

  return (
    <div className="tool">
      <ToolHeader title="PDF → Images" desc="Render pages to PNG or JPEG. Multiple pages are delivered as a ZIP." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} onClear={clear} />
          <div className="options">
            <Field label="Format">
              <select value={fmt} onChange={(e) => setFmt(e.target.value as any)}>
                <option value="png">PNG (lossless)</option>
                <option value="jpeg">JPEG (smaller)</option>
              </select>
            </Field>
            <Field label="Resolution">
              <select value={dpi} onChange={(e) => setDpi(+e.target.value)}>
                <option value={72}>72 dpi (screen)</option>
                <option value={150}>150 dpi</option>
                <option value={200}>200 dpi</option>
                <option value={300}>300 dpi (print)</option>
                <option value={600}>600 dpi</option>
              </select>
            </Field>
            {fmt === "jpeg" && (
              <Field label={`Quality ${Math.round(quality * 100)}`}>
                <input type="range" min={0.4} max={1} step={0.05} value={quality} onChange={(e) => setQuality(+e.target.value)} />
              </Field>
            )}
            <Field label="Pages" hint="Leave empty for all">
              <input value={range} onChange={(e) => setRange(e.target.value)} placeholder={`1-${pdf.pageCount}`} />
            </Field>
          </div>
          <button className="btn primary big" disabled={busy} onClick={go}>Export images</button>
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
