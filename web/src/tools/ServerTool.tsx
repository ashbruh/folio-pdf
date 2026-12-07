import { useEffect, useState } from "react";
import { FileChip, FileDrop, Field, StatusBar, ToolHeader, useStatus } from "../components/ui";
import { getCapabilities, runServerTool, type Capabilities } from "../lib/server";
import { download, formatBytes, outName, readFile } from "../lib/util";

const META: Record<string, { title: string; desc: string; suffix: string; verb: string }> = {
  compress: { title: "Compress", desc: "Reduce file size by recompressing images and streams.", suffix: "compressed", verb: "Compress" },
  protect: { title: "Protect", desc: "Encrypt with AES-256. Anyone opening the file will need the password.", suffix: "protected", verb: "Encrypt" },
  unlock: { title: "Unlock", desc: "Remove encryption and restrictions from a PDF whose password you know.", suffix: "unlocked", verb: "Unlock" },
  ocr: { title: "OCR", desc: "Recognise text in scanned pages so you can search, select and redline them.", suffix: "ocr", verb: "Run OCR" },
  pdfa: { title: "Convert to PDF/A", desc: "Create a self-contained PDF/A-2b file for long-term archiving.", suffix: "pdfa", verb: "Convert" },
  repair: { title: "Repair", desc: "Rebuild the structure of a damaged or non-standard PDF.", suffix: "repaired", verb: "Repair" },
};

const LANG_NAMES: Record<string, string> = { eng: "English", deu: "German", fra: "French", spa: "Spanish", ita: "Italian", por: "Portuguese", nld: "Dutch", pol: "Polish", swe: "Swedish", dan: "Danish", nor: "Norwegian", fin: "Finnish", ces: "Czech", rus: "Russian", ukr: "Ukrainian", tur: "Turkish", ara: "Arabic", heb: "Hebrew", hin: "Hindi", jpn: "Japanese", chi_sim: "Chinese (Simplified)", chi_tra: "Chinese (Traditional)", kor: "Korean" };

