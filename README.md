# Studio

Studio is a clean, fast app for generating and refining images, videos and audio with [Radiance](https://codeberg.org/StillDeadcode/radiance), built around what Radiance serves. It is a single Go binary with its installable web app embedded.

## Features

- **Images, Videos & Audio:** generate, edit, compare and organise media, with a Library of models, LoRAs, styles and guides.
- **Iterate:** refine a result step by step, each step building on the last.
- **Chat:** talk to local or cloud models that can generate and edit media.
- **Dream:** new images and videos made while Radiance is idle, guided by what you like.
- **Civitai & Reddit:** browse, search and save posts, then import media, reuse prompts or install LoRAs.
- **Performance:** each model's speed and reliability, BetterBench and QualityBench runs, and optional cloud metrics from a [Bifrost](https://github.com/maximhq/bifrost) gateway.

Chat, Compare, notifications and share links are plugins that run unless turned off. Civitai, cloud models, Dream, MCP, Reddit and Taste start turned off, and Dream also needs Taste.

## Screenshots

|         | Light                                                                   | Dark                                                           |
| ------- | ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| Desktop | ![The gallery on desktop](docs/screenshots/desktop-light/images.png)    | ![The same in dark](docs/screenshots/desktop-dark/images.png)  |
| Tablet  | ![The composer on a tablet](docs/screenshots/tablet-light/composer.png) | ![The same in dark](docs/screenshots/tablet-dark/composer.png) |
| Phone   | ![Dream on a phone](docs/screenshots/phone-light/dream.png)             | ![The same in dark](docs/screenshots/phone-dark/dream.png)     |

[`docs/screenshots`](docs/screenshots) holds the gallery, viewer, composer and Dream on each, taken by `mise run tour` from the fake Radiance's one sample picture.

## Run

Studio needs a Radiance server, and ffmpeg for thumbnails and video: `brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Debian and Ubuntu or `winget install ffmpeg` on Windows.

Download the binary for your system from the [latest release](https://github.com/maxexcloo/studio/releases/latest) and run it:

```sh
curl -fLo studio "https://github.com/maxexcloo/studio/releases/latest/download/studio-$(uname -s)-$(uname -m)"
chmod +x studio
./studio
```

On Windows, download [`studio-Windows-x86_64.exe`](https://github.com/maxexcloo/studio/releases/latest/download/studio-Windows-x86_64.exe) and run it.

Open <http://localhost:8787>. Studio looks for Radiance at <http://localhost:8000>, and asks for another address on first run. It keeps its data in `data`, in the folder it starts from.

With Docker, run the published image on the host's network, since single-user mode answers only this computer:

```sh
docker run -d --name studio --network host -v studio-data:/data ghcr.io/maxexcloo/studio:latest
```

[`config/compose.yaml`](config/compose.yaml) runs Studio, Radiance and studio-agent from their published images. Copy [`config/.env.example`](config/.env.example) to `config/.env`, fill it in, then run `docker compose -f config/compose.yaml up -d` and open <http://localhost:8787>, where the first visit sets up Studio's administrator.

For Kubernetes, [`config/kubernetes.yaml`](config/kubernetes.yaml) runs Studio beside a Radiance already in the cluster, and Studio's own deployment in [kubelab](https://github.com/maxexcloo/kubelab/tree/main/apps/base/studio) is a fuller example.

| Sample                                                                                       | Sign-In                 | Cloud Models | studio-agent                            |
| -------------------------------------------------------------------------------------------- | ----------------------- | ------------ | --------------------------------------- |
| The binary or `docker run`, with no file                                                     | None, for this computer | Off          | Run by Studio, once its folders are set |
| [`config/compose.yaml`](config/compose.yaml) with [`config/studio.yaml`](config/studio.yaml) | Usernames and passwords | Off          | Its own container                       |
| [`config/kubernetes.yaml`](config/kubernetes.yaml)                                           | Single sign-on          | On           | Optional                                |

Podman takes the same commands as Docker (`podman run`, `podman compose`).

studio-agent (`cmd/studio-agent`) is optional and lets administrators manage Radiance's model and LoRA files and fleet file from the app:

- **Compose:** the `agent` service, which `agent.url` names.
- **Kubernetes:** the `ghcr.io/maxexcloo/studio-agent` image beside Radiance with its models mounted, named by `agent.url` and `agent.api-key-env`, as the end of `config/kubernetes.yaml` shows.
- **One computer:** set `agent.model-dir`, `agent.lora-dir` and `agent.radiance-config`, and Studio runs it itself.

## Configure

Administrators change settings in Settings › Admin and turn plugins on in its Plugins section. A `studio.yaml` passed with `--config` sets how Studio runs (listening, data, single sign-on and secrets, named by environment variable) and fixes any setting it names. [`config/studio.example.yaml`](config/studio.example.yaml) lists every key, and `studio --config studio.yaml --check` checks a file. With local accounts, `studio --config studio.yaml create-admin <username>` makes the first administrator without a browser, reading the password from `STUDIO_ADMIN_PASSWORD` or its input. With single sign-on, turning on `auth.password-sign-in` lets that administrator sign in at `/sign-in?password=1` while the identity provider is out.

- **Reddit** needs a [Redlib](https://github.com/redlib-org/redlib) instance with RSS enabled (`plugins.reddit.redlib-url`).
- **Benchmarks** run from Settings › Admin › Performance where `betterbench` or `qualitybench` is installed beside Studio or runs as an HTTP sidecar (`benchmarks`).
- **Bifrost metrics** come from the Cloud plugin's chat gateway (`plugins.cloud.chat.metrics-url`).

## Use From Other Apps

Turn on the MCP plugin (`plugins.mcp` with `signing-key-env` in `studio.yaml`), then make a token in Settings › You › MCP. Studio's endpoint is `<its address>/mcp`, and each client sends the token as a bearer token.

LibreChat, in `librechat.yaml`:

```yaml
mcpServers:
  studio:
    type: streamable-http
    url: https://studio.example.com/mcp
    serverInstructions: true
    headers:
      Authorization: "Bearer ${STUDIO_MCP_TOKEN}"
    requestHeaders:
      X-Studio-Conversation-Id: "{{LIBRECHAT_BODY_CONVERSATIONID}}"
      X-Studio-Turn-Id: "{{LIBRECHAT_BODY_PARENTMESSAGEID}}"
```

The two `X-Studio` headers are optional, for any client: they file each conversation's results as their own run, and without them a client's work is filed under its token.

Open WebUI: in Admin Settings › External Tools, add a server of type MCP (Streamable HTTP) with the URL above, Auth set to Bearer and the token.

## Develop

Use [Mise](https://mise.jdx.dev/) for the tools and tasks. Studio runs in single-user mode, with no sign-in, unless `studio.yaml` says otherwise:

```sh
mise run setup
mise run build
go run ./cmd/fake-radiance
./studio
STUDIO_ORIGIN=http://127.0.0.1:8787 npm run dev --prefix frontend
```

Run the last three in their own terminals. `fake-radiance` serves images, videos, chat and embeddings without a model or GPU; give Studio its address, <http://127.0.0.1:8090>, on first run. The last serves the web app with hot reload.

`go vet ./... && go test -vet=off ./...` runs the Go checks, `npm run check && npm test` in `frontend` the web checks, and `mise run browser` the browser specs in the Playwright container (Podman or Docker).

## Credits & Licence

Studio is a hard fork of [HEISS UI](https://github.com/tristmeister/HEISS-UI), based on [J-AI Studio](https://github.com/jasperdevs/J-AI-Studio). Studio is licensed under [AGPL-3.0](LICENSE). The HEISS UI and J-AI Studio code keeps its MIT copyright and licence notice in [NOTICE](NOTICE). Studio's typeface is [Mona Sans](https://github.com/github/mona-sans) by GitHub, under the SIL Open Font License, also in [NOTICE](NOTICE). The Civitai and Reddit logos are trademarks of their owners, used only to identify those sites.
