import { PDFArray, PDFDict, PDFName, PDFRef, PDFStream, type PDFDocument, type PDFObject } from "pdf-lib";

/**
 * Remove every indirect object that is no longer reachable from the trailer.
 * pdf-lib rewrites *all* objects it parsed, so without this, data we "removed"
 * (redacted page content, stripped metadata…) would still be present in the file.
 */
export function collectGarbage(doc: PDFDocument): number {
  const ctx = doc.context;
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const t = ctx.trailerInfo;
  for (const root of [t.Root, t.Info, t.Encrypt]) if (root) stack.push(root as PDFObject);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const k = o.toString();
      if (seen.has(k)) continue;
      seen.add(k);
      const v = ctx.lookup(o);
      if (v) stack.push(v);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.toString())) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}

export interface Inspection {
  info: Record<string, string>;
  hasXmp: boolean;
  javascript: number;
  embeddedFiles: number;
  annotations: number;
  links: number;
  widgets: number;
  hasForm: boolean;
  hasId: boolean;
  pieceInfo: number;
}

const DANGEROUS_ACTIONS = new Set(["JavaScript", "Launch", "SubmitForm", "ImportData", "Rendition", "Sound", "Movie", "GoToE"]);

function actionType(d: PDFDict): string | null {
  const s = d.get(PDFName.of("S"));
  return s instanceof PDFName ? s.decodeText() : null;
}

export function inspect(doc: PDFDocument): Inspection {
  const ctx = doc.context;
  const info: Record<string, string> = {};
  const fields: [string, () => string | Date | undefined][] = [
    ["Title", () => doc.getTitle()],
    ["Author", () => doc.getAuthor()],
    ["Subject", () => doc.getSubject()],
    ["Keywords", () => doc.getKeywords()],
    ["Creator", () => doc.getCreator()],
    ["Producer", () => doc.getProducer()],
    ["Created", () => doc.getCreationDate()],
    ["Modified", () => doc.getModificationDate()],
  ];
  if (ctx.trailerInfo.Info) {
    for (const [k, f] of fields) {
      try {
        const v = f();
        if (v) info[k] = v instanceof Date ? v.toLocaleString() : String(v);
      } catch {}
    }
  }
  let javascript = 0, embeddedFiles = 0, annotations = 0, links = 0, widgets = 0, pieceInfo = 0;
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const d = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (!d) continue;
    const type = d.get(PDFName.of("Type"));
    const sub = d.get(PDFName.of("Subtype"));
    if (d.has(PDFName.of("JS")) || (actionType(d) && DANGEROUS_ACTIONS.has(actionType(d)!))) javascript++;
    if (d.has(PDFName.of("EF"))) embeddedFiles++;
    if (sub === PDFName.of("Link")) links++;
    else if (sub === PDFName.of("Widget")) widgets++;
    else if (type === PDFName.of("Annot") || (sub instanceof PDFName && d.has(PDFName.of("Rect")) && !(obj instanceof PDFStream))) {
      if (sub instanceof PDFName && sub.decodeText() !== "Form" && sub.decodeText() !== "Image") annotations++;
    }
    if (d.has(PDFName.of("PieceInfo"))) pieceInfo++;
  }
  return {
    info,
    hasXmp: doc.catalog.has(PDFName.of("Metadata")),
    javascript,
    embeddedFiles,
    annotations,
    links,
    widgets,
    hasForm: doc.catalog.has(PDFName.of("AcroForm")),
    hasId: !!ctx.trailerInfo.ID,
    pieceInfo,
  };
}

export interface SanitizeOptions {
  info: boolean;
  xmp: boolean;
  javascript: boolean;
  attachments: boolean;
  comments: boolean;
  links: boolean;
  flattenForms: boolean;
  privateData: boolean;
  documentId: boolean;
}

export function sanitize(doc: PDFDocument, o: SanitizeOptions) {
  const ctx = doc.context;
  const cat = doc.catalog;
  if (o.flattenForms) {
    try {
      doc.getForm().flatten();
    } catch {}
  }
  if (o.info) ctx.trailerInfo.Info = undefined;
  if (o.documentId) ctx.trailerInfo.ID = undefined;
  if (o.xmp) cat.delete(PDFName.of("Metadata"));
  const names = cat.lookupMaybe(PDFName.of("Names"), PDFDict);
  if (o.javascript) {
    cat.delete(PDFName.of("OpenAction"));
    cat.delete(PDFName.of("AA"));
    names?.delete(PDFName.of("JavaScript"));
    const acro = cat.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    acro?.delete(PDFName.of("XFA"));
  }
  if (o.attachments) {
    names?.delete(PDFName.of("EmbeddedFiles"));
    cat.delete(PDFName.of("AF"));
  }
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    const d = obj instanceof PDFStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (!d) continue;
    if (o.xmp) d.delete(PDFName.of("Metadata"));
    if (o.privateData) {
      d.delete(PDFName.of("PieceInfo"));
      d.delete(PDFName.of("Thumb"));
    }
    if (o.javascript) {
      d.delete(PDFName.of("AA"));
      d.delete(PDFName.of("JS"));
      const a = d.lookupMaybe(PDFName.of("A"), PDFDict);
      if (a && DANGEROUS_ACTIONS.has(actionType(a) ?? "")) d.delete(PDFName.of("A"));
      if (o.javascript && actionType(d) && DANGEROUS_ACTIONS.has(actionType(d)!)) {
        d.delete(PDFName.of("JS"));
        d.delete(PDFName.of("F"));
        d.set(PDFName.of("S"), PDFName.of("Named"));
        d.set(PDFName.of("N"), PDFName.of("FirstPage"));
      }
    }
    if (o.attachments) d.delete(PDFName.of("AF"));
  }
  if (o.comments || o.links || o.attachments) {
    for (const page of doc.getPages()) {
      const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      if (!annots) continue;
      const keep = ctx.obj([]) as PDFArray;
      for (let i = 0; i < annots.size(); i++) {
        const raw = annots.get(i);
        const a = ctx.lookup(raw);
        if (!(a instanceof PDFDict)) continue;
        const sub = a.get(PDFName.of("Subtype"));
        const subName = sub instanceof PDFName ? sub.decodeText() : "";
        if (subName === "Widget") keep.push(raw);
        else if (subName === "Link") !o.links && keep.push(raw);
        else if (subName === "FileAttachment") !o.attachments && !o.comments && keep.push(raw);
        else !o.comments && keep.push(raw);
      }
      if (keep.size()) page.node.set(PDFName.of("Annots"), keep);
      else page.node.delete(PDFName.of("Annots"));
    }
  }
  collectGarbage(doc);
}
