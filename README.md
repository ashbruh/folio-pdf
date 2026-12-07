# Folio PDF

A private, self-hosted PDF toolkit with a built-in **redline / document-compare** tool.
Everything that can run in the browser does — your files never leave your device. A handful of
tools that need native software (compression, encryption, OCR) run on *your* server, in a
temporary folder that is deleted the moment the response is sent.

[![Docker image](https://github.com/ashbruh/folio-pdf/actions/workflows/docker.yml/badge.svg)](https://github.com/ashbruh/folio-pdf/actions/workflows/docker.yml)
[![GHCR](https://img.shields.io/badge/ghcr.io-ashbruh%2Ffolio--pdf-2f5bea?logo=docker&logoColor=white)](https://github.com/ashbruh/folio-pdf/pkgs/container/folio-pdf)
![amd64 | arm64](https://img.shields.io/badge/platforms-amd64%20%7C%20arm64-555)
![tracking](https://img.shields.io/badge/tracking-none-12805c)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

```bash
docker run -d --name folio-pdf -p 8080:8080 --read-only --tmpfs /tmp:size=2g ghcr.io/ashbruh/folio-pdf:latest
```

Then open <http://localhost:8080>. For a VPS behind Pangolin, see [Deploy with Docker](#deploy-with-docker).

![Redline: side-by-side compare](docs/redline-side-by-side.png)

<table>
<tr>
<td width="50%"><img src="docs/edit-replace-text.png" alt="Replacing existing text in the editor"><br><sub><b>Edit</b>: replace existing text in place</sub></td>
<td width="50%"><img src="docs/redline-inline.png" alt="Inline redline view"><br><sub><b>Redline</b>: classic inline view</sub></td>
</tr>
</table>

## Features

| | Tool | Where it runs |
|---|---|---|
| ✏️ | **Edit & sign** — **replace existing text** (original glyphs are deleted from the file, new text uses a matching font family, weight, size and colour, and the rest of the line reflows), add text (Unicode), highlights, underline/strike, shapes, arrows, freehand, check/cross/date stamps, images, signatures (draw / type / upload), white-out (also deletes text underneath), undo/redo, works on rotated pages | Browser |
| ⬛ | **True redaction** — draw boxes or *Find & redact* (text, regex, emails, phone numbers, SSNs, card numbers, IBANs). Redacted pages are flattened and the original content is purged from the file | Browser |
| 🔴 | **Redline / Compare** — word-level diff of two PDFs; side-by-side view with highlights, classic inline redline, pixel-level visual diff, change list with navigation (N/P keys), ignore case / punctuation / headers & footers. **Export** a redline report PDF, a side-by-side marked-up PDF, or a CSV change list | Browser |
| 📝 | Fill forms (AcroForm), optional flattening | Browser |
| 🗂️ | Organize pages (drag & drop reorder, rotate, delete, duplicate, blank pages, mix several PDFs), Merge, Split & extract | Browser |
| 🔁 | Images → PDF, PDF → PNG/JPEG (ZIP), Extract text | Browser |
| 🏷️ | Watermark, Page numbers & **Bates numbering** | Browser |
| 🛡️ | Metadata viewer/editor and **Sanitize** (document info, XMP, JavaScript & actions, attachments, private app data, document ID, comments, links, orphaned objects) | Browser |
| 🔒 | Protect (AES-256 + permissions), Unlock | Your server (qpdf) |
| 📦 | Compress (lossless / 300 / 150 / 72 dpi) | Your server (Ghostscript, qpdf) |
| 🔍 | OCR (searchable scans, deskew, auto-rotate; eng, deu, fra, spa, ita, por, nld) | Your server (OCRmyPDF + Tesseract) |
| 🗄️ | Convert to PDF/A-2b, Repair | Your server |

## Privacy model

* **No uploads for browser tools.** PDFs are opened with pdf.js/pdf-lib inside the tab and only ever
  saved back to your own device.
* **No third-party requests.** All JavaScript, fonts, CMaps and WASM decoders are served by the
  container. A strict `Content-Security-Policy` (`default-src 'self'`, `connect-src 'self'`) makes the
  browser refuse anything else.
* **No cookies, accounts, analytics, local storage or service workers.** Close the tab and it's gone.
* **Server tools are stateless.** The file is streamed into a private temp dir (`mode 0600`, on a RAM
  `tmpfs` in the provided compose file), processed, returned and deleted in a `finally` block. Stale
  temp dirs are wiped on start-up. The server never logs file names, contents or options — only a
  one-line error code if a tool fails. Passwords are passed to qpdf via files, not the process list.
* **Only same-origin browser requests** may call the processing API (`Sec-Fetch-Site` check).
* Want zero server involvement? Set `ENABLE_SERVER_TOOLS=false` and the API is switched off entirely.
* Hardened container: runs as non-root, read-only root filesystem, all capabilities dropped,
  `no-new-privileges`, memory and PID limits.

## Deploy with Docker

The image is built by GitHub Actions for `linux/amd64` and `linux/arm64`:

```
ghcr.io/ashbruh/folio-pdf:latest
```

```bash
mkdir folio-pdf && cd folio-pdf
curl -O https://raw.githubusercontent.com/ashbruh/folio-pdf/main/docker-compose.yml
docker compose up -d
```

The compose file attaches the container to an external Docker network called `pangolin` and does
**not** publish a port — Pangolin reaches it over that network. Adjust the network name to whatever
your Pangolin / Newt stack uses (`docker network ls`), or create it with `docker network create pangolin`.

### Expose through Pangolin

**A. Pangolin runs on this VPS (local site)**

1. Make sure `folio-pdf` is on the same Docker network as Pangolin's Traefik/Gerbil containers
   (usually the network from Pangolin's compose file, often named `pangolin`).
2. In the Pangolin dashboard: **Resources → Add Resource → HTTP**, choose a subdomain
   (e.g. `pdf.example.com`) and your *local* site.
3. Add a target: method `http`, host `folio-pdf`, port `8080`.

**B. The VPS is a remote site connected with Newt**

1. Run Newt as a container on the same Docker network as `folio-pdf` (or uncomment the
   `ports:` line in the compose file and target `127.0.0.1:8080` / the host's LAN IP instead).
2. In Pangolin: **Resources → Add Resource → HTTP**, select the Newt site, target
   `http://folio-pdf:8080`.

**Recommended:** keep Pangolin's authentication (SSO / password / PIN) enabled on the resource so
only you can use the instance. Folio has no accounts of its own by design. Pangolin terminates TLS,
so files sent to the server tools are encrypted in transit.

### Configuration

| Variable | Default | Description |
|---|---|---|
| `ENABLE_SERVER_TOOLS` | `true` | `false` disables compress / protect / unlock / OCR / PDF/A / repair — 100 % browser-only |
| `MAX_UPLOAD_MB` | `200` | Largest file accepted by server tools |
| `MAX_CONCURRENT_JOBS` | `2` | Parallel server jobs (others queue) |
| `JOB_TIMEOUT_SECONDS` | `600` | Hard limit per job |
| `OCR_JOBS` | `2` | Threads OCRmyPDF may use per job |
| `PORT` | `8080` | Listen port inside the container |

More OCR languages: build with `--build-arg OCR_LANGS="eng deu fra jpn chi-sim"` (Debian package
suffixes of `tesseract-ocr-*`).

### Update

```bash
docker compose pull && docker compose up -d
```

Tagged releases (`git tag v1.2.0 && git push --tags`) also publish `:1.2.0` and `:1.2` tags.

## How the redline works

1. Text and word positions are extracted from both PDFs with pdf.js; lines are rebuilt, words
   hyphenated across line breaks are re-joined, ligatures/quotes/dashes are normalised.
2. Words are diffed with a Myers diff in a Web Worker (with common prefix/suffix trimming, so
   long, mostly-identical contracts are fast). Tiny unchanged fragments between edits are folded in
   so the redline reads naturally.
3. Changes are mapped back to their exact positions on the original and revised pages.

Scanned documents have no text layer — run **OCR** first, or use the **Visual** tab, which diffs
rendered pages pixel by pixel.

## Development

```bash
cd web && npm install && npm run dev      # Vite dev server, proxies /api to :8080
node server/server.mjs                    # API + static server (needs gs/qpdf/ocrmypdf for server tools)
docker build -t folio-pdf .               # full image
```

## Limitations

* *Replace text* rewrites the page's content stream. Replacement text is set in the closest
  standard PDF font (Helvetica/Arial, Times, Courier, or DejaVu Sans for non-Latin text), not the
  original embedded font. The rest of the line shifts to fit, but text does not wrap onto the next
  line. Text inside scanned images or embedded graphics (form XObjects) cannot be deleted; it is
  covered with white instead and the app tells you so.
* Redacted pages are rasterised (that is what guarantees removal); run OCR afterwards if you need
  them searchable.
* XFA (LiveCycle) forms cannot be filled; AcroForm fields can.
