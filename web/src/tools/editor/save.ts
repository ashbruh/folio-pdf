import { BlendMode, LineCapStyle, PDFName, rgb, type PDFFont } from "pdf-lib";
import { drawInDisplaySpace, isolateExistingContent } from "../../lib/geometry";
import { embedUnicodeFont, BASELINE, LINE_HEIGHT } from "../../lib/fonts";
import { renderPage, canvasToBlob, type PDFDocumentProxy } from "../../lib/pdfjs";
import { collectGarbage } from "../../lib/pdfclean";
import { dataUrlToBytes, hexToRgb, loadPdfLib, readFile } from "../../lib/util";
import { arrowHead, inkPath, type Annot } from "./types";

export interface ExportOptions {
  /** Resolution for pages that contain redactions (they are rasterised so the hidden content is really gone). */
  redactDpi: number;
}

export async function exportEdited(bytes: Uint8Array, pdfjsDoc: PDFDocumentProxy, annots: Annot[], opts: ExportOptions): Promise<Uint8Array> {
  const doc = await loadPdfLib(bytes);
  const pages = doc.getPages();
  const byPage = new Map<number, Annot[]>();
  for (const a of annots) {
    if (!byPage.has(a.page)) byPage.set(a.page, []);
    byPage.get(a.page)!.push(a);
  }

  const fonts: { regular?: PDFFont; bold?: PDFFont } = {};
  const needsText = annots.some((a) => a.kind === "text");
  if (needsText) {
    if (annots.some((a) => a.kind === "text" && !a.bold)) fonts.regular = await embedUnicodeFont(doc, false);
    if (annots.some((a) => a.kind === "text" && a.bold)) fonts.bold = await embedUnicodeFont(doc, true);
  }

  const imageCache = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();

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
            const font = a.bold ? fonts.bold! : fonts.regular!;
            a.text.split("\n").forEach((line, i) => {
              if (!line) return;
              page.drawText(line, { x: a.x, y: H - (a.y + a.size * BASELINE + i * a.size * LINE_HEIGHT), size: a.size, font, color: hexToRgb(a.color) });
            });
            break;
          }
        }
      }
    });
  }
  // Drop objects orphaned by redaction so the removed content is not written out.
  collectGarbage(doc);
  return doc.save();
}
