import { useEffect, useRef, useState } from "react";
import { Modal } from "../../components/ui";

/** Draw, type or upload a signature. The result is a transparent PNG data URL kept only in memory. */
export function SignatureModal(props: { onClose: () => void; onDone: (dataUrl: string, w: number, h: number) => void }) {
  const [mode, setMode] = useState<"draw" | "type" | "upload">("draw");
  const [typed, setTyped] = useState("");
  const [color, setColor] = useState("#1a2b6d");
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    if (mode !== "draw") return;
    const c = canvas.current!;
    c.width = 600 * 2;
    c.height = 200 * 2;
    const ctx = c.getContext("2d")!;
    ctx.scale(2, 2);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6;
    setHasInk(false);
  }, [mode]);

  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 600, ((e.clientY - r.top) / r.height) * 200] as const;
  };

  const finish = async () => {
    let src: HTMLCanvasElement;
    if (mode === "draw") {
      if (!hasInk) return;
      src = canvas.current!;
    } else if (mode === "type") {
      if (!typed.trim()) return;
      src = document.createElement("canvas");
      const ctx = src.getContext("2d")!;
      const font = `italic 96px "Segoe Script", "Brush Script MT", "Snell Roundhand", cursive`;
      ctx.font = font;
      const w = Math.ceil(ctx.measureText(typed).width) + 40;
      src.width = w;
      src.height = 150;
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textBaseline = "middle";
      ctx.fillText(typed, 20, 75);
    } else return;
    const trimmed = trimCanvas(src);
    props.onDone(trimmed.toDataURL("image/png"), trimmed.width, trimmed.height);
  };

  return (
    <Modal title="Add signature" onClose={props.onClose}>
      <div className="seg">
        {(["draw", "type", "upload"] as const).map((m) => (
          <button key={m} className={mode === m ? "active" : ""} onClick={() => setMode(m)}>
            {m[0].toUpperCase() + m.slice(1)}
          </button>
        ))}
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} title="Ink colour" disabled={mode === "upload"} />
      </div>
      {mode === "draw" && (
        <canvas
          ref={canvas}
          className="sig-pad"
          onPointerDown={(e) => {
            drawing.current = true;
            (e.target as Element).setPointerCapture(e.pointerId);
            const ctx = canvas.current!.getContext("2d")!;
            ctx.strokeStyle = color;
            const [x, y] = pos(e);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + 0.1, y + 0.1);
            ctx.stroke();
            setHasInk(true);
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            const ctx = canvas.current!.getContext("2d")!;
            const [x, y] = pos(e);
            ctx.lineTo(x, y);
            ctx.stroke();
          }}
          onPointerUp={() => (drawing.current = false)}
        />
      )}
      {mode === "type" && (
        <input className="sig-type" autoFocus placeholder="Type your name" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ color }} />
      )}
      {mode === "upload" && (
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const bmp = await createImageBitmap(f);
            const c = document.createElement("canvas");
            c.width = bmp.width;
            c.height = bmp.height;
            c.getContext("2d")!.drawImage(bmp, 0, 0);
            const t = trimCanvas(c);
            props.onDone(t.toDataURL("image/png"), t.width, t.height);
          }}
        />
      )}
      <p className="muted small">Signatures are kept only in this tab's memory and are never uploaded or saved.</p>
      <div className="row end">
        {mode === "draw" && (
          <button
            className="btn"
            onClick={() => {
              canvas.current!.getContext("2d")!.clearRect(0, 0, 600, 200);
              setHasInk(false);
            }}
          >
            Clear
          </button>
        )}
        <button className="btn primary" onClick={finish} disabled={mode === "upload"}>
          Place signature
        </button>
      </div>
    </Modal>
  );
}

/** Crop transparent / white margins. */
function trimCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = src.getContext("2d")!;
  const { width, height } = src;
  const data = ctx.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3];
      const white = data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245;
      if (a > 10 && !white) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return src;
  const pad = 4;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  const octx = out.getContext("2d")!;
  // make near-white pixels transparent (for uploaded photos of signatures)
  const img = ctx.getImageData(x0, y0, out.width, out.height);
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i] > 235 && img.data[i + 1] > 235 && img.data[i + 2] > 235) img.data[i + 3] = 0;
  }
  octx.putImageData(img, 0, 0);
  return out;
}
