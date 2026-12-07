import { useState } from "react";
import JSZip from "jszip";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { usePdf } from "../lib/usePdf";
import { createPdf, download, loadPdfLib, parseRanges, stripExt } from "../lib/util";

type Mode = "ranges" | "every" | "single" | "extract";

export default function Split() {
  const { pdf, load, clear, error } = usePdf();
  const [mode, setMode] = useState<Mode>("ranges");
  const [ranges, setRanges] = useState("");
  const [every, setEvery] = useState(1);
  const { status, run, busy } = useStatus();

  const go = () =>
    run("Splitting…", async () => {
      const src = await loadPdfLib(pdf!.bytes);
      const total = src.getPageCount();
      let groups: number[][] = [];
      if (mode === "ranges") groups = ranges.split(/[,;]+/).filter((s) => s.trim()).map((part) => parseRanges(part, total));
      else if (mode === "every") for (let i = 0; i < total; i += every) groups.push(Array.from({ length: Math.min(every, total - i) }, (_, k) => i + k));
      else if (mode === "single") groups = Array.from({ length: total }, (_, i) => [i]);
      else groups = [parseRanges(ranges, total)];
      groups = groups.filter((g) => g.length);
      if (!groups.length) throw new Error("Enter at least one page range.");
      const base = stripExt(pdf!.name);
      const files: { name: string; bytes: Uint8Array }[] = [];
      for (const g of groups) {
        const out = await createPdf();
        (await out.copyPages(src, g)).forEach((p) => out.addPage(p));
        const label = g.length === 1 ? `p${g[0] + 1}` : `p${g[0] + 1}-${g[g.length - 1] + 1}`;
        files.push({ name: `${base}-${label}.pdf`, bytes: await out.save() });
      }
      if (files.length === 1) download(files[0].bytes, files[0].name);
      else {
        const zip = new JSZip();
        files.forEach((f) => zip.file(f.name, f.bytes));
        download(await zip.generateAsync({ type: "blob" }), `${base}-split.zip`, "application/zip");
      }
      return `Created ${files.length} file${files.length > 1 ? "s" : ""}.`;
    });

  return (
    <div className="tool">
      <ToolHeader title="Split & extract" desc="Split a PDF into several files or extract the pages you need." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} size={pdf.size} onClear={clear} />
          <div className="seg wide">
            <button className={mode === "ranges" ? "active" : ""} onClick={() => setMode("ranges")}>By ranges</button>
            <button className={mode === "every" ? "active" : ""} onClick={() => setMode("every")}>Every N pages</button>
            <button className={mode === "single" ? "active" : ""} onClick={() => setMode("single")}>Single pages</button>
            <button className={mode === "extract" ? "active" : ""} onClick={() => setMode("extract")}>Extract to one file</button>
          </div>
          {(mode === "ranges" || mode === "extract") && (
            <Field label="Pages" hint={mode === "ranges" ? "Each comma-separated range becomes its own file, e.g. 1-3, 4-10, 11-" : "Pages to keep, in order, e.g. 1, 3, 5-8"}>
              <input value={ranges} onChange={(e) => setRanges(e.target.value)} placeholder={mode === "ranges" ? "1-3, 4-10, 11-" : "1, 3, 5-8"} />
            </Field>
          )}
          {mode === "every" && (
            <Field label="Pages per file">
              <input type="number" min={1} max={pdf.pageCount} value={every} onChange={(e) => setEvery(Math.max(1, +e.target.value || 1))} />
            </Field>
          )}
          <button className="btn primary big" disabled={busy} onClick={go}>Split PDF</button>
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
