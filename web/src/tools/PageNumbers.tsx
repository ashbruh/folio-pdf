import { useState } from "react";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { embedUnicodeFont } from "../lib/fonts";
import { drawInDisplaySpace, isolateExistingContent } from "../lib/geometry";
import { usePdf } from "../lib/usePdf";
import { download, hexToRgb, loadPdfLib, outName, parseRanges } from "../lib/util";

type Pos = "tl" | "tc" | "tr" | "bl" | "bc" | "br";

export default function PageNumbers() {
  const { pdf, load, clear, error } = usePdf();
  const [mode, setMode] = useState<"numbers" | "bates">("numbers");
  const [template, setTemplate] = useState("Page {n} of {total}");
  const [start, setStart] = useState(1);
  const [prefix, setPrefix] = useState("ABC");
  const [digits, setDigits] = useState(6);
  const [suffix, setSuffix] = useState("");
  const [pos, setPos] = useState<Pos>("bc");
  const [size, setSize] = useState(10);
  const [margin, setMargin] = useState(28);
  const [color, setColor] = useState("#333333");
  const [range, setRange] = useState("");
  const [box, setBox] = useState(false);
  const { status, run, busy } = useStatus();

  const label = (i: number, total: number) =>
    mode === "bates" ? `${prefix}${String(start + i).padStart(digits, "0")}${suffix}` : template.replace(/\{n\}/g, String(start + i)).replace(/\{total\}/g, String(total + start - 1));

  const go = () =>
    run("Numbering…", async () => {
      const doc = await loadPdfLib(pdf!.bytes);
      const font = await embedUnicodeFont(doc, mode === "bates");
      const pages = doc.getPages();
      const list = range.trim() ? parseRanges(range, pages.length) : pages.map((_, i) => i);
      const col = hexToRgb(color);
      list.forEach((pi, n) => {
        const page = pages[pi];
        const text = label(n, list.length);
        const w = font.widthOfTextAtSize(text, size);
        isolateExistingContent(doc, page);
        drawInDisplaySpace(page, (W, H) => {
          const x = pos[1] === "l" ? margin : pos[1] === "c" ? (W - w) / 2 : W - margin - w;
          const y = pos[0] === "t" ? H - margin - size * 0.75 : margin;
          if (box) page.drawRectangle({ x: x - 4, y: y - size * 0.3, width: w + 8, height: size * 1.3, color: hexToRgb("#ffffff"), borderColor: col, borderWidth: 0.6 });
          page.drawText(text, { x, y, size, font, color: col });
        });
      });
      download(await doc.save(), outName(pdf!.name, mode === "bates" ? "bates" : "numbered"));
      return `Numbered ${list.length} pages.`;
    });

  return (
    <div className="tool">
      <ToolHeader title="Page numbers & Bates" desc="Add page numbers, or sequential Bates numbers for legal productions." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} onClear={clear} />
          <div className="seg">
            <button className={mode === "numbers" ? "active" : ""} onClick={() => setMode("numbers")}>Page numbers</button>
            <button className={mode === "bates" ? "active" : ""} onClick={() => setMode("bates")}>Bates numbering</button>
          </div>
          <div className="options">
            {mode === "numbers" ? (
              <Field label="Format" hint="{n} = number, {total} = last number">
                <input list="num-templates" value={template} onChange={(e) => setTemplate(e.target.value)} />
                <datalist id="num-templates">
                  <option value="{n}" />
                  <option value="Page {n}" />
                  <option value="Page {n} of {total}" />
                  <option value="{n} / {total}" />
                  <option value="- {n} -" />
                </datalist>
              </Field>
            ) : (
              <>
                <Field label="Prefix"><input value={prefix} onChange={(e) => setPrefix(e.target.value)} /></Field>
                <Field label="Digits"><input type="number" min={1} max={12} value={digits} onChange={(e) => setDigits(Math.max(1, +e.target.value || 1))} /></Field>
                <Field label="Suffix"><input value={suffix} onChange={(e) => setSuffix(e.target.value)} /></Field>
              </>
            )}
            <Field label="Start at"><input type="number" min={0} value={start} onChange={(e) => setStart(Math.max(0, +e.target.value || 0))} /></Field>
            <Field label="Position">
              <select value={pos} onChange={(e) => setPos(e.target.value as Pos)}>
                <option value="tl">Top left</option>
                <option value="tc">Top center</option>
                <option value="tr">Top right</option>
                <option value="bl">Bottom left</option>
                <option value="bc">Bottom center</option>
                <option value="br">Bottom right</option>
              </select>
            </Field>
            <Field label="Size"><input type="number" min={5} max={48} value={size} onChange={(e) => setSize(+e.target.value || 10)} /></Field>
            <Field label="Margin (pt)"><input type="number" min={0} max={144} value={margin} onChange={(e) => setMargin(+e.target.value || 0)} /></Field>
            <Field label="Colour"><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></Field>
            <Field label="Pages" hint="Empty = all, e.g. 2- skips the cover"><input value={range} onChange={(e) => setRange(e.target.value)} placeholder="all" /></Field>
            <label className="check"><input type="checkbox" checked={box} onChange={(e) => setBox(e.target.checked)} /> White box behind</label>
          </div>
          <p className="muted">Preview: <code>{label(0, range.trim() ? 1 : pdf.pageCount)}</code> … <code>{label(pdf.pageCount - 1, pdf.pageCount)}</code></p>
          <button className="btn primary big" disabled={busy} onClick={go}>Apply</button>
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
