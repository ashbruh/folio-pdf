import { useEffect, useState } from "react";
import { PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField, type PDFDocument } from "pdf-lib";
import { FileChip, FileDrop, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { embedUnicodeFont } from "../lib/fonts";
import { usePdf } from "../lib/usePdf";
import { download, loadPdfLib, outName } from "../lib/util";

type FieldInfo =
  | { name: string; kind: "text"; value: string; multiline: boolean; readOnly: boolean; maxLength?: number }
  | { name: string; kind: "check"; value: boolean; readOnly: boolean }
  | { name: string; kind: "choice"; value: string[]; options: string[]; multi: boolean; editable: boolean; readOnly: boolean }
  | { name: string; kind: "radio"; value: string; options: string[]; readOnly: boolean };

export default function Forms() {
  const { pdf, load, clear, error } = usePdf();
  const [fields, setFields] = useState<FieldInfo[] | null>(null);
  const [flatten, setFlatten] = useState(false);
  const [xfa, setXfa] = useState(false);
  const { status, run, busy, setStatus } = useStatus();

  useEffect(() => {
    if (!pdf) return setFields(null);
    (async () => {
      try {
        const doc = await loadPdfLib(pdf.bytes);
        const form = doc.getForm();
        setXfa(form.hasXFA());
        const out: FieldInfo[] = [];
        for (const f of form.getFields()) {
          const name = f.getName();
          const ro = f.isReadOnly();
          if (f instanceof PDFTextField) out.push({ name, kind: "text", value: f.getText() ?? "", multiline: f.isMultiline(), readOnly: ro, maxLength: f.getMaxLength() });
          else if (f instanceof PDFCheckBox) out.push({ name, kind: "check", value: f.isChecked(), readOnly: ro });
          else if (f instanceof PDFDropdown) out.push({ name, kind: "choice", value: f.getSelected(), options: f.getOptions(), multi: f.isMultiselect(), editable: f.isEditable(), readOnly: ro });
          else if (f instanceof PDFOptionList) out.push({ name, kind: "choice", value: f.getSelected(), options: f.getOptions(), multi: f.isMultiselect(), editable: false, readOnly: ro });
          else if (f instanceof PDFRadioGroup) out.push({ name, kind: "radio", value: f.getSelected() ?? "", options: f.getOptions(), readOnly: ro });
        }
        setFields(out);
      } catch (e: any) {
        setStatus({ kind: "error", msg: e.message });
      }
    })();
  }, [pdf, setStatus]);

  const set = (i: number, value: any) => setFields((fs) => fs!.map((f, j) => (j === i ? ({ ...f, value } as FieldInfo) : f)));

  const save = () =>
    run("Filling form…", async () => {
      const doc: PDFDocument = await loadPdfLib(pdf!.bytes);
      const form = doc.getForm();
      let needsUnicode = false;
      for (const f of fields!) {
        if (f.readOnly) continue;
        try {
          if (f.kind === "text") {
            const tf = form.getTextField(f.name);
            tf.setText(f.value || undefined);
            if (/[^\x00-\xff]/.test(f.value)) needsUnicode = true;
          } else if (f.kind === "check") f.value ? form.getCheckBox(f.name).check() : form.getCheckBox(f.name).uncheck();
          else if (f.kind === "radio") f.value && form.getRadioGroup(f.name).select(f.value);
          else if (f.kind === "choice") {
            const fld = form.getField(f.name);
            if (fld instanceof PDFDropdown || fld instanceof PDFOptionList) {
              if (f.value.length) fld.select(f.multi ? f.value : f.value[0]);
              else fld.clear();
            }
          }
        } catch (e) {
          console.warn("Field", f.name, e);
        }
      }
      if (needsUnicode) form.updateFieldAppearances(await embedUnicodeFont(doc));
      if (flatten) form.flatten();
      download(await doc.save(), outName(pdf!.name, flatten ? "filled-flat" : "filled"));
      return "Form saved.";
    });

  return (
    <div className="tool">
      <ToolHeader title="Fill forms" desc="Fill interactive (AcroForm) fields. Flatten to make the answers permanent." />
      {!pdf ? (
        <>
          <FileDrop onFiles={(f) => load(f[0])} />
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <>
          <FileChip name={pdf.name} pages={pdf.pageCount} onClear={clear} />
          {xfa && <p className="notice">This PDF contains an XFA form. Only its AcroForm fields (if any) can be filled here.</p>}
          {fields && !fields.length && (
            <p className="notice">
              No fillable fields found. Use <a href="#/edit">Edit &amp; sign</a> to type anywhere on the page instead.
            </p>
          )}
          {fields && fields.length > 0 && (
            <div className="form-grid">
              {fields.map((f, i) => (
                <label key={f.name} className={`field ${f.readOnly ? "ro" : ""}`}>
                  <span className="field-label">{f.name}{f.readOnly ? " (read-only)" : ""}</span>
                  {f.kind === "text" &&
                    (f.multiline ? (
                      <textarea rows={3} value={f.value} maxLength={f.maxLength} disabled={f.readOnly} onChange={(e) => set(i, e.target.value)} />
                    ) : (
                      <input value={f.value} maxLength={f.maxLength} disabled={f.readOnly} onChange={(e) => set(i, e.target.value)} />
                    ))}
                  {f.kind === "check" && <input type="checkbox" checked={f.value} disabled={f.readOnly} onChange={(e) => set(i, e.target.checked)} />}
                  {f.kind === "radio" && (
                    <select value={f.value} disabled={f.readOnly} onChange={(e) => set(i, e.target.value)}>
                      <option value="">—</option>
                      {f.options.map((o) => <option key={o}>{o}</option>)}
                    </select>
                  )}
                  {f.kind === "choice" && (
                    <select multiple={f.multi} value={f.multi ? f.value : f.value[0] ?? ""} disabled={f.readOnly} onChange={(e) => set(i, f.multi ? Array.from(e.target.selectedOptions).map((o) => o.value) : e.target.value ? [e.target.value] : [])}>
                      {!f.multi && <option value="">—</option>}
                      {f.options.map((o) => <option key={o}>{o}</option>)}
                    </select>
                  )}
                </label>
              ))}
            </div>
          )}
          {fields && fields.length > 0 && (
            <div className="row">
              <label className="check"><input type="checkbox" checked={flatten} onChange={(e) => setFlatten(e.target.checked)} /> Flatten (fields become regular, non-editable content)</label>
              <span className="grow" />
              <button className="btn primary big" disabled={busy} onClick={save}>Download filled PDF</button>
            </div>
          )}
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
