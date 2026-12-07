import { useState } from "react";
import { degrees } from "pdf-lib";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { embedUnicodeFont } from "../lib/fonts";
import { drawInDisplaySpace, isolateExistingContent } from "../lib/geometry";
import { usePdf } from "../lib/usePdf";
import { download, hexToRgb, loadPdfLib, outName, parseRanges } from "../lib/util";

export default function Watermark() {
  const { pdf, load, clear, error } = usePdf();
  const [text, setText] = useState("CONFIDENTIAL");
  const [size, setSize] = useState(64);
  const [color, setColor] = useState("#d1242f");
  const [opacity, setOpacity] = useState(0.18);
  const [angle, setAngle] = useState(45);
  const [layout, setLayout] = useState<"center" | "tile" | "top" | "bottom">("center");
  const [range, setRange] = useState("");
  const [bold, setBold] = useState(true);
  const { status, run, busy } = useStatus();

  const go = () =>
    run("Stamping…", async () => {
      const doc = await loadPdfLib(pdf!.bytes);
      const font = await embedUnicodeFont(doc, bold);
      const pages = doc.getPages();
      const idx = range.trim() ? new Set(parseRanges(range, pages.length)) : null;
      const col = hexToRgb(color);
      const tw = font.widthOfTextAtSize(text, size);
      const th = size * 0.72;
      pages.forEach((page, i) => {
        if (idx && !idx.has(i)) return;
        isolateExistingContent(doc, page);
        drawInDisplaySpace(page, (W, H) => {
          const stamp = (cx: number, cy: number, rot: number) => {
            const r = (rot * Math.PI) / 180;
            const x = cx - (tw / 2) * Math.cos(r) + (th / 2) * Math.sin(r);
            const y = cy - (tw / 2) * Math.sin(r) - (th / 2) * Math.cos(r);
            page.drawText(text, { x, y, size, font, color: col, opacity, rotate: degrees(rot) });
          };
          if (layout === "center") stamp(W / 2, H / 2, angle);
          else if (layout === "top") stamp(W / 2, H - size, 0);
          else if (layout === "bottom") stamp(W / 2, size * 0.8, 0);
          else {
            const stepX = tw * 0.9 + size * 2, stepY = size * 4;
            for (let y = -H; y < H * 2; y += stepY) for (let x = -W; x < W * 2; x += stepX) stamp(x + ((y / stepY) % 2) * stepX * 0.5, y, angle);
          }
        });
      });
      download(await doc.save(), outName(pdf!.name, "watermarked"));
      return "Watermark added.";
    });

  return (
    <div className="tool">
      <ToolHeader title="Watermark" desc="Stamp text across pages (Unicode supported)." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} onClear={clear} />
          <div className="options">
            <Field label="Text"><input value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="Layout">
              <select value={layout} onChange={(e) => setLayout(e.target.value as any)}>
                <option value="center">Centered</option>
                <option value="tile">Tiled</option>
                <option value="top">Top banner</option>
                <option value="bottom">Bottom banner</option>
              </select>
            </Field>
            <Field label="Size"><input type="number" min={6} max={300} value={size} onChange={(e) => setSize(+e.target.value || 12)} /></Field>
            <Field label="Angle"><input type="number" min={-180} max={180} value={angle} onChange={(e) => setAngle(+e.target.value || 0)} disabled={layout === "top" || layout === "bottom"} /></Field>
            <Field label="Colour"><input type="color" value={color} onChange={(e) => setColor(e.target.value)} /></Field>
            <Field label={`Opacity ${Math.round(opacity * 100)}%`}><input type="range" min={0.05} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(+e.target.value)} /></Field>
            <Field label="Pages" hint="Empty = all"><input value={range} onChange={(e) => setRange(e.target.value)} placeholder="e.g. 1-3, 5" /></Field>
            <label className="check"><input type="checkbox" checked={bold} onChange={(e) => setBold(e.target.checked)} /> Bold</label>
          </div>
          <div className="wm-preview">
            <div style={{ color, opacity, fontSize: size / 3, fontWeight: bold ? 700 : 400, transform: layout === "center" || layout === "tile" ? `rotate(${-angle}deg)` : undefined, alignSelf: layout === "top" ? "flex-start" : layout === "bottom" ? "flex-end" : "center" }}>{text}</div>
          </div>
          <button className="btn primary big" disabled={busy || !text.trim()} onClick={go}>Apply watermark</button>
          <StatusBar status={status} />
          <p className="muted small">A watermark is a visible overlay; it does not prevent copying. Combine with Protect for permissions.</p>
        </>
      )}
    </div>
  );
}
