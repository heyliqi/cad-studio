# ==============================================================================
# CAD Studio Multi-Stage Production Dockerfile (AMD64 & ARM64 Compatible)
# - Stage 1 (web-builder): Builds Vue 3 SPA + stages local offline WASM, Workers & open-source TTF fonts
# - Stage 2 (api-builder): Builds pure-Go static server + modernc.org/sqlite (CGO_ENABLED=0)
# - Stage 3 (runtime): Minimal CPU-only offline-ready runtime with /data persistence & healthcheck
# ==============================================================================

FROM node:24-bookworm-slim AS web-builder
WORKDIR /build

RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-droid-fallback ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@12

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/geometry/package.json ./packages/geometry/package.json
COPY packages/cad-engine/package.json ./packages/cad-engine/package.json
COPY packages/model-engine/package.json ./packages/model-engine/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN pnpm install --frozen-lockfile

COPY scripts ./scripts
COPY packages ./packages
COPY apps/web ./apps/web

RUN pnpm build:web

# ------------------------------------------------------------------------------
FROM golang:bookworm AS api-builder
WORKDIR /src/apps/api

COPY apps/api/go.mod apps/api/go.sum ./
RUN go mod download

COPY apps/api ./
ARG TARGETOS=linux
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH:-$(go env GOARCH)} \
    go build -trimpath -ldflags="-s -w" -o /out/cad-studio-server ./cmd/server

# ------------------------------------------------------------------------------
FROM alpine:3.21 AS runtime
WORKDIR /app

RUN apk add --no-cache ca-certificates tzdata wget \
  && mkdir -p /data /app/web /app/fixtures /app/scripts/converters

COPY --from=api-builder /out/cad-studio-server /app/cad-studio-server
COPY --from=web-builder /build/apps/web/dist /app/web
COPY tests/fixtures /app/fixtures
COPY scripts/converters /app/scripts/converters

ENV TZ=Asia/Shanghai \
    CAD_STUDIO_ADDR=":8080" \
    CAD_STUDIO_DATA_DIR="/data" \
    CAD_STUDIO_WEB_DIR="/app/web" \
    CAD_STUDIO_FIXTURES_DIR="/app/fixtures" \
    CAD_DWG_CONVERTER_CMD="" \
    CAD_AI_MODE="hybrid_auto"

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/v1/health | grep -q '"status":"ok"' || exit 1

ENTRYPOINT ["/app/cad-studio-server"]
