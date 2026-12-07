import { useEffect, useRef, useState } from "react";
import { degrees } from "pdf-lib";
import { FileDrop, StatusBar, Thumb, ToolHeader, useStatus } from "../components/ui";
import { loadPdfFile, type LoadedPdf } from "../lib/usePdf";
import { createPdf, download, loadPdfLib, outName, uid } from "../lib/util";

interface Item {
  key: string;
  src: number;
  page: number;
  rot: number;
  blank?: { w: number; h: number };
}

export default function Organize() {
  const [sources, setSources] = useState<LoadedPdf[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [size, setSize] = useState(150);
  const { status, run, busy, setStatus } = useStatus();
  const addInput = useRef<HTMLInputElement>(null);
  const srcRef = useRef(sources);
  srcRef.current = sources;
  useEffect(() => () => srcRef.current.forEach((s) => s.doc.loadingTask.destroy()), []);

  const addFiles = async (files: File[]) => {
    try {
      let idx = sources.length;
      const add: LoadedPdf[] = [];
      const newItems: Item[] = [];
      for (const f of files) {
        const p = await loadPdfFile(f);
        add.push(p);
        for (let i = 0; i < p.pageCount; i++) newItems.push({ key: uid(), src: idx, page: i, rot: 0 });
        idx++;
      }
      setSources((s) => [...s, ...add]);
      setItems((it) => [...it, ...newItems]);
    } catch (e: any) {
      setStatus({ kind: "error", msg: e.message });
    }
  };

  const targets = (key?: string) => (key ? (sel.has(key) ? [...sel] : [key]) : [...sel]);
  const rotate = (d: number, key?: string) => {
    const t = new Set(targets(key));
    setItems((it) => it.map((x) => (t.has(x.key) ? { ...x, rot: (x.rot + d + 360) % 360 } : x)));
  };
  const remove = (key?: string) => {
    const t = new Set(targets(key));
    setItems((it) => it.filter((x) => !t.has(x.key)));
    setSel(new Set());
  };
  const duplicate = (key: string) => setItems((it) => it.flatMap((x) => (x.key === key ? [x, { ...x, key: uid() }] : [x])));
  const insertBlank = async () => {
    const lastSel = [...items].reverse().find((x) => sel.has(x.key));
    const ref = lastSel ?? items[items.length - 1];
    let w = 595.28, h = 841.89;
    if (ref && !ref.blank) {
      const vp = (await sources[ref.src].doc.getPage(ref.page + 1)).getViewport({ scale: 1 });
      w = vp.width;
      h = vp.height;
    } else if (ref?.blank) ({ w, h } = ref.blank);
    const blank: Item = { key: uid(), src: -1, page: -1, rot: 0, blank: { w, h } };
    setItems((it) => {
      const i = ref ? it.findIndex((x) => x.key === ref.key) : -1;
      const copy = [...it];
      copy.splice(i + 1, 0, blank);
      return copy;
    });
  };

  const move = (fromKey: string, toKey: string) => {
    if (fromKey === toKey) return;
    setItems((it) => {
      const moving = sel.has(fromKey) ? it.filter((x) => sel.has(x.key)) : it.filter((x) => x.key === fromKey);
      const ids = new Set(moving.map((m) => m.key));
      if (ids.has(toKey)) return it;
      const rest = it.filter((x) => !ids.has(x.key));
      const fromIdx = it.findIndex((x) => x.key === fromKey);
      const toIdx = it.findIndex((x) => x.key === toKey);
      let at = rest.findIndex((x) => x.key === toKey);
      if (fromIdx < toIdx) at++;
      rest.splice(at, 0, ...moving);
      return rest;
    });
  };

  const exportPdf = (only: boolean) =>
    run("Building PDF…", async () => {
      const list = only ? items.filter((x) => sel.has(x.key)) : items;
      if (!list.length) throw new Error("Nothing to export.");
      const out = await createPdf();
      const libDocs = new Map<number, Awaited<ReturnType<typeof loadPdfLib>>>();
      const copied = new Map<string, any>();
      for (const [si] of sources.entries()) {
        const wanted = list.filter((x) => x.src === si);
        if (!wanted.length) continue;
        if (!libDocs.has(si)) libDocs.set(si, await loadPdfLib(sources[si].bytes));
        const pages = await out.copyPages(libDocs.get(si)!, wanted.map((x) => x.page));
        wanted.forEach((x, i) => copied.set(x.key, pages[i]));
      }
      for (const x of list) {
        if (x.blank) {
          const p = out.addPage([x.blank.w, x.blank.h]);
          if (x.rot) p.setRotation(degrees(x.rot));
        } else {
          const p = out.addPage(copied.get(x.key));
          if (x.rot) p.setRotation(degrees((p.getRotation().angle + x.rot) % 360));
        }
      }
      const name = sources.length === 1 ? outName(sources[0].name, only ? "extract" : "organized") : only ? "extracted.pdf" : "combined.pdf";
      download(await out.save(), name);
      return `Saved ${list.length} page${list.length > 1 ? "s" : ""}.`;
    });

  if (!sources.length) {
    return (
      <div className="tool">
        <ToolHeader title="Organize pages" desc="Drag pages to reorder. Rotate, delete, duplicate, insert blank pages and mix pages from several PDFs." />
        <FileDrop multiple onFiles={addFiles} />
        <StatusBar status={status} />
      </div>
    );
  }

  const allSelected = sel.size === items.length && items.length > 0;
  return (
    <div className="tool tool-wide">
      <ToolHeader title="Organize pages" desc={`${items.length} pages from ${sources.length} file${sources.length > 1 ? "s" : ""}. Click to select (Shift/Ctrl for many), drag to reorder.`}>
        <button className="btn" onClick={() => { srcRef.current.forEach((s) => s.doc.loadingTask.destroy()); setSources([]); setItems([]); setSel(new Set()); }}>Close all</button>
      </ToolHeader>
      <div className="org-bar">
        <button className="btn" onClick={() => addInput.current?.click()}>+ Add PDF</button>
        <input ref={addInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; if (f.length) addFiles(f); }} />
        <button className="btn" onClick={insertBlank}>+ Blank page</button>
        <span className="tb-sep" />
        <button className="btn" onClick={() => setSel(allSelected ? new Set() : new Set(items.map((x) => x.key)))}>{allSelected ? "Select none" : "Select all"}</button>
        <button className="btn" disabled={!sel.size} onClick={() => rotate(-90)}>⟲ Rotate</button>
        <button className="btn" disabled={!sel.size} onClick={() => rotate(90)}>⟳ Rotate</button>
        <button className="btn danger-outline" disabled={!sel.size} onClick={() => remove()}>Delete</button>
        <button className="btn" onClick={() => setItems((it) => [...it].reverse())}>Reverse</button>
        <label className="small muted">Size <input type="range" min={90} max={260} value={size} onChange={(e) => setSize(+e.target.value)} /></label>
        <span className="grow" />
        <button className="btn" disabled={!sel.size || busy} onClick={() => exportPdf(true)}>Extract selected ({sel.size})</button>
        <button className="btn primary" disabled={busy || !items.length} onClick={() => exportPdf(false)}>Download PDF</button>
      </div>
      <StatusBar status={status} />
      <div className="org-grid">
        {items.map((x, i) => (
          <div
            key={x.key}
            className={`org-card ${sel.has(x.key) ? "sel" : ""} ${overKey === x.key ? "over" : ""} ${dragKey === x.key ? "dragging" : ""}`}
            draggable
            onDragStart={(e) => { setDragKey(x.key); e.dataTransfer.effectAllowed = "move"; }}
            onDragEnd={() => { setDragKey(null); setOverKey(null); }}
            onDragOver={(e) => { e.preventDefault(); setOverKey(x.key); }}
            onDrop={(e) => { e.preventDefault(); if (dragKey) move(dragKey, x.key); setOverKey(null); }}
            onClick={(e) => {
              setSel((s) => {
                const n = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? s : []);
                if (e.shiftKey && s.size) {
                  const last = items.findIndex((y) => s.has(y.key));
                  const [a, b] = last < i ? [last, i] : [i, last];
                  items.slice(a, b + 1).forEach((y) => n.add(y.key));
                } else if (n.has(x.key) && (e.ctrlKey || e.metaKey)) n.delete(x.key);
                else n.add(x.key);
                return n;
              });
            }}
          >
            {x.blank ? (
              <div className="thumb blank" style={{ width: size, height: size * 1.3 }}><div style={{ transform: `rotate(${x.rot}deg)`, width: size * 0.7, height: size * 0.7 * (x.blank.h / x.blank.w) }} /></div>
            ) : (
              <Thumb doc={sources[x.src].doc} index={x.page} width={size} rotate={x.rot} />
            )}
            <div className="org-meta">
              <span>{i + 1}</span>
              <span className="muted small">{x.blank ? "blank" : sources.length > 1 ? `${String.fromCharCode(65 + (x.src % 26))}·${x.page + 1}` : `p.${x.page + 1}`}</span>
            </div>
            <div className="org-actions" onClick={(e) => e.stopPropagation()}>
              <button title="Rotate left" onClick={() => rotate(-90, x.key)}>⟲</button>
              <button title="Rotate right" onClick={() => rotate(90, x.key)}>⟳</button>
              <button title="Duplicate" onClick={() => duplicate(x.key)}>⧉</button>
              <button title="Delete" onClick={() => remove(x.key)}>✕</button>
            </div>
          </div>
        ))}
      </div>
      {sources.length > 1 && (
        <p className="muted small">
          Sources: {sources.map((s, i) => `${String.fromCharCode(65 + (i % 26))} = ${s.name}`).join(" · ")}
        </p>
      )}
    </div>
  );
}
