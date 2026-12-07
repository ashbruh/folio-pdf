import { useEffect, useState } from "react";
import { FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { createPdf, download, imageToEmbeddable } from "../lib/util";

const SIZES: Record<string, [number, number] | null> = { fit: null, a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008] };

export default function ImagesToPdf() {
  const [imgs, setImgs] = useState<{ file: File; url: string }[]>([]);
  const [size, setSize] = useState("a4");
  const [orient, setOrient] = useState<"auto" | "portrait" | "landscape">("auto");
  const [margin, setMargin] = useState(24);
  const { status, run, busy } = useStatus();
  useEffect(() => () => imgs.forEach((i) => URL.revokeObjectURL(i.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const build = () =>
    run("Creating PDF…", async () => {
      const doc = await createPdf();
      for (const { file } of imgs) {
        const img = await imageToEmbeddable(file);
        const emb = img.kind === "png" ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);
        const base = SIZES[size];
        if (!base) {
          const p = doc.addPage([img.width * 0.75 + margin * 2, img.height * 0.75 + margin * 2]);
          p.drawImage(emb, { x: margin, y: margin, width: img.width * 0.75, height: img.height * 0.75 });
          continue;
        }
        const land = orient === "landscape" || (orient === "auto" && img.width > img.height);
        const [W, H] = land ? [base[1], base[0]] : base;
        const p = doc.addPage([W, H]);
        const s = Math.min((W - margin * 2) / img.width, (H - margin * 2) / img.height);
        const w = img.width * s, h = img.height * s;
        p.drawImage(emb, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
      }
      download(await doc.save(), "images.pdf");
      return `Created a ${imgs.length}-page PDF.`;
    });

  return (
    <div className="tool">
      <ToolHeader title="Images → PDF" desc="JPG, PNG, WebP, GIF, BMP, AVIF — anything your browser can display." />
      <FileDrop multiple accept="image/*" compact={imgs.length > 0} label="Drop images here or click to choose" onFiles={(fs) => setImgs((x) => [...x, ...fs.filter((f) => f.type.startsWith("image/")).map((file) => ({ file, url: URL.createObjectURL(file) }))])} />
      {imgs.length > 0 && (
        <>
          <div className="img-grid">
            {imgs.map((im, i) => (
              <div key={im.url} className="img-card">
                <img src={im.url} alt="" />
                <div className="row tight">
                  <button className="icon-btn" disabled={!i} onClick={() => setImgs((x) => { const c = [...x]; [c[i - 1], c[i]] = [c[i], c[i - 1]]; return c; })}>←</button>
                  <span className="small">{i + 1}</span>
                  <button className="icon-btn" disabled={i === imgs.length - 1} onClick={() => setImgs((x) => { const c = [...x]; [c[i + 1], c[i]] = [c[i], c[i + 1]]; return c; })}>→</button>
                  <button className="icon-btn" onClick={() => { URL.revokeObjectURL(im.url); setImgs((x) => x.filter((_, j) => j !== i)); }}>×</button>
                </div>
              </div>
            ))}
          </div>
          <div className="options">
            <Field label="Page size">
              <select value={size} onChange={(e) => setSize(e.target.value)}>
                <option value="fit">Same as image</option>
                <option value="a4">A4</option>
                <option value="letter">US Letter</option>
                <option value="legal">US Legal</option>
              </select>
            </Field>
            {size !== "fit" && (
              <Field label="Orientation">
                <select value={orient} onChange={(e) => setOrient(e.target.value as any)}>
                  <option value="auto">Automatic</option>
                  <option value="portrait">Portrait</option>
                  <option value="landscape">Landscape</option>
                </select>
              </Field>
            )}
            <Field label="Margin (pt)">
              <input type="number" min={0} max={144} value={margin} onChange={(e) => setMargin(Math.max(0, +e.target.value || 0))} />
            </Field>
          </div>
          <button className="btn primary big" disabled={busy} onClick={build}>Create PDF</button>
        </>
      )}
      <StatusBar status={status} />
    </div>
  );
}
