# Studio

Studio is a clean, fast app for generating and refining images and videos with [Radiance](https://github.com/maxexcloo/radiance), built around what Radiance serves. It is a single Go binary with its installable web app embedded.

<p>
  <img src="frontend/e2e/screenshots/screenshots-desktop/create.png" alt="Studio's composer on desktop" width="62%">
  <img src="frontend/e2e/screenshots/screenshots-phone/viewer.png" alt="Studio's viewer on a phone" width="22%">
</p>

## Run

Studio needs a Radiance server, and ffmpeg for thumbnails and video: `brew install ffmpeg` on macOS or `sudo apt install ffmpeg` on Debian and Ubuntu.

Download the binary for your system from the [latest release](https://github.com/maxexcloo/studio/releases/latest) and run it:

```sh
curl -fLo studio "https://github.com/maxexcloo/studio/releases/latest/download/studio-$(uname -s)-$(uname -m)"
chmod +x studio
./studio
```

Open <http://localhost:8787>. Studio looks for Radiance at <http://localhost:8000>, and asks for another address on first run. It keeps its data in `data`, in the folder it starts from.

[`config/compose.yaml`](config/compose.yaml) runs Studio, Radiance, Redlib and studio-agent from their published images. Copy [`config/.env.example`](config/.env.example) to `config/.env`, fill it in, then run `docker compose -f config/compose.yaml up -d`.

For Kubernetes, Studio's own deployment in [kubelab](https://github.com/maxexcloo/kubelab/tree/main/apps/base/studio) is an example.

studio-agent (`cmd/studio-agent`) is optional and lets administrators manage Radiance's model and LoRA files and fleet file from the app:

- **Compose:** the `agent` service, which `agent.url` names.
- **Kubernetes:** the `ghcr.io/maxexcloo/studio-agent` image beside Radiance with its models mounted, named by `agent.url` and `agent.api-key-env`.
- **One computer:** set `agent.model-dir`, `agent.lora-dir` and `agent.radiance-config`, and Studio runs it itself.

## Configure

Administrators change settings in Settings › Configuration. A `studio.yaml` passed with `--config` sets how Studio runs (listening, data, single sign-on and secrets, named by environment variable) and fixes any setting it names. [`config/studio.example.yaml`](config/studio.example.yaml) lists every key, and `studio --config studio.yaml --check` checks a file.

## Develop

Use [Mise](https://mise.jdx.dev/): `mise run setup`, then `mise run check` for the Go and web checks and `mise run build` for a binary with the web app. `go run ./cmd/fake-radiance` serves images, videos, chat and embeddings on <http://127.0.0.1:8090> without a model or GPU. With a Studio running, `STUDIO_ORIGIN=http://127.0.0.1:8787 npm run dev -w frontend` serves the web app with hot reload. `mise run screenshots` compares key screens with the baseline in [`frontend/e2e/screenshots`](frontend/e2e/screenshots) in the Playwright container (Podman or Docker), and `mise run screenshots:update` regenerates it.

The previous app is archived on the [`archive/pre-rewrite`](https://github.com/maxexcloo/studio/tree/archive/pre-rewrite) branch.

## Credits & Licence

Studio is a hard fork of [HEISS UI](https://github.com/tristmeister/HEISS-UI), based on [J-AI Studio](https://github.com/jasperdevs/J-AI-Studio). Studio is licensed under [AGPL-3.0](LICENSE). The HEISS UI and J-AI Studio code, and the MantineHub theme adapted from RubixCube Innovations, keep their MIT copyright and licence notices in [NOTICE](NOTICE).
