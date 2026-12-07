export type ToolKind =
  | "select"
  | "text"
  | "edittext"
  | "highlight"
  | "underline"
  | "strike"
  | "rect"
  | "ellipse"
  | "line"
  | "arrow"
  | "ink"
  | "whiteout"
  | "redact"
  | "check"
  | "cross"
  | "date"
  | "place";

interface Base {
  id: string;
  page: number;
}
export interface RectBase extends Base {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface ShapeAnnot extends RectBase {
  kind: "rect" | "ellipse";
  stroke: string;
  fill: string | null;
  strokeWidth: number;
  opacity: number;
}
export interface HighlightAnnot extends RectBase {
  kind: "highlight";
  color: string;
  opacity: number;
}
export interface CoverAnnot extends RectBase {
  /** erase = invisible region whose underlying text is deleted (used by "edit existing text") */
  kind: "whiteout" | "redact" | "erase";
  /** id of the edited text this region was generated for (line reflow) */
  group?: string;
}
export interface ImageAnnot extends RectBase {
  kind: "image";
  src: string; // data URL (kept in memory only)
  format: "png" | "jpg";
}
export interface TextAnnot extends Base {
  kind: "text";
  x: number;
  y: number;
  text: string;
  size: number;
  color: string;
  bold: boolean;
  italic?: boolean;
  /** standard PDF font family; undefined = DejaVu Sans (full Unicode) */
  font?: "helvetica" | "times" | "courier";
  /** id of the edited text this box was generated for (line reflow) */
  group?: string;
  /** for replaced text: the rest of the original line, shifted when the new text is wider/narrower */
  reflow?: { origW: number; items: ReflowItem[] };
}

export interface ReflowItem {
  str: string;
  x: number;
  baseline: number;
  region: { x: number; y: number; w: number; h: number };
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  font?: "helvetica" | "times" | "courier";
}
export interface LineAnnot extends Base {
  kind: "line" | "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
  opacity: number;
}
export interface InkAnnot extends Base {
  kind: "ink";
  points: [number, number][];
  stroke: string;
  strokeWidth: number;
  opacity: number;
}
export type Annot = ShapeAnnot | HighlightAnnot | CoverAnnot | ImageAnnot | TextAnnot | LineAnnot | InkAnnot;

export interface Style {
  stroke: string;
  fill: string | null;
  strokeWidth: number;
  opacity: number;
  textColor: string;
  textSize: number;
  bold: boolean;
  highlight: string;
}

export const DEFAULT_STYLE: Style = {
  stroke: "#e5484d",
  fill: null,
  strokeWidth: 2,
  opacity: 1,
  textColor: "#111111",
  textSize: 14,
  bold: false,
  highlight: "#ffd43b",
};

export function isRectLike(a: Annot): a is ShapeAnnot | HighlightAnnot | CoverAnnot | ImageAnnot {
  return a.kind === "rect" || a.kind === "ellipse" || a.kind === "highlight" || a.kind === "whiteout" || a.kind === "redact" || a.kind === "erase" || a.kind === "image";
}

export function inkPath(points: [number, number][]) {
  if (!points.length) return "";
  return points.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(" ");
}

export function arrowHead(a: { x1: number; y1: number; x2: number; y2: number; strokeWidth: number }) {
  const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
  const len = Math.max(8, a.strokeWidth * 4);
  const spread = Math.PI / 7;
  return [
    [a.x2 - len * Math.cos(ang - spread), a.y2 - len * Math.sin(ang - spread)],
    [a.x2 - len * Math.cos(ang + spread), a.y2 - len * Math.sin(ang + spread)],
  ] as [number, number][];
}
