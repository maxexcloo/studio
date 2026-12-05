ARG STUDIO_BINARY_STAGE=build

# go.mod's go line selects the toolchain.
FROM docker.io/library/golang:alpine AS build
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/ web/
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /studio ./cmd/studio && mkdir -p /data

FROM scratch AS prebuilt
COPY --chmod=755 .studio-ci/studio /studio
COPY .studio-ci/data /data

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
HEALTHCHECK --interval=15s --timeout=4s CMD ["/studio", "healthcheck"]
ENTRYPOINT ["/studio"]
