import { useState } from "react";
import { FileChip, FileDrop, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { getTextBoxes } from "../lib/pdfjs";
import { usePdf } from "../lib/usePdf";
import { download, stripExt } from "../lib/util";

export default function ExtractText() {
  const { pdf, load, clear, error } = usePdf();
  const [text, setText] = useState("");
  const [markers, setMarkers] = useState(true);
  const { status, run, busy, setStatus } = useStatus();

  const go = () =>
    run("Extracting…", async () => {
      const parts: string[] = [];
      for (let i = 1; i <= pdf!.pageCount; i++) {
        setStatus({ kind: "busy", msg: `Page ${i}/${pdf!.pageCount}…` });
        const boxes = await getTextBoxes(await pdf!.doc.getPage(i));
        let s = "";
        let lastBottom: number | null = null;
        for (const b of boxes) {
          if (lastBottom !== null && b.y > lastBottom + b.h * 0.2 && !s.endsWith("\n")) s += "\n";
          s += b.str;
          if (b.eol) s += "\n";
          lastBottom = b.y + b.h;
        }
        parts.push((markers ? `--- Page ${i} ---\n` : "") + s.replace(/[ \t]+\n/g, "\n").trim());
      }
      const out = parts.join("\n\n");
      setText(out);
      return out.trim().replace(/--- Page \d+ ---/g, "").trim() ? `Extracted ${out.length.toLocaleString()} characters.` : "No text found — this may be a scanned document. Try OCR.";
    });

  return (
    <div className="tool">
      <ToolHeader title="Extract text" desc="Get the plain text out of a PDF." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => { setText(""); load(f[0]); }} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} onClear={() => { clear(); setText(""); }} />
          <div className="row">
            <label className="check"><input type="checkbox" checked={markers} onChange={(e) => setMarkers(e.target.checked)} /> Page markers</label>
            <button className="btn primary" disabled={busy} onClick={go}>Extract</button>
            {text && (
              <>
                <button className="btn" onClick={() => navigator.clipboard.writeText(text)}>Copy</button>
                <button className="btn" onClick={() => download(new Blob([text], { type: "text/plain;charset=utf-8" }), `${stripExt(pdf.name)}.txt`)}>Download .txt</button>
              </>
            )}
          </div>
          <StatusBar status={status} />
          {text && <textarea className="text-out" readOnly value={text} />}
        </>
      )}
    </div>
  );
}
