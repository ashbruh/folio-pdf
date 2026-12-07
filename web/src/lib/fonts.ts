import fontkit from "@pdf-lib/fontkit";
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
