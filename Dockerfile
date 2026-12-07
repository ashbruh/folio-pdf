# syntax=docker/dockerfile:1.7

# ---------- 1. build the web app (runs natively on the build host for speed) ----------
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. runtime ----------
FROM node:22-bookworm-slim
ARG OCR_LANGS="eng deu fra spa ita por nld"
ARG VERSION=dev
LABEL org.opencontainers.image.title="Folio PDF" \
      org.opencontainers.image.description="Private, self-hosted PDF editor with redline comparison" \
      org.opencontainers.image.licenses="MIT"

RUN set -eux; \
    langs=""; for l in $OCR_LANGS; do langs="$langs tesseract-ocr-$l"; done; \
    apt-get update; \
    apt-get install -y --no-install-recommends ghostscript qpdf ocrmypdf tesseract-ocr $langs tini ca-certificates; \
    rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*

ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/web \
    APP_VERSION=${VERSION} \
    ENABLE_SERVER_TOOLS=true \
    MAX_UPLOAD_MB=200 \
    MAX_CONCURRENT_JOBS=2 \
    JOB_TIMEOUT_SECONDS=600 \
    TMPDIR=/tmp

WORKDIR /app
COPY server/ /app/server/
COPY --from=web /src/web/dist /app/web

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/server/server.mjs"]
