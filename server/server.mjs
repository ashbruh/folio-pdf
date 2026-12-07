// Folio PDF server: serves the static web app with strict privacy headers and offers a few
// stateless processing endpoints that need native tools (Ghostscript, qpdf, OCRmyPDF).
// No dependencies, no database, no request logging, no files kept.
import http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync, readdirSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize, extname, resolve } from "node:path";
import { randomBytes } from "node:crypto";

const env = (k, d) => process.env[k] ?? d;
const PORT = parseInt(env("PORT", "8080"), 10);
const HOST = env("HOST", "0.0.0.0");
const STATIC_DIR = resolve(env("STATIC_DIR", new URL("../web/dist", import.meta.url).pathname));
const MAX_UPLOAD_MB = parseInt(env("MAX_UPLOAD_MB", "200"), 10);
const MAX_JOBS = Math.max(1, parseInt(env("MAX_CONCURRENT_JOBS", "2"), 10));
const JOB_TIMEOUT = Math.max(10, parseInt(env("JOB_TIMEOUT_SECONDS", "600"), 10)) * 1000;
const SERVER_TOOLS = !/^(0|false|no|off)$/i.test(env("ENABLE_SERVER_TOOLS", "true"));
const OCR_JOBS = env("OCR_JOBS", "2");
const VERSION = env("APP_VERSION", readJson(new URL("./package.json", import.meta.url))?.version ?? "dev");
const TMP_PREFIX = "folio-job-";

function readJson(u) {
  try {
    return JSON.parse(readFileSync(u, "utf8"));
  } catch {
    return null;
  }
}

function has(cmd, args = ["--version"]) {
  try {
    execFileSync(cmd, args, { stdio: "ignore", timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

const bins = SERVER_TOOLS
  ? { gs: has("gs"), qpdf: has("qpdf"), ocrmypdf: has("ocrmypdf"), tesseract: has("tesseract") }
  : { gs: false, qpdf: false, ocrmypdf: false, tesseract: false };

let ocrLanguages = [];
if (bins.tesseract) {
  try {
    ocrLanguages = execFileSync("tesseract", ["--list-langs"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .split("\n")
      .slice(1)
      .map((s) => s.trim())
      .filter((s) => s && s !== "osd" && /^[a-z_]+$/i.test(s));
  } catch {}
}

const tools = {
  compress: bins.gs || bins.qpdf,
  protect: bins.qpdf,
  unlock: bins.qpdf,
  repair: bins.qpdf || bins.gs,
  ocr: bins.ocrmypdf && ocrLanguages.length > 0,
  pdfa: bins.ocrmypdf,
};

// Remove leftovers from a previous crash.
try {
  for (const d of readdirSync(tmpdir())) if (d.startsWith(TMP_PREFIX)) rmSync(join(tmpdir(), d), { recursive: true, force: true });
} catch {}

// ---------------------------------------------------------------- headers
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
].join("; ");

const SECURITY_HEADERS = {
  "Content-Security-Policy": CSP,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-DNS-Prefetch-Control": "off",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".pfb": "application/x-font-type1",
  ".bcmap": "application/octet-stream",
  ".icc": "application/vnd.iccprofile",
  ".txt": "text/plain; charset=utf-8",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
function json(res, status, obj) {
  send(res, status, JSON.stringify(obj), { "Content-Type": "application/json", "Cache-Control": "no-store" });
}

// ---------------------------------------------------------------- static
function serveStatic(req, res, urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return send(res, 400, "Bad request");
  }
  if (p.includes("\0")) return send(res, 400, "Bad request");
  let file = normalize(join(STATIC_DIR, p));
  if (!file.startsWith(STATIC_DIR)) return send(res, 403, "Forbidden");
  let st;
  try {
    st = statSync(file);
    if (st.isDirectory()) {
      file = join(file, "index.html");
      st = statSync(file);
    }
  } catch {
    // SPA fallback for anything that is not an asset
    if (extname(p)) return send(res, 404, "Not found", { "Content-Type": "text/plain" });
    file = join(STATIC_DIR, "index.html");
    try {
      st = statSync(file);
    } catch {
      return send(res, 500, "Web app not built");
    }
  }
  const ext = extname(file).toLowerCase();
  const immutable = file.includes(`${STATIC_DIR}/assets/`);
  const headers = {
    ...SECURITY_HEADERS,
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Content-Length": st.size,
    "Cache-Control": ext === ".html" ? "no-store" : immutable ? "public, max-age=31536000, immutable" : "public, max-age=86400",
  };
  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    return res.end();
  }
  res.writeHead(200, headers);
  createReadStream(file).pipe(res);
}

// ---------------------------------------------------------------- jobs
let running = 0;
const queue = [];
function acquire() {
  if (running < MAX_JOBS) {
    running++;
    return Promise.resolve();
  }
  return new Promise((r) => queue.push(r));
}
function release() {
  const next = queue.shift();
  if (next) next();
  else running--;
}

function run(cmd, args, { timeout = JOB_TIMEOUT, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH, HOME: tmpdir(), TMPDIR: tmpdir(), OMP_THREAD_LIMIT: "1" } });
    let err = "";
    child.stderr.on("data", (d) => {
      if (err.length < 8000) err += d.toString();
    });
    const t = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(t);
      if (signal) return reject(new UserError("Processing took too long and was stopped."));
      if (okCodes.includes(code)) resolve({ code, stderr: err });
      else reject(Object.assign(new Error(`${cmd} exited with ${code}`), { stderr: err, code }));
    });
  });
}

