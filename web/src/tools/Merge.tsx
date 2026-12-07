import { useState } from "react";
import { FileDrop, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { createPdf, download, formatBytes, loadPdfLib, readFile } from "../lib/util";

export default function Merge() {
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState<number | null>(null);
  const { status, run, busy } = useStatus();

  const merge = () =>
    run("Merging…", async () => {
      const out = await createPdf();
      for (const f of files) {
        const src = await loadPdfLib(await readFile(f));
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((p) => out.addPage(p));
      }
      download(await out.save(), "merged.pdf");
      return `Merged ${files.length} files into ${out.getPageCount()} pages.`;
    });

  const moveTo = (from: number, to: number) =>
    setFiles((fs) => {
      const c = [...fs];
      const [m] = c.splice(from, 1);
      c.splice(to, 0, m);
      return c;
    });

  return (
    <div className="tool">
      <ToolHeader title="Merge" desc="Combine PDFs in the order you choose. For page-level control use Organize pages." />
      <FileDrop multiple onFiles={(f) => setFiles((x) => [...x, ...f.filter((y) => /pdf$/i.test(y.name) || y.type === "application/pdf")])} compact={files.length > 0} />
      {files.length > 0 && (
        <ol className="file-list">
          {files.map((f, i) => (
            <li
              key={i + f.name}
              draggable
              onDragStart={() => setDrag(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => { if (drag !== null) moveTo(drag, i); setDrag(null); }}
            >
              <span className="grip" aria-hidden>⋮⋮</span>
              <span className="ellipsis">{f.name}</span>
              <span className="muted small">{formatBytes(f.size)}</span>
              <span className="grow" />
              <button className="icon-btn" disabled={i === 0} onClick={() => moveTo(i, i - 1)} aria-label="Move up">↑</button>
              <button className="icon-btn" disabled={i === files.length - 1} onClick={() => moveTo(i, i + 1)} aria-label="Move down">↓</button>
              <button className="icon-btn" onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))} aria-label="Remove">×</button>
            </li>
          ))}
        </ol>
      )}
      <div className="row">
        <button className="btn primary big" disabled={files.length < 2 || busy} onClick={merge}>Merge {files.length || ""} PDFs</button>
        {files.length > 0 && <button className="btn" onClick={() => setFiles([])}>Clear</button>}
      </div>
      <StatusBar status={status} />
    </div>
  );
}
