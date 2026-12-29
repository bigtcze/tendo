# Build stages run on the build host's platform; only the final stage is per target platform.
# Build the production frontend; vite writes to /src/backend/internal/platform/webui/dist.
FROM --platform=$BUILDPLATFORM node:26.13.0-bookworm-slim@sha256:add5c17c14752c54d2f3d519ec46a3815684d41c33f198bcb09fb998f7dcbf68 AS web
WORKDIR /src/frontend
COPY api/generated/ /src/api/generated/
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts
COPY frontend/ ./
# TENDO_BUNDLE_LICENSES also makes Vite write licenses.json, its list of the packages in this bundle, for the release SBOM
# (the bundle-licenses stage). The file is moved out of dist, so the embedded files are the same as without it.
RUN TENDO_BUNDLE_LICENSES=true npm run build && mkdir /src/bundle-licenses \
  && mv /src/backend/internal/platform/webui/dist/licenses.json /src/bundle-licenses/ \
  && test -f /src/backend/internal/platform/webui/dist/index.html

# Build using the project-pinned Go toolchain; cross-compile a static binary for the target platform.
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e AS build
ARG TARGETOS
ARG TARGETARCH
# Stripped by default for a reproducible production binary; KEEP_DEBUG_SYMBOLS=true keeps debug information for local diagnostics.
ARG KEEP_DEBUG_SYMBOLS=false
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
# Retry: the Go module proxy can drop streams with transient INTERNAL_ERROR, and go mod download does not retry them.
RUN for i in 1 2 3; do go mod download && exit 0; echo "go mod download failed (attempt $i/3)" >&2; [ "$i" -lt 3 ] && sleep $((i * 5)); done; exit 1
COPY backend/ ./
COPY --from=web /src/backend/internal/platform/webui/dist/ ./internal/platform/webui/dist/
RUN case "$KEEP_DEBUG_SYMBOLS" in false) ldflags='-s -w' ;; true) ldflags='' ;; *) echo "KEEP_DEBUG_SYMBOLS must be true or false, got '$KEEP_DEBUG_SYMBOLS'" >&2; exit 1 ;; esac && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="$ldflags" -o /out/tendo ./cmd/tendo

# Non-final export for the release SBOM: `docker buildx build --target bundle-licenses --output type=local,dest=DIR .`
# writes only licenses.json, from the same web stage as the image. It is not the default target; the final stage is.
FROM scratch AS bundle-licenses
COPY --from=web /src/bundle-licenses/licenses.json /licenses.json

# The binary is static (CGO_ENABLED=0), so the runtime needs no C library or OpenSSL: static-debian13 carries base files,
# CA certificates, /etc/passwd for the nonroot user and tzdata, which keeps OS-package vulnerabilities out of the image.
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /out/tendo /tendo
COPY --from=build /usr/local/go/lib/time/zoneinfo.zip /usr/local/go/lib/time/zoneinfo.zip
ENV ZONEINFO=/usr/local/go/lib/time/zoneinfo.zip
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/tendo"]
