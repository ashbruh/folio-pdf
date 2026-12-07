import { BlendMode, LineCapStyle, PDFName, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { removeTextInRegions } from "../../lib/contentText";
import { drawInDisplaySpace, isolateExistingContent } from "../../lib/geometry";
import { embedUnicodeFont, baselineFor, LINE_HEIGHT } from "../../lib/fonts";
import { renderPage, canvasToBlob, type PDFDocumentProxy } from "../../lib/pdfjs";
import { collectGarbage } from "../../lib/pdfclean";
import { dataUrlToBytes, hexToRgb, loadPdfLib, readFile } from "../../lib/util";
import { arrowHead, inkPath, type Annot, type CoverAnnot, type TextAnnot } from "./types";

const STD: Record<string, StandardFonts[]> = {
  // [regular, bold, italic, bold-italic]
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export interface ExportResult {
  bytes: Uint8Array;
  /** text replacements whose original glyphs were deleted from the file */
  replaced: number;
  /** replacements where no original text could be found to delete (covered with white instead) */
  coveredOnly: number;
}

export interface ExportOptions {
  /** Resolution for pages that contain redactions (they are rasterised so the hidden content is really gone). */
  redactDpi: number;
}

export async function exportEdited(bytes: Uint8Array, pdfjsDoc: PDFDocumentProxy, annots: Annot[], opts: ExportOptions): Promise<ExportResult> {
  const doc = await loadPdfLib(bytes);
  const pages = doc.getPages();
  const byPage = new Map<number, Annot[]>();
  for (const a of annots) {
    if (!byPage.has(a.page)) byPage.set(a.page, []);
    byPage.get(a.page)!.push(a);
  }

  // Resolve a font for every text box: the matching standard PDF font when the text can be
  // encoded with it, otherwise DejaVu Sans (full Unicode, embedded as a subset).
  const unicode: { regular?: PDFFont; bold?: PDFFont } = {};
  const std = new Map<string, PDFFont>();
  const textFont = new Map<string, PDFFont>();
  for (const a of annots) {
    if (a.kind !== "text") continue;
    let f: PDFFont | undefined;
    if (a.font) {
      const name = STD[a.font][(a.bold ? 1 : 0) + (a.italic ? 2 : 0)];
      if (!std.has(name)) std.set(name, await doc.embedFont(name));
      try {
        a.text.split("\n").forEach((l) => std.get(name)!.encodeText(l));
        f = std.get(name);
      } catch {
        /* character outside WinAnsi – fall back to DejaVu */
      }
    }
    if (!f) {
      if (a.bold) f = unicode.bold ??= await embedUnicodeFont(doc, true);
      else f = unicode.regular ??= await embedUnicodeFont(doc, false);
    }
    textFont.set(a.id, f);
  }
  let replaced = 0, coveredOnly = 0;

  const imageCache = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();

  // erase regions whose text was really deleted need no white cover
  const erased = new Set<string>();
  for (const [pageIndex, list] of byPage) {
    const page = pages[pageIndex];
    if (!page) continue;
    const redactions = list.filter((a) => a.kind === "redact");

    if (redactions.length) {
      // True redaction: rasterise the page with black boxes burned in, then replace
      // ALL original content, resources and annotations of that page with the image.
      const pjPage = await pdfjsDoc.getPage(pageIndex + 1);
      const scale = opts.redactDpi / 72;
      const canvas = await renderPage(pjPage, scale);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#000";
      for (const r of redactions) {
        if (r.kind !== "redact") continue;
        ctx.fillRect(Math.floor(r.x * scale), Math.floor(r.y * scale), Math.ceil(r.w * scale) + 1, Math.ceil(r.h * scale) + 1);
      }
      const jpeg = await readFile(await canvasToBlob(canvas, "image/jpeg", 0.92));
      canvas.width = canvas.height = 0;
      const img = await doc.embedJpg(jpeg);
      page.node.set(PDFName.of("Contents"), doc.context.obj([]));
      page.node.set(PDFName.of("Resources"), doc.context.obj({}));
      page.node.delete(PDFName.of("Annots"));
      page.node.delete(PDFName.of("StructParents"));
      drawInDisplaySpace(page, (W, H) => page.drawImage(img, { x: 0, y: 0, width: W, height: H }));
    } else {
      // Delete the original text under "edit text" regions and white-outs from the content stream.
      const zones = list.filter((a) => a.kind === "erase" || a.kind === "whiteout") as CoverAnnot[];
      if (zones.length) {
        const res = removeTextInRegions(doc, page, zones);
        zones.forEach((z, i) => {
          if (z.kind !== "erase") return;
          if (res.removedPerRegion[i] > 0) {
            if (!z.group) replaced++;
            erased.add(z.id);
          } else if (!z.group) coveredOnly++;
        });
      }
      isolateExistingContent(doc, page);
    }

    const ordered = list.filter((a) => a.kind !== "redact");
    for (const a of ordered) {
      if (a.kind === "image" && !imageCache.has(a.src)) {
        const b = dataUrlToBytes(a.src);
        imageCache.set(a.src, a.format === "png" ? await doc.embedPng(b) : await doc.embedJpg(b));
      }
    }

    drawInDisplaySpace(page, (_W, H) => {
      for (const a of ordered) {
        switch (a.kind) {
          case "rect":
            page.drawRectangle({
              x: a.x, y: H - a.y - a.h, width: a.w, height: a.h,
              borderColor: hexToRgb(a.stroke), borderWidth: a.strokeWidth, borderOpacity: a.opacity,
              color: a.fill ? hexToRgb(a.fill) : undefined, opacity: a.fill ? a.opacity : undefined,
            });
            break;
          case "ellipse":
            page.drawEllipse({
              x: a.x + a.w / 2, y: H - a.y - a.h / 2, xScale: a.w / 2, yScale: a.h / 2,
              borderColor: hexToRgb(a.stroke), borderWidth: a.strokeWidth, borderOpacity: a.opacity,
              color: a.fill ? hexToRgb(a.fill) : undefined, opacity: a.fill ? a.opacity : undefined,
            });
            break;
          case "highlight":
            page.drawRectangle({ x: a.x, y: H - a.y - a.h, width: a.w, height: a.h, color: hexToRgb(a.color), opacity: a.opacity, blendMode: BlendMode.Multiply });
            break;
          case "whiteout":
            page.drawRectangle({ x: a.x, y: H - a.y - a.h, width: a.w, height: a.h, color: rgb(1, 1, 1) });
            break;
          case "erase":
            // only needed when the text could not be removed (e.g. scanned page or redacted page)
            if (!erased.has(a.id)) page.drawRectangle({ x: a.x, y: H - a.y - a.h, width: a.w, height: a.h, color: rgb(1, 1, 1) });
            break;
          case "image":
            page.drawImage(imageCache.get(a.src)!, { x: a.x, y: H - a.y - a.h, width: a.w, height: a.h });
            break;
          case "line":
          case "arrow": {
            const common = { thickness: a.strokeWidth, color: hexToRgb(a.stroke), opacity: a.opacity, lineCap: LineCapStyle.Round };
            page.drawLine({ start: { x: a.x1, y: H - a.y1 }, end: { x: a.x2, y: H - a.y2 }, ...common });
            if (a.kind === "arrow") {
              for (const [hx, hy] of arrowHead(a)) page.drawLine({ start: { x: a.x2, y: H - a.y2 }, end: { x: hx, y: H - hy }, ...common });
            }
            break;
          }
          case "ink":
            if (a.points.length > 1) {
              page.drawSvgPath(inkPath(a.points), {
                x: 0, y: H, borderColor: hexToRgb(a.stroke), borderWidth: a.strokeWidth, borderOpacity: a.opacity, borderLineCap: LineCapStyle.Round,
              });
            }
            break;
          case "text": {
            const font = textFont.get(a.id)!;
            const base = baselineFor((a as TextAnnot).font);
            a.text.split("\n").forEach((line, i) => {
              if (!line) return;
              page.drawText(line, { x: a.x, y: H - (a.y + a.size * base + i * a.size * LINE_HEIGHT), size: a.size, font, color: hexToRgb(a.color) });
            });
            break;
          }
        }
      }
    });
  }
  // Drop objects orphaned by redaction so the removed content is not written out.
  collectGarbage(doc);
  return { bytes: await doc.save(), replaced, coveredOnly };
}
