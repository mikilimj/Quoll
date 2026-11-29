# syntax=docker/dockerfile:1
ARG NODE_VERSION=26.13.1
ARG GO_VERSION=1.27.4

FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
    && pnpm install --frozen-lockfile
COPY web/ ./
COPY shared/ ../shared/
RUN pnpm exec vite build --outDir ../server/internal/server/dist --emptyOutDir

FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-bookworm AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
ENV GOTOOLCHAIN=local CGO_ENABLED=0
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
COPY --from=web /src/server/internal/server/dist/ internal/server/dist/
RUN mkdir -p -m 0700 /data-volume/data \
    && GOOS="$TARGETOS" GOARCH="$TARGETARCH" go build -trimpath -tags webassets \
       -ldflags "-s -w -X main.version=$VERSION" -o /quoll ./cmd/quoll

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
ARG VERSION=dev
ARG SOURCE=https://github.com/mikilimj/Quoll
LABEL org.opencontainers.image.source=$SOURCE org.opencontainers.image.version=$VERSION
COPY --from=build --chown=65532:65532 /data-volume/ /
COPY --from=build /quoll /usr/local/bin/quoll
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data AUTH=on
USER 65532:65532
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=3 CMD ["/usr/local/bin/quoll", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/quoll"]
