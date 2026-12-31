# syntax=docker/dockerfile:1
ARG STUDIO_BINARY_STAGE=build

FROM docker.io/library/node:26.15.1-alpine AS web
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# A newer go line in go.mod fetches its own toolchain.
FROM docker.io/library/golang:1.27.5-alpine AS build
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY frontend/embed.go frontend/
COPY --from=web /src/dist/ frontend/dist/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /studio ./cmd/studio && mkdir -p /data

FROM scratch AS prebuilt
COPY --chmod=755 .studio-ci/studio /studio
COPY .studio-ci/data /data

# studio-agent (cmd/studio-agent) imports only the standard library and YAML.
FROM docker.io/library/golang:1.27.5-alpine AS agent-build
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd/studio-agent/ cmd/studio-agent/
COPY internal/agent/ internal/agent/
COPY internal/disk/ internal/disk/
COPY internal/updater/ internal/updater/
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /studio-agent ./cmd/studio-agent

# Built with --target agent; a plain build makes Studio, the last stage.
FROM scratch AS agent
COPY --from=agent-build /studio-agent /studio-agent
COPY --from=agent-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY LICENSE NOTICE /
ENV STUDIO_CONTAINER=1
USER 1000:1000
ENTRYPOINT ["/studio-agent"]

FROM ${STUDIO_BINARY_STAGE} AS studio-binary
FROM docker.io/mwader/static-ffmpeg:9.0.2-1 AS ffmpeg

FROM scratch
COPY --from=studio-binary /studio /studio
COPY --from=studio-binary --chown=1000:1000 /data /data
COPY --from=ffmpeg /etc/ssl/cert.pem /etc/ssl/certs/ca-certificates.crt
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg /ffprobe /usr/local/bin/ffprobe
COPY LICENSE NOTICE /
ENV PATH=/usr/local/bin \
    STUDIO_CONTAINER=1
USER 1000:1000
VOLUME ["/data"]
# A --config file that moves the port needs its own check, as config/compose.yaml has.
HEALTHCHECK --interval=15s --timeout=4s CMD ["/studio", "healthcheck"]
ENTRYPOINT ["/studio"]
