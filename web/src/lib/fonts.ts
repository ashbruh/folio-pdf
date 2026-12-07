import fontkit from "@pdf-lib/fontkit";
import { Encodings, Font as StdFont } from "@pdf-lib/standard-fonts";
import type { PDFDocument, PDFFont } from "pdf-lib";

const cache = new Map<string, Promise<Uint8Array>>();

function fetchFont(file: string) {
  if (!cache.has(file)) {
    cache.set(
      file,
      fetch(`${import.meta.env.BASE_URL}fonts/${file}`).then(async (r) => {
        if (!r.ok) throw new Error("Font failed to load");
        return new Uint8Array(await r.arrayBuffer());
      }),
    );
  }
  return cache.get(file)!;
}

/** Embed DejaVu Sans (broad Unicode coverage), subset to the glyphs used. */
export async function embedUnicodeFont(doc: PDFDocument, bold = false): Promise<PDFFont> {
  doc.registerFontkit(fontkit);
  const bytes = await fetchFont(bold ? "DejaVuSans-Bold.ttf" : "DejaVuSans.ttf");
  return doc.embedFont(bytes, { subset: true });
}

/** Baseline offset (fraction of font size) of the first line in a CSS box with line-height 1.2. */
export const BASELINE = 0.946;
export const LINE_HEIGHT = 1.2;

export type Family = "helvetica" | "times" | "courier" | undefined;
/** First-line baseline for each family (CSS line-height 1.2, metric-compatible system fonts). */
export function baselineFor(f: Family) {
  return f === "helvetica" ? 0.9465 : f === "times" ? 0.9375 : f === "courier" ? 0.8665 : BASELINE;
}
export function cssFamily(f: Family) {
  return f === "helvetica"
    ? 'Helvetica, Arial, "Liberation Sans", "Nimbus Sans", sans-serif'
    : f === "times"
      ? '"Times New Roman", Times, "Liberation Serif", "Nimbus Roman", serif'
      : f === "courier"
        ? '"Courier New", Courier, "Liberation Mono", "Nimbus Mono PS", monospace'
        : "FolioSans, sans-serif";
}

const STD_NAMES: Record<string, string[]> = {
  helvetica: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
  times: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  courier: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
};
const stdFonts = new Map<string, StdFont>();
let measureCtx: CanvasRenderingContext2D | null = null;

/** Width of a single line of text as it will be written into the PDF. */
export function measureLine(text: string, family: Family, bold: boolean, italic: boolean, size: number): number {
  if (family) {
    const name = STD_NAMES[family][(bold ? 1 : 0) + (italic ? 2 : 0)];
    if (!stdFonts.has(name)) stdFonts.set(name, StdFont.load(name as any));
    const f = stdFonts.get(name)!;
    try {
      let w = 0;
      for (const ch of text) {
        const g = Encodings.WinAnsi.encodeUnicodeCodePoint(ch.codePointAt(0)!);
        w += (f.getWidthOfGlyph(g.name) ?? 500) as number;
      }
      return (w / 1000) * size;
    } catch {
      /* not WinAnsi: output falls back to DejaVu */
    }
  }
  measureCtx ??= document.createElement("canvas").getContext("2d");
  measureCtx!.font = `${italic ? "italic " : ""}${bold ? 700 : 400} ${size}px FolioSans, sans-serif`;
  return measureCtx!.measureText(text).width;
}

export function measureText(text: string, family: Family, bold: boolean, italic: boolean, size: number) {
  return Math.max(0, ...text.split("\n").map((l) => measureLine(l, family, bold, italic, size)));
}