class UserError extends Error {}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new UserError(`File exceeds the ${MAX_UPLOAD_MB} MB limit.`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseOptions(header) {
  if (!header) return {};
  try {
    const s = Buffer.from(String(header).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const o = JSON.parse(s);
    return o && typeof o === "object" ? o : {};
  } catch {
    throw new UserError("Invalid options.");
  }
}

const str = (v, max = 512) => (typeof v === "string" ? v.slice(0, max) : "");
const bool = (v) => v === true;

const HANDLERS = {
  async compress(dir, input, o) {
    const out = join(dir, "out.pdf");
    let best = out;
    const level = ["lossless", "high", "balanced", "strong"].includes(o.level) ? o.level : "balanced";
    if (level === "lossless" || !bins.gs) {
      await run("qpdf", ["--object-streams=generate", "--compress-streams=y", "--recompress-flate", "--compression-level=9", "--remove-unreferenced-resources=yes", input, out], { okCodes: [0, 3] });
    } else {
      const preset = { high: "/printer", balanced: "/ebook", strong: "/screen" }[level];
      await run("gs", [
        "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.7",
        `-dPDFSETTINGS=${preset}`, "-dDetectDuplicateImages=true", "-dCompressFonts=true", "-dSubsetFonts=true",
        "-dAutoRotatePages=/None", `-sOutputFile=${out}`, input,
      ]);
      if (bins.qpdf) {
        const out2 = join(dir, "out2.pdf");
        try {
          await run("qpdf", ["--object-streams=generate", "--compress-streams=y", out, out2], { okCodes: [0, 3] });
          if ((await stat(out2)).size < (await stat(out)).size) best = out2;
        } catch {}
      }
    }
    const [a, b] = [(await stat(input)).size, (await stat(best)).size];
    if (b >= a) return { file: input, note: "This PDF is already well optimised - the original is returned unchanged." };
    return { file: best };
  },

  async protect(dir, input, o) {
    const user = str(o.userPassword, 128);
    if (!user) throw new UserError("A password is required.");
    const owner = str(o.ownerPassword, 128) || randomBytes(18).toString("base64url");
    const out = join(dir, "out.pdf");
    const perms = [
      `--print=${bool(o.print) ? "full" : "none"}`,
      `--extract=${bool(o.copy) ? "y" : "n"}`,
      `--modify=${bool(o.modify) ? "all" : bool(o.annotate) ? "annotate" : "none"}`,
      `--annotate=${bool(o.annotate) || bool(o.modify) ? "y" : "n"}`,
      `--form=${bool(o.annotate) || bool(o.modify) ? "y" : "n"}`,
    ];
    // Passwords go through an argument file instead of the process list.
    const argFile = join(dir, "args");
    await writeFile(argFile, ["--encrypt", user, owner, "256", ...perms, "--", input, out].join("\n") + "\n", { mode: 0o600 });
    await run("qpdf", [`@${argFile}`], { okCodes: [0, 3] });
    return { file: out };
  },

  async unlock(dir, input, o) {
    const out = join(dir, "out.pdf");
    const pwFile = join(dir, "pw");
    await writeFile(pwFile, str(o.password, 128), { mode: 0o600 });
    try {
      await run("qpdf", [`--password-file=${pwFile}`, "--decrypt", input, out], { okCodes: [0, 3] });
    } catch (e) {
      if (/password/i.test(e.stderr ?? "")) throw new UserError("Incorrect password.");
      throw e;
    }
    return { file: out };
  },

  async repair(dir, input) {
    const out = join(dir, "out.pdf");
    if (bins.qpdf) {
      try {
        await run("qpdf", ["--object-streams=generate", input, out], { okCodes: [0, 3] });
        return { file: out };
      } catch {}
    }
    if (bins.gs) {
      await run("gs", ["-q", "-dNOPAUSE", "-dBATCH", "-dSAFER", "-sDEVICE=pdfwrite", `-sOutputFile=${out}`, input]);
      return { file: out, note: "Rebuilt with Ghostscript." };
    }
    throw new UserError("The file could not be repaired.");
  },

  async ocr(dir, input, o) {
    const langs = (Array.isArray(o.languages) ? o.languages : ["eng"]).filter((l) => ocrLanguages.includes(l)).slice(0, 5);
    if (!langs.length) throw new UserError("Choose at least one installed OCR language.");
    const mode = { skip: "--skip-text", redo: "--redo-ocr", force: "--force-ocr" }[o.mode] ?? "--skip-text";
    const out = join(dir, "out.pdf");
    const args = [mode, "-l", langs.join("+"), "--output-type", "pdf", "--optimize", "1", "--jobs", OCR_JOBS, "--quiet"];
    if (bool(o.deskew) && mode !== "--redo-ocr") args.push("--deskew");
    if (bool(o.rotate)) args.push("--rotate-pages");
    args.push(input, out);
    try {
      await run("ocrmypdf", args, { okCodes: [0, 10] });
    } catch (e) {
      if (e.code === 6) throw new UserError("This PDF already contains text. Choose “Replace existing OCR layer” or “Rasterise & OCR everything”.");
      if (e.code === 8) throw new UserError("This PDF is encrypted. Unlock it first.");
      throw e;
    }
    return { file: out };
  },

  async pdfa(dir, input) {
    const out = join(dir, "out.pdf");
    try {
      await run("ocrmypdf", ["--skip-text", "--tesseract-timeout", "0", "--output-type", "pdfa-2", "--optimize", "0", "--quiet", input, out], { okCodes: [0, 10] });
    } catch (e) {
      if (e.code === 8) throw new UserError("This PDF is encrypted. Unlock it first.");
      throw e;
    }
    return { file: out };
  },
};

async function handleTool(req, res, name) {
  if (!SERVER_TOOLS || !tools[name] || !HANDLERS[name]) return json(res, 404, { error: "This tool is not available on this server." });
  const len = parseInt(req.headers["content-length"] ?? "0", 10);
  if (len > MAX_UPLOAD_MB * 1024 * 1024) return json(res, 413, { error: `File exceeds the ${MAX_UPLOAD_MB} MB limit.` });
  let dir;
  await acquire();
  try {
    const opts = parseOptions(req.headers["x-folio-options"]);
    const body = await readBody(req, MAX_UPLOAD_MB * 1024 * 1024);
    if (body.length < 8 || body.subarray(0, 1024).indexOf("%PDF") === -1) throw new UserError("That does not look like a PDF file.");
    dir = await mkdtemp(join(tmpdir(), TMP_PREFIX));
    const input = join(dir, "in.pdf");
    await writeFile(input, body, { mode: 0o600 });
    const { file, note } = await HANDLERS[name](dir, input, opts);
    const data = await readFile(file);
    const headers = {
      "Content-Type": "application/pdf",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "Content-Disposition": "attachment",
    };
    if (note) headers["X-Folio-Note"] = note.replace(/[^\x20-\x7e]/g, "");
    send(res, 200, data, headers);
  } catch (e) {
    if (e instanceof UserError) return json(res, 400, { error: e.message });
    // Log only the tool and exit status – never file names, content or options.
    console.error(`[${new Date().toISOString()}] ${name} failed: ${e.code ?? ""} ${(e.stderr ?? e.message ?? "").toString().split("\n")[0].slice(0, 200)}`);
    json(res, 500, { error: "Processing failed. The file may be damaged or unsupported." });
  } finally {
    release();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------- server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const path = url.pathname;
  try {
    if (path === "/healthz") return send(res, 200, "ok", { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    if (path === "/api/capabilities" && (req.method === "GET" || req.method === "HEAD")) {
      return json(res, 200, { serverTools: SERVER_TOOLS, tools, ocrLanguages, maxUploadMb: MAX_UPLOAD_MB, version: VERSION });
    }
    const m = path.match(/^\/api\/tools\/([a-z]+)$/);
    if (m) {
      if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
      // Same-origin requests only (blocks other sites from using your instance via the browser).
      const fetchSite = req.headers["sec-fetch-site"];
      if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return json(res, 403, { error: "Cross-origin request refused." });
      return await handleTool(req, res, m[1]);
    }
    if (path.startsWith("/api/")) return json(res, 404, { error: "Not found" });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
    return serveStatic(req, res, path);
  } catch (e) {
    console.error(`[${new Date().toISOString()}] internal error: ${e.message}`);
    if (!res.headersSent) json(res, 500, { error: "Internal error" });
  }
});
server.requestTimeout = JOB_TIMEOUT + 60_000;
server.headersTimeout = 30_000;
server.keepAliveTimeout = 5_000;

server.listen(PORT, HOST, () => {
  console.log(`Folio PDF ${VERSION} listening on http://${HOST}:${PORT}`);
  console.log(`Server tools: ${SERVER_TOOLS ? Object.entries(tools).filter(([, v]) => v).map(([k]) => k).join(", ") || "none (missing binaries)" : "disabled"}`);
  if (ocrLanguages.length) console.log(`OCR languages: ${ocrLanguages.join(", ")}`);
});

for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => process.exit(0)) && setTimeout(() => process.exit(0), 5000).unref());
