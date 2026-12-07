import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const BASE = import.meta.env.BASE_URL;

export { pdfjs };
export type PDFDocumentProxy = pdfjs.PDFDocumentProxy;
export type PDFPageProxy = pdfjs.PDFPageProxy;

/** Open a PDF with pdf.js. All assets are served locally – nothing is fetched from a CDN. */
export async function openPdf(bytes: Uint8Array, password?: string): Promise<pdfjs.PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js transfers the buffer to its worker; keep our copy intact
    password,
    cMapUrl: `${BASE}pdfjs/cmaps/`,
    standardFontDataUrl: `${BASE}pdfjs/standard_fonts/`,
    wasmUrl: `${BASE}pdfjs/wasm/`,
    iccUrl: `${BASE}pdfjs/iccs/`,
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (e: any) {
    if (e?.name === "PasswordException") {
      throw new Error("This PDF is password-protected. Use the Unlock tool first.");
    }
    throw new Error(`Could not open PDF: ${e?.message ?? e}`);
  }
}

/** Render a page into a canvas at the given scale. Returns the canvas. */
export async function renderPage(
  page: pdfjs.PDFPageProxy,
  scale: number,
  canvas: HTMLCanvasElement = document.createElement("canvas"),
  opts: { background?: string } = {},
): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const task = page.render({ canvas, viewport, background: opts.background ?? "white" });
  await task.promise;
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = "image/png", quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas export failed"))), type, quality),
  );
}

export interface TextBox {
  str: string;
  /** display-space (top-left origin, scale 1) */
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
  /** baseline y (display space) */
  baseline: number;
  /** Did pdf.js mark an end-of-line after this item */
  eol: boolean;
}

/** Extract text items with display-space boxes (scale 1, rotation applied). */
export async function getTextBoxes(page: pdfjs.PDFPageProxy): Promise<TextBox[]> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const out: TextBox[] = [];
  for (const item of content.items as any[]) {
    if (typeof item.str !== "string") continue;
    const tx = pdfjs.Util.transform(viewport.transform, item.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 10;
    const style = (content.styles as any)[item.fontName];
    const ascent = style?.ascent ? style.ascent : style?.descent ? 1 + style.descent : 0.8;
    // Horizontal width in display units: item.width is in text space scaled by font matrix already.
    const angle = Math.atan2(tx[1], tx[0]);
    const vertical = Math.abs(Math.sin(angle)) > 0.5;
    let w = item.width;
    let h = item.height || fontHeight;
    let x = tx[4];
    let y = tx[5] - fontHeight * ascent;
    if (vertical) {
      // Rough box for rotated text
      w = fontHeight;
      h = item.width;
      x = tx[4] - fontHeight;
      y = tx[5] - item.width;
    }
    out.push({ str: item.str, x, y, w: Math.abs(w), h: Math.abs(h) || fontHeight, fontSize: fontHeight, baseline: tx[5], eol: !!item.hasEOL });
  }
  return out;
}
