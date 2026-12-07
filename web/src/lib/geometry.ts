import type { PDFPage } from "pdf-lib";
import { concatTransformationMatrix, popGraphicsState, pushGraphicsState, PDFArray, PDFName, PDFDocument } from "pdf-lib";

export type Mat = [number, number, number, number, number, number];

/** Apply `inner` first, then `outer`. */
export function compose(o: Mat, i: Mat): Mat {
  return [
    o[0] * i[0] + o[2] * i[1],
    o[1] * i[0] + o[3] * i[1],
    o[0] * i[2] + o[2] * i[3],
    o[1] * i[2] + o[3] * i[3],
    o[0] * i[4] + o[2] * i[5] + o[4],
    o[1] * i[4] + o[3] * i[5] + o[5],
  ];
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function normRotation(deg: number) {
  return (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
}

/**
 * Same maths as pdf.js' PageViewport at scale 1: maps PDF user space -> display space
 * (top-left origin, y down, page rotation applied).
 */
export function pageViewport(page: PDFPage) {
  const box = page.getCropBox();
  const x1 = box.x, y1 = box.y, x2 = box.x + box.width, y2 = box.y + box.height;
  const rotation = normRotation(page.getRotation().angle);
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  let A: number, B: number, C: number, D: number;
  switch (rotation) {
    case 90: A = 0; B = 1; C = 1; D = 0; break;
    case 180: A = -1; B = 0; C = 0; D = 1; break;
    case 270: A = 0; B = -1; C = -1; D = 0; break;
    default: A = 1; B = 0; C = 0; D = -1;
  }
  let offX: number, offY: number, width: number, height: number;
  if (A === 0) {
    offX = Math.abs(cy - y1); offY = Math.abs(cx - x1);
    width = Math.abs(y2 - y1); height = Math.abs(x2 - x1);
  } else {
    offX = Math.abs(cx - x1); offY = Math.abs(cy - y1);
    width = Math.abs(x2 - x1); height = Math.abs(y2 - y1);
  }
  const transform: Mat = [A, B, C, D, offX - A * cx - C * cy, offY - B * cx - D * cy];
  return { width, height, rotation, transform };
}

/**
 * Wrap the page's existing content in q/Q so that any unbalanced graphics state
 * left by the original content cannot displace what we draw on top.
 */
export function isolateExistingContent(doc: PDFDocument, page: PDFPage) {
  const ctx = doc.context;
  const raw = page.node.get(PDFName.of("Contents"));
  if (!raw) return;
  const resolved = ctx.lookup(raw);
  const arr = ctx.obj([]) as PDFArray;
  arr.push(ctx.register(ctx.stream("q\n")));
  if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) arr.push(resolved.get(i));
  } else {
    arr.push(raw);
  }
  arr.push(ctx.register(ctx.stream("\nQ\n")));
  page.node.set(PDFName.of("Contents"), arr);
}

/**
 * Run `draw` in "display space": origin bottom-left of the page *as displayed*
 * (rotation applied), y up, 1 unit = 1pt. Width/height are the displayed size.
 * This lets every tool draw upright content regardless of /Rotate or CropBox offsets.
 */
export function drawInDisplaySpace(page: PDFPage, draw: (W: number, H: number) => void) {
  const vp = pageViewport(page);
  const flip: Mat = [1, 0, 0, -1, 0, vp.height];
  const m = invert(compose(flip, vp.transform));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
  draw(vp.width, vp.height);
  page.pushOperators(popGraphicsState());
}