export default function ServerTool({ tool }: { tool: string }) {
  const m = META[tool];
  const [file, setFile] = useState<File | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const { status, run, busy } = useStatus();
  // options
  const [level, setLevel] = useState("balanced");
  const [userPw, setUserPw] = useState("");
  const [userPw2, setUserPw2] = useState("");
  const [ownerPw, setOwnerPw] = useState("");
  const [perm, setPerm] = useState({ print: true, copy: false, modify: false, annotate: true });
  const [password, setPassword] = useState("");
  const [langs, setLangs] = useState<string[]>(["eng"]);
  const [ocrMode, setOcrMode] = useState("skip");
  const [deskew, setDeskew] = useState(true);
  const [rotate, setRotate] = useState(true);
  useEffect(() => {
    getCapabilities().then(setCaps);
  }, []);

  const tooBig = !!(file && caps && caps.maxUploadMb && file.size > caps.maxUploadMb * 1024 * 1024);

  const go = () =>
    run(tool === "ocr" ? "Recognising text — this can take a while for long documents…" : "Processing on your server…", async () => {
      if (tool === "protect" && userPw !== userPw2) throw new Error("Passwords do not match.");
      const options: Record<string, unknown> =
        tool === "compress" ? { level } :
        tool === "protect" ? { userPassword: userPw, ownerPassword: ownerPw, ...perm } :
        tool === "unlock" ? { password } :
        tool === "ocr" ? { languages: langs, mode: ocrMode, deskew, rotate } : {};
      const bytes = await readFile(file!);
      const res = await runServerTool(tool, bytes, options);
      download(res.bytes, outName(file!.name, m.suffix));
      if (tool === "compress") {
        const pct = Math.round((1 - res.bytes.length / bytes.length) * 100);
        return res.note ?? `${formatBytes(bytes.length)} → ${formatBytes(res.bytes.length)} (${pct > 0 ? `−${pct}` : "+" + -pct}%)`;
      }
      return res.note ?? "Done. The server has already deleted its temporary copy.";
    });

  return (
    <div className="tool">
      <ToolHeader title={m.title} desc={m.desc} server />
      <p className="notice subtle">
        This tool needs native software (Ghostscript, qpdf or OCRmyPDF), so the file is sent over HTTPS to <strong>this self-hosted server only</strong>. It is processed in
        a private temporary folder and deleted as soon as the result is returned. Nothing is logged or kept.
      </p>
      {!file ? (
        <FileDrop onFiles={(f) => setFile(f[0])} hint={caps?.maxUploadMb ? `Up to ${caps.maxUploadMb} MB` : undefined} />
      ) : (
        <>
          <FileChip name={file.name} size={file.size} onClear={() => setFile(null)} />
          {tooBig && <p className="error">This file is larger than the server limit of {caps!.maxUploadMb} MB.</p>}
          <div className="options">
            {tool === "compress" && (
              <Field label="Compression">
                <select value={level} onChange={(e) => setLevel(e.target.value)}>
                  <option value="lossless">Lossless — repack streams, no quality loss</option>
                  <option value="high">Light — 300 dpi images (print quality)</option>
                  <option value="balanced">Balanced — 150 dpi images (recommended)</option>
                  <option value="strong">Strong — 72 dpi images (smallest)</option>
                </select>
              </Field>
            )}
            {tool === "protect" && (
              <>
                <Field label="Password to open"><input type="password" autoComplete="new-password" value={userPw} onChange={(e) => setUserPw(e.target.value)} /></Field>
                <Field label="Repeat password"><input type="password" autoComplete="new-password" value={userPw2} onChange={(e) => setUserPw2(e.target.value)} /></Field>
                <Field label="Owner password (optional)" hint="Needed to change permissions. Random if empty."><input type="password" autoComplete="new-password" value={ownerPw} onChange={(e) => setOwnerPw(e.target.value)} /></Field>
                <div className="field">
                  <span className="field-label">Allow</span>
                  {(["print", "copy", "modify", "annotate"] as const).map((k) => (
                    <label key={k} className="check"><input type="checkbox" checked={perm[k]} onChange={(e) => setPerm({ ...perm, [k]: e.target.checked })} /> {k === "print" ? "Printing" : k === "copy" ? "Copying text & images" : k === "modify" ? "Editing pages" : "Comments & form filling"}</label>
                  ))}
                </div>
              </>
            )}
            {tool === "unlock" && (
              <Field label="Current password" hint="Leave empty if the file opens without one (restrictions only)."><input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            )}
            {tool === "ocr" && (
              <>
                <Field label="Languages" hint="Hold Ctrl/Cmd to select several">
                  <select multiple size={Math.min(6, Math.max(2, caps?.ocrLanguages.length ?? 2))} value={langs} onChange={(e) => setLangs(Array.from(e.target.selectedOptions).map((o) => o.value))}>
                    {(caps?.ocrLanguages ?? ["eng"]).map((l) => <option key={l} value={l}>{LANG_NAMES[l] ?? l}</option>)}
                  </select>
                </Field>
                <Field label="Pages that already have text">
                  <select value={ocrMode} onChange={(e) => setOcrMode(e.target.value)}>
                    <option value="skip">Skip them (recommended)</option>
                    <option value="redo">Replace existing OCR layer</option>
                    <option value="force">Rasterise &amp; OCR everything</option>
                  </select>
                </Field>
                <label className="check"><input type="checkbox" checked={deskew} onChange={(e) => setDeskew(e.target.checked)} /> Straighten skewed scans</label>
                <label className="check"><input type="checkbox" checked={rotate} onChange={(e) => setRotate(e.target.checked)} /> Auto-rotate pages</label>
              </>
            )}
          </div>
          <button className="btn primary big" disabled={busy || tooBig || (tool === "protect" && !userPw) || (tool === "ocr" && !langs.length)} onClick={go}>
            {m.verb}
          </button>
          <StatusBar status={status} />
        </>
      )}
    </div>
  );
}
