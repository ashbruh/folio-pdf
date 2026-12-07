import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { getCapabilities, type Capabilities } from "./lib/server";

const Editor = lazy(() => import("./tools/Editor"));
const Redline = lazy(() => import("./tools/Redline"));
const Organize = lazy(() => import("./tools/Organize"));
const Merge = lazy(() => import("./tools/Merge"));
const Split = lazy(() => import("./tools/Split"));
const Forms = lazy(() => import("./tools/Forms"));
const ImagesToPdf = lazy(() => import("./tools/ImagesToPdf"));
const PdfToImages = lazy(() => import("./tools/PdfToImages"));
const ExtractText = lazy(() => import("./tools/ExtractText"));
const Watermark = lazy(() => import("./tools/Watermark"));
const PageNumbers = lazy(() => import("./tools/PageNumbers"));
const Sanitize = lazy(() => import("./tools/Sanitize"));
const ServerTool = lazy(() => import("./tools/ServerTool"));

interface ToolDef {
  id: string;
  name: string;
  desc: string;
  group: string;
  server?: boolean;
  icon: ReactNode;
  render: () => ReactNode;
}

const I = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

export const TOOLS: ToolDef[] = [
  { id: "edit", group: "Edit", name: "Edit & sign", desc: "Add text, shapes, highlights, images and signatures. Edit existing text, white-out and truly redact.", icon: I("M4 20h4L19 9l-4-4L4 16zM14 6l4 4"), render: () => <Editor /> },
  { id: "forms", group: "Edit", name: "Fill forms", desc: "Fill in interactive PDF form fields and optionally flatten them.", icon: I("M4 5h16v14H4zM8 9h8M8 13h5"), render: () => <Forms /> },
  { id: "redline", group: "Review", name: "Redline / Compare", desc: "Compare two versions of a document. See every insertion and deletion and export a redline.", icon: I("M4 6h7M4 12h10M4 18h6M15 5l5 5M20 5l-5 5M16 16h5"), render: () => <Redline /> },
  { id: "organize", group: "Pages", name: "Organize pages", desc: "Reorder, rotate, delete, duplicate, insert blank pages, and combine PDFs visually.", icon: I("M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"), render: () => <Organize /> },
  { id: "merge", group: "Pages", name: "Merge", desc: "Combine several PDFs into one, in the order you choose.", icon: I("M8 4v6a4 4 0 0 0 4 4h0a4 4 0 0 1 4 4v2M16 4v6a4 4 0 0 1-4 4"), render: () => <Merge /> },
  { id: "split", group: "Pages", name: "Split & extract", desc: "Split by ranges, every N pages, or into single pages.", icon: I("M12 3v18M5 8l-3 4 3 4M19 8l3 4-3 4"), render: () => <Split /> },
  { id: "images-to-pdf", group: "Convert", name: "Images → PDF", desc: "Turn JPG, PNG, WebP and other images into a PDF.", icon: I("M4 5h16v14H4zM4 15l4-4 5 5 3-3 4 4"), render: () => <ImagesToPdf /> },
  { id: "pdf-to-images", group: "Convert", name: "PDF → Images", desc: "Export pages as PNG or JPEG at the resolution you need.", icon: I("M14 3H6v18h12V7zM9 14l2 2 4-4"), render: () => <PdfToImages /> },
  { id: "extract-text", group: "Convert", name: "Extract text", desc: "Pull all text out of a PDF as plain text.", icon: I("M5 5h14M12 5v14M8 19h8"), render: () => <ExtractText /> },
  { id: "watermark", group: "Stamp", name: "Watermark", desc: "Stamp text such as CONFIDENTIAL or DRAFT across pages.", icon: I("M5 19L19 5M8 5h11v11"), render: () => <Watermark /> },
  { id: "numbers", group: "Stamp", name: "Page numbers & Bates", desc: "Add page numbers, headers/footers or Bates numbering.", icon: I("M4 7h3v10M10 7h4l-4 10h4M17 7h3v5h-3v5h3"), render: () => <PageNumbers /> },
  { id: "sanitize", group: "Privacy & security", name: "Metadata & sanitize", desc: "View, edit or strip metadata. Remove JavaScript, attachments, comments and hidden data.", icon: I("M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"), render: () => <Sanitize /> },
  { id: "protect", group: "Privacy & security", server: true, name: "Protect", desc: "Encrypt with AES-256 and a password, with optional permissions.", icon: I("M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3"), render: () => <ServerTool tool="protect" /> },
  { id: "unlock", group: "Privacy & security", server: true, name: "Unlock", desc: "Remove a password from a PDF you are allowed to open.", icon: I("M6 11h12v9H6zM8 11V8a4 4 0 0 1 7.5-2"), render: () => <ServerTool tool="unlock" /> },
  { id: "compress", group: "Optimize", server: true, name: "Compress", desc: "Shrink file size with Ghostscript or lossless re-packing.", icon: I("M8 3v5H3M16 3v5h5M8 21v-5H3M16 21v-5h5"), render: () => <ServerTool tool="compress" /> },
  { id: "ocr", group: "Optimize", server: true, name: "OCR", desc: "Make scanned PDFs searchable and selectable.", icon: I("M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 12h8"), render: () => <ServerTool tool="ocr" /> },
  { id: "pdfa", group: "Optimize", server: true, name: "Convert to PDF/A", desc: "Produce an archival PDF/A-2b file.", icon: I("M5 4h14v16H5zM9 8h6M9 12h6M9 16h3"), render: () => <ServerTool tool="pdfa" /> },
  { id: "repair", group: "Optimize", server: true, name: "Repair", desc: "Attempt to rebuild a damaged PDF.", icon: I("M14 7l3-3 3 3-3 3M4 20l9-9"), render: () => <ServerTool tool="repair" /> },
];

