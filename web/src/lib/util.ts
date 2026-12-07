import { PDFDocument, rgb } from "pdf-lib";

export async function readFile(file: File | Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

export function download(data: Uint8Array | Blob, filename: string, mime = "application/pdf") {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function stripExt(name: string) {
  return name.replace(/\.[^.]+$/, "");
}

export function outName(name: string, suffix: string, ext = "pdf") {
  return `${stripExt(name)}-${suffix}.${ext}`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Parse "1-3, 5, 8-" into 0-based page indices (in order, may contain duplicates if user repeats). */
export function parseRanges(spec: string, total: number): number[] {
  const out: number[] = [];
  const s = spec.trim();
  if (!s) return out;
  for (const part of s.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? parseInt(m[1], 10) : 1;
      const b = m[2] ? parseInt(m[2], 10) : total;
      if (a < 1 || b < 1 || a > total || b > total) throw new Error(`Range "${part}" is outside 1–${total}`);
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) out.push(i - 1);
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10);
      if (n < 1 || n > total) throw new Error(`Page ${n} is outside 1–${total}`);
      out.push(n - 1);
    } else {
      throw new Error(`Cannot understand "${part}"`);
    }
  }
  return out;
}

/** Load with pdf-lib without touching metadata (no "Producer: pdf-lib" fingerprint). */
export async function loadPdfLib(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e: any) {
    if (/encrypted/i.test(String(e?.message))) {
      throw new Error("This PDF is encrypted. Use the Unlock tool first, then try again.");
    }
    throw new Error(`Could not read PDF: ${e?.message ?? e}`);
  }
}

export function createPdf() {
  return PDFDocument.create({ updateMetadata: false });
}

export function hexToRgb(hex: string) {
  const h = hex.replace("#", "");
  const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
  return rgb(parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255);
}

export function uid() {
  return Math.random().toString(36).slice(2, 10);
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Convert any browser-decodable image into PNG or JPEG bytes pdf-lib can embed. */
export async function imageToEmbeddable(file: Blob): Promise<{ bytes: Uint8Array; kind: "png" | "jpg"; width: number; height: number }> {
  const type = file.type;
  const bmp = await createImageBitmap(file);
  const width = bmp.width, height = bmp.height;
  if (type === "image/jpeg" || type === "image/png") {
    bmp.close();
    return { bytes: await readFile(file), kind: type === "image/png" ? "png" : "jpg", width, height };
  }
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Image conversion failed"))), "image/png"));
  return { bytes: await readFile(blob), kind: "png", width, height };
}
