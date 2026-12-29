#!/bin/sh
# Builds Studio on the host and runs Playwright with the given arguments in the Playwright image
# that matches the lockfile, so local runs and CI render identically.
# With STUDIO_PREBUILT=1 it runs the binaries already in .studio-ci/e2e, which CI builds once for every job.
set -eu
cd "$(dirname "$0")/../.."
if [ "${STUDIO_PREBUILT:-}" != 1 ] || [ ! -x .studio-ci/e2e/studio ] || [ ! -x .studio-ci/e2e/fake-radiance ]; then
  npm run build --prefix frontend
  CGO_ENABLED=0 GOOS=linux go build -trimpath -o .studio-ci/e2e/studio ./cmd/studio
  CGO_ENABLED=0 GOOS=linux go build -trimpath -o .studio-ci/e2e/fake-radiance ./cmd/fake-radiance
fi
version="$(cd frontend && node -p 'require("@playwright/test/package.json").version')"
engine="$(command -v podman || command -v docker)"
exec "$engine" run --rm --init --ipc=host --security-opt label=disable \
  -e CI -e FAKE_RADIANCE_BINARY=/work/.studio-ci/e2e/fake-radiance -e STUDIO_BINARY=/work/.studio-ci/e2e/studio \
  -v "$PWD:/work" -w /work/frontend "mcr.microsoft.com/playwright:v$version-noble" \
  npx playwright test "$@"