const GROUPS = ["Edit", "Review", "Pages", "Convert", "Stamp", "Privacy & security", "Optimize"];

function useHashRoute() {
  const get = () => window.location.hash.replace(/^#\/?/, "") || "home";
  const [route, setRoute] = useState(get);
  useEffect(() => {
    const on = () => setRoute(get());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export default function App() {
  const route = useHashRoute();
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    getCapabilities().then(setCaps);
  }, []);
  useEffect(() => setNavOpen(false), [route]);
  const tool = TOOLS.find((t) => t.id === route);
  const available = (t: ToolDef) => !t.server || (caps?.serverTools && caps.tools[t.id]);

  return (
    <div className={`app ${tool?.id === "edit" || tool?.id === "redline" ? "app-wide" : ""}`}>
      <aside className={`nav ${navOpen ? "open" : ""}`}>
        <a className="brand" href="#/">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={26} height={26} />
          <span>Folio PDF</span>
        </a>
        <nav>
          {GROUPS.map((g) => (
            <div key={g} className="nav-group">
              <div className="nav-group-title">{g}</div>
              {TOOLS.filter((t) => t.group === g).map((t) => (
                <a key={t.id} href={`#/${t.id}`} title={t.name} className={`nav-item ${route === t.id ? "active" : ""} ${available(t) ? "" : "disabled"}`}>
                  {t.icon}
                  <span>{t.name}</span>
                  {t.server && <span className="dot-server" title="Runs on your server" />}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="nav-foot">
          <div className="privacy-pill" title="No analytics, no cookies, no third-party requests.">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
            </svg>
            Private by design
          </div>
          <div className="muted small">v{caps?.version ?? "…"}</div>
        </div>
      </aside>
      <button className="nav-toggle" onClick={() => setNavOpen((o) => !o)} aria-label="Menu">
        ☰
      </button>
      <main className="main">
        <Suspense fallback={<div className="loading-tool"><span className="spinner" /> Loading…</div>}>
          {tool ? (
            available(tool) ? (
              <div key={tool.id}>{tool.render()}</div>
            ) : (
              <div className="tool">
                <h1>{tool.name}</h1>
                <p className="notice">
                  This tool needs the Folio server component, which is {caps ? "disabled or missing a dependency on this deployment" : "loading"}. Set{" "}
                  <code>ENABLE_SERVER_TOOLS=true</code> and use the official Docker image.
                </p>
              </div>
            )
          ) : (
            <Home caps={caps} />
          )}
        </Suspense>
      </main>
    </div>
  );
}

function Home({ caps }: { caps: Capabilities | null }) {
  return (
    <div className="home">
      <section className="hero">
        <h1>Your PDFs, handled privately.</h1>
        <p>
          Folio edits, signs, compares and converts PDFs <strong>inside your browser</strong>. Files are never uploaded, stored or logged. The few
          tools marked <span className="badge badge-server">Runs on your server</span> send the file only to this self-hosted instance, process it in
          a temporary folder and delete it immediately.
        </p>
        <ul className="hero-points">
          <li>No accounts, cookies, analytics or trackers</li>
          <li>No CDNs or third-party requests — strict Content-Security-Policy</li>
          <li>Nothing is persisted: close the tab and it is gone</li>
        </ul>
      </section>
      {GROUPS.map((g) => (
        <section key={g}>
          <h2 className="home-group">{g}</h2>
          <div className="cards">
            {TOOLS.filter((t) => t.group === g).map((t) => {
              const off = t.server && !(caps?.serverTools && caps.tools[t.id]);
              return (
                <a key={t.id} href={`#/${t.id}`} className={`card ${off ? "disabled" : ""} ${t.id === "redline" ? "card-feature" : ""}`}>
                  <div className="card-icon">{t.icon}</div>
                  <div>
                    <div className="card-title">
                      {t.name} {t.server && <span className="dot-server" title="Runs on your server" />}
                    </div>
                    <div className="card-desc">{t.desc}</div>
                  </div>
                </a>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
