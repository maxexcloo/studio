ARG STUDIO_BINARY_STAGE=build

# go.mod's go line selects the toolchain.
FROM docker.io/library/golang:alpine AS build
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY frontend/embed.go frontend/
COPY frontend/dist/ frontend/dist/
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /studio ./cmd/studio && mkdir -p /data

FROM scratch AS prebuilt
COPY --chmod=755 .studio-ci/studio /studio
COPY .studio-ci/data /data

# The downloader sidecar (cmd/studio-downloader) imports only the standard library.
FROM docker.io/library/golang:alpine AS downloader-build
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
COPY cmd/studio-downloader/ cmd/studio-downloader/
COPY internal/downloader/ internal/downloader/
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /studio-downloader ./cmd/studio-downloader

# Built with --target downloader; a plain build makes Studio, the last stage.
FROM scratch AS downloader
COPY --from=downloader-build /studio-downloader /studio-downloader
COPY --from=downloader-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY LICENSE NOTICE /
USER 1000:1000
ENTRYPOINT ["/studio-downloader"]

FROM ${STUDIO_BINARY_STAGE} AS studio-binary
FROM docker.io/mwader/static-ffmpeg:9.0.2-1 AS ffmpeg

FROM scratch
COPY --from=studio-binary /studio /studio
COPY --from=studio-binary --chown=1000:1000 /data /data
COPY --from=ffmpeg /etc/ssl/cert.pem /etc/ssl/certs/ca-certificates.crt
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=ffmpeg /ffprobe /usr/local/bin/ffprobe
COPY LICENSE NOTICE /
ENV PATH=/usr/local/bin
USER 1000:1000
VOLUME ["/data"]
ENTRYPOINT ["/studio"]
CMD ["--help"]
