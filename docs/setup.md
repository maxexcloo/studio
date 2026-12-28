# Setup

Step-by-step installation, deployment, upgrades, backups and integrations for Studio. See [`features.md`](features.md) for what Studio does, [`configuration.md`](configuration.md) for every setting and environment variable, and [`troubleshooting.md`](troubleshooting.md) when something goes wrong.

- [Prerequisites](#prerequisites)
- [Choose a Deployment](#choose-a-deployment)
- [Single Binary](#single-binary)
- [Docker or Podman](#docker-or-podman)
- [Docker Compose](#docker-compose)
- [Kubernetes](#kubernetes)
- [First Visit](#first-visit)
- [Separate Text & Media Servers](#separate-text--media-servers)
- [Accounts & Single Sign-On](#accounts--single-sign-on)
- [Reverse Proxy & HTTPS](#reverse-proxy--https)
- [studio-agent](#studio-agent)
- [Use From Other Apps](#use-from-other-apps)
- [Words Studio Refuses](#words-studio-refuses)
- [Upgrades & Backups](#upgrades--backups)
- [Local Development](#local-development)

## Prerequisites

- **Radiance:** a running [Radiance](https://codeberg.org/StillDeadcode/radiance) server with at least one image model configured.
- **ffmpeg & ffprobe:** required for thumbnails and video tools when running the bare binary. Studio's container images already bundle both.
  - macOS: `brew install ffmpeg`
  - Debian / Ubuntu: `sudo apt install ffmpeg`
  - Fedora: `sudo dnf install ffmpeg`
  - Windows: `winget install ffmpeg`

## Choose a Deployment

| Option                                                                                      | Sign-In                 | Cloud Models | studio-agent                                  |
| ------------------------------------------------------------------------------------------- | ----------------------- | ------------ | --------------------------------------------- |
| Single binary or `docker run` (no config file)                                              | None (this computer)    | Off          | Built-in once `agent.model-dir` is configured |
| [`config/compose.yaml`](../config/compose.yaml) with [`studio.yaml`](../config/studio.yaml) | Usernames and passwords | Off          | Dedicated container                           |
| [`config/kubernetes.yaml`](../config/kubernetes.yaml)                                       | OIDC single sign-on     | On           | Optional Deployment in Radiance's namespace   |

## Single Binary

Download the static binary for your platform from the [latest release](https://github.com/maxexcloo/studio/releases/latest):

| Platform              | Studio Asset                | Studio Agent Asset                |
| --------------------- | --------------------------- | --------------------------------- |
| Linux (x86_64)        | `studio-Linux-x86_64`       | `studio-agent-Linux-x86_64`       |
| Linux (ARM64)         | `studio-Linux-aarch64`      | `studio-agent-Linux-aarch64`      |
| macOS (Intel)         | `studio-Darwin-x86_64`      | `studio-agent-Darwin-x86_64`      |
| macOS (Apple Silicon) | `studio-Darwin-arm64`       | `studio-agent-Darwin-arm64`       |
| Windows (x86_64)      | `studio-Windows-x86_64.exe` | `studio-agent-Windows-x86_64.exe` |

Each release also includes `SHA256SUMS` to verify your download (`sha256sum -c SHA256SUMS --ignore-missing`).

On Linux and macOS:

```sh
curl -fLo studio "https://github.com/maxexcloo/studio/releases/latest/download/studio-$(uname -s)-$(uname -m)" && chmod +x studio && ./studio
```

Without a `--config` file, Studio listens on `127.0.0.1:8787` in single-user mode, stores its database and media in `./data`, and opens at <http://localhost:8787>. Pass `--config studio.yaml` to run with a configuration file, or `--config studio.yaml --check` to validate a file without starting the server.

## Docker or Podman

Studio's container image (`ghcr.io/maxexcloo/studio:latest`) is a minimal `scratch` image containing Studio, static `ffmpeg` and `ffprobe`, CA certificates and a built-in healthcheck. It runs as UID/GID `1000:1000` and stores data in `/data`. Podman uses the same commands (`podman run`, `podman compose`).

**Single-user mode on this computer:**

```sh
docker run -d --name studio --network host -v studio-data:/data ghcr.io/maxexcloo/studio:latest
```

`--network host` is needed for single-user mode so loopback requests reach Studio and Studio can reach a local Radiance at `http://localhost:8000`.

**Multi-user mode with a config file:**

```sh
docker run -d --name studio -p 8787:8787 -v studio-data:/data -v ./studio.yaml:/etc/studio/studio.yaml:ro --env-file .env ghcr.io/maxexcloo/studio:latest --config /etc/studio/studio.yaml
```

If you bind-mount a host directory to `/data`, ensure UID/GID `1000:1000` can write to it (or pass `--user`).

## Docker Compose

[`config/compose.yaml`](../config/compose.yaml) runs Radiance, `studio-agent` and Studio together using [`config/studio.yaml`](../config/studio.yaml) with local username/password accounts.

1. Copy [`config/.env.example`](../config/.env.example) to `config/.env`.
2. Fill in `RADIANCE_MODELS`, `RADIANCE_CHAT_TEMPLATES`, `RENDER_GID`, `VIDEO_GID` and two random keys generated with `openssl rand -hex 32` for `STUDIO_RADIANCE_API_KEY` and `STUDIO_AGENT_API_KEY`.
3. Adjust the `radiance` service's GPU device settings if needed (the sample is configured for AMD ROCm with `/dev/kfd` and `/dev/dri`; follow Radiance's documentation for NVIDIA or other hardware).
4. Start the stack:

   ```sh
   docker compose -f config/compose.yaml up -d
   ```

Open <http://localhost:8787> to create the first administrator and walk through setup.

## Kubernetes

[`config/kubernetes.yaml`](../config/kubernetes.yaml) deploys Studio with OIDC single sign-on, the Cloud plugin and an optional `studio-agent` beside a Radiance instance already running in the cluster.

1. Edit the hostnames, OIDC issuer/client ID, `radiance.url` and optional `agent` / `plugins.cloud` blocks in [`config/kubernetes.yaml`](../config/kubernetes.yaml).
2. Create a `studio.env` file containing `STUDIO_RADIANCE_API_KEY`, `STUDIO_AUTH_CLIENT_SECRET`, and (if enabled) `STUDIO_AGENT_API_KEY` and `STUDIO_CLOUD_API_KEY`.
3. Create the namespace, secrets and resources:

   ```sh
   kubectl create namespace studio
   kubectl -n studio create secret generic studio --from-env-file=studio.env
   kubectl -n radiance create secret generic studio-agent --from-literal=STUDIO_AGENT_API_KEY=<same-key>
   kubectl -n studio apply -f config/kubernetes.yaml
   ```

   Skip the `studio-agent` secret and remove the `agent` block and bottom Deployment/Service if you do not need file management.

4. Expose the `studio` Service (port `8787`) over HTTPS at `server.public-url` via your Ingress or Gateway.

Keep `replicas: 1` with `strategy: Recreate` because Studio writes to a single SQLite database on its PersistentVolumeClaim.

## First Visit

A new Studio opens its 5-step guided setup (**Set Up Studio**) for its first administrator. Every step can be skipped, saves as you go, and corresponds to its regular screen in Administration:

1. **Your Account:** shows your administrator account, sign-in mode and address. With `auth.mode: local`, you create the first administrator just before this step.
2. **Connect Radiance:** detects `http://localhost:8000` or `http://radiance:8000` and tests the connection before saving. Failures explain the exact reason (nothing answers, host not found, key required or key refused).
3. **Choose Models:** sets default image, video and text models for new work, plus the assistant, vision and embedding models Studio uses. Studio pre-selects ready models from Radiance where available.
4. **Choose Plugins:** enables or disables compiled-in plugins and shows any required setting or environment variable an off plugin needs. Changing plugins restarts Studio automatically (taking a few seconds).
5. **Make a First Picture:** runs a sample or custom prompt and takes you to Images to watch it generate.

Reopen the wizard any time from **Administration › Upkeep › Set Up Studio**, and download your effective non-default settings (without secrets) as a `studio.yaml` file via **Administration › Upkeep › Export Settings**. Studio loads settings in strict order — **environment variables (`STUDIO_<KEY>`) › `studio.yaml` › in-app settings › defaults** — so values set by environment variables or a read-only `studio.yaml` appear locked, while a writable `studio.yaml` updates in place.

A few items always live outside the app because they hold secrets or external services:

- Radiance itself (with at least one image model) and `ffmpeg`.
- `data-dir` (set via `STUDIO_DATA_DIR` or `studio.yaml`) and reverse-proxy HTTPS when other devices access Studio.
- Secret keys in environment variables (never in YAML or SQLite): `STUDIO_RADIANCE_API_KEY`, `STUDIO_CIVITAI_API_KEY`, `STUDIO_CLOUD_API_KEY`, `STUDIO_MCP_SIGNING_KEY`, `STUDIO_SHARES_SIGNING_KEY` and others listed in [`configuration.md`](configuration.md#environment-variables). Generate signing keys with `openssl rand -hex 32`.
- A [Redlib](https://github.com/redlib-org/redlib) instance with RSS enabled if you turn on the Reddit plugin.

## Separate Text & Media Servers

If you run text/embedding models on a separate GPU or host from your image and video models (such as a second Radiance instance, llama.cpp or vLLM), set `radiance.text-url` in `studio.yaml` (or **Administration › Connections › Text Server URL**) — and `STUDIO_RADIANCE_TEXT_API_KEY` if that server requires a key:

```yaml
radiance:
  url: http://media-host:8000
  text-url: http://text-host:8001
```

Studio keeps image, video, audio and upscale generation on `radiance.url`, routes chat, vision and local embedding requests to `radiance.text-url`, merges both servers' models and tests both connections in **Administration › Connections**. If you prefer a hosted OpenAI-compatible text gateway without enabling cloud image or video models, enable `plugins.cloud` with only `plugins.cloud.chat.url` and `STUDIO_CLOUD_CHAT_API_KEY` set (leaving `plugins.cloud.url` unset).

## Accounts & Single Sign-On

- **Local accounts (`auth.mode: local`):** create the first administrator on first visit in the browser, or headlessly before exposing Studio:

  ```sh
  STUDIO_ADMIN_PASSWORD='your-password' studio --config studio.yaml create-admin alice
  ```

  Without `STUDIO_ADMIN_PASSWORD`, `create-admin` reads the password from standard input.

- **OIDC single sign-on (`auth.mode: oidc`):** serve Studio over HTTPS at `server.public-url` and register `<server.public-url>/api/auth/callback` as an allowed redirect URI at your identity provider. Set `auth.admin-group` or `auth.admin-subject` so your account becomes administrator on first sign-in.
- **Emergency password sign-in:** setting `auth.password-sign-in: true` alongside `auth.mode: oidc` allows an administrator created with `studio create-admin` to sign in at `/sign-in?password=1` if your identity provider is unavailable.

## Reverse Proxy & HTTPS

Studio does not terminate TLS itself. Whenever Studio is reached from another computer — and always for OIDC single sign-on or Web Push notifications — place it behind an HTTPS reverse proxy (Caddy, Nginx, Traefik, or a Kubernetes Ingress) and set `server.public-url` to the exact `https://` origin browsers use.

- **Server-Sent Events (SSE):** Studio streams live generation progress, chat replies and UI updates over `GET /api/events` (with `X-Accel-Buffering: no` and `Cache-Control: no-store, no-transform`, sending heartbeats every 15 seconds). Ensure your proxy does not buffer SSE responses and does not drop long-lived streams on a short idle read timeout. WebSockets are not required.
- **Upload Size Limits:** Studio accepts files up to 128 MiB each (up to 512 MiB for multi-file imports, and 32 MiB for generation requests). Raise your proxy's maximum request body size accordingly (for example, `client_max_body_size 512m;` in Nginx) so video and folder imports do not fail with HTTP 413.
- **Sign-In Proxies:** a proxy that asks for its own sign-in (Cloudflare Access, oauth2-proxy) can sit in front of Studio. When its session ends, Studio takes the browser through `GET /api/auth/return`, which must reach the proxy's login like any other address, and back to the page it was on.
- **Health Endpoints:** `GET /api/ping` returns HTTP 200 while the server is up; `GET /api/ready` returns HTTP 200 when Studio's data folder is writable (and HTTP 503 otherwise).

## studio-agent

`studio-agent` (`cmd/studio-agent`) is optional. It enables **Administration › Files**, Library downloads from Hugging Face and Civitai, and live editing of Radiance's `radiance.yaml` fleet file. Choose one mode — never set both `agent.url` and `agent.model-dir`:

- **Built-in (same host as Radiance):** set `agent.model-dir`, `agent.lora-dir` and optionally `agent.radiance-config` in `studio.yaml` or Administration › Connections. Studio manages downloads directly and reads `STUDIO_AGENT_HF_TOKEN` and `STUDIO_AGENT_CIVITAI_TOKEN` if set.
- **Standalone (separate container or host beside Radiance):** run the `ghcr.io/maxexcloo/studio-agent:latest` image or `studio-agent` binary with access to Radiance's model directory:

  ```sh
  studio-agent --listen :8790 --model-dir /models --lora-dir /models/loras --radiance-config /models/radiance.yaml --key-env STUDIO_AGENT_API_KEY
  ```

  Repeat `--model-dir` for models on more than one disk (`--model-dir /models --model-dir /models-fast`); see [Models on Several Disks](#models-on-several-disks). Other optional flags: `--hf-token-env`, `--civitai-token-env` and `--max-bytes` (default 256 GiB). Standalone `studio-agent` binaries also support `studio-agent update` (`--check`, `--force`) and `studio-agent version`. Point Studio at it with `agent.url` and the same `STUDIO_AGENT_API_KEY`. Run `studio-agent` on a private network reachable only by Studio, with file ownership matching Radiance's models volume.

### Models on Several Disks

Radiance loads a model from any path in `radiance.yaml`, so models can be spread over several disks: the folder in `agent.model-dir` (or the first `--model-dir`) takes downloads by default, and `agent.extra-model-dirs` (or each further `--model-dir`) adds the others.

- Mount every folder at the same path in Radiance and `studio-agent`, as `radiance.yaml` names models by full path. Radiance doesn't open model files when it reloads, so a folder only `studio-agent` can see shows up as a model that fails to load.
- **Administration › Files** shows each disk's free space and which one a model is on. New models offer a choice of disk.
- A model's **Move to …** copies it, reads the copy back, points its `radiance.yaml` entries at it and has Radiance reload, then removes the old file. If anything fails, the old file and its entries stay. A loaded model is unloaded by the reload and loads from the new disk when next used.
- Moving needs `radiance-config`, and a model file name is used once across all the folders.

## Use From Other Apps

To connect external MCP clients to Studio:

1. Set `STUDIO_MCP_SIGNING_KEY` to at least 32 random bytes (`openssl rand -hex 32`) and restart Studio.
2. Turn on **MCP** in **Administration › Plugins** and restart Studio.
3. Create a named token in **Settings › MCP** and copy your endpoint URL (`<public-url>/mcp`).

Clients connect over Streamable HTTP with `Authorization: Bearer <token>`.

- **Claude Desktop:** add a custom remote MCP connector pointing to `<public-url>/mcp` with your Bearer token (or bridge it via a Streamable HTTP MCP proxy if your client version requires local stdio configuration).
- **LibreChat** (in `librechat.yaml`):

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

  The two `X-Studio-*` headers are optional for any client: they group each conversation's outputs as their own run in the gallery (up to 128 letters, digits, dots, dashes or underscores). Without them, a client's runs group under its token.

- **Open WebUI:** open **Admin Settings › External Tools**, add a server of type **MCP (Streamable HTTP)** with URL `<public-url>/mcp`, Auth set to **Bearer**, and paste your token.

## Words Studio Refuses

Studio refuses sexual work that plainly names someone under 18 ([Safety](features.md#safety)). Its words are in [`internal/safety/words.yaml`](../internal/safety/words.yaml), which also explains how an entry is written. To change them on your server, name a file with `safety.words-file` in `studio.yaml`; a relative path starts from `studio.yaml`'s folder. Your changes join the defaults, so new defaults still arrive with updates:

```yaml
add:
  sexual: [another-term, "sha256:0123456789abcdef"] # Plain or hashed
  exceptions: [school of fish, baby <animal>]
  groups: { animal: [otter] }
remove:
  sexual: [example-term]
```

Both parts take `sexual`, `under-18`, `ages`, `unless-adult`, `exceptions` and `groups`. Restart Studio after an edit. A file Studio can't read stops it starting, as does one that leaves nothing in `sexual`, `under-18` or `ages`; `--check` reports either.

## Upgrades & Backups

- **Upgrades:** Studio runs database migrations automatically on startup, first copying the database beside itself when an upgrade brings any (see [Going Back to an Older Version](#going-back-to-an-older-version)). Unfinished Radiance jobs resume automatically. Connected browsers see an update banner (`A new version of Studio is ready`) and can refresh or use **Administration › About › Reload Studio**.
  - **Standalone binaries:** configure `updates.mode` (`off`, `check` (default), or `auto`) in `studio.yaml`, `STUDIO_UPDATES_MODE`, or **Administration › Upkeep › Updates**. In `check` mode, Studio checks GitHub Releases periodically, shows an administrator update banner (`Studio <version> is available.`) when a release is ready, and offers one-click **Update** with a release notes link; in `auto` mode, it downloads the matching release, verifies its `SHA256SUMS` entry, runs a self-check, replaces the binary and restarts once no jobs are running and Studio is idle. You can also run `./studio update` (`--check` or `--force`) and `./studio version` from the command line, and standalone `studio-agent` binaries support `./studio-agent update` (`--check` or `--force`) and `./studio-agent version`.
  - **Containers:** self-updates are automatically disabled inside containers; pull the newer container image (`ghcr.io/maxexcloo/studio:latest` or a pinned release tag) and restart.
- **Backups:** all persistent state lives in `data-dir` (`/data` in containers):
  - `studio.sqlite` — Studio's SQLite database (in WAL mode). Back it up either while Studio is stopped (copying `studio.sqlite`, `studio.sqlite-wal` and `studio.sqlite-shm` together) or online with `sqlite3 /path/to/data/studio.sqlite ".backup /path/to/studio-backup.sqlite"`.
  - `studio/` — generated and imported media files and thumbnails.
  - Generated key files in `data-dir` (used for Web Push subscriptions and encrypted user Civitai keys).

  Also back up your `studio.yaml` and secret environment variables — especially `STUDIO_MCP_SIGNING_KEY` and `STUDIO_SHARES_SIGNING_KEY`, so existing tokens and share links keep their reveal/copy capability.

### Going Back to an Older Version

An older Studio opens a newer one's database unless the upgrade migrated it. If it did, the older one stops with `Studio has migrations this Studio binary does not know` and names the copy it can use.

Studio makes that copy before an upgrade's first migration, as `studio-schema-<version>-<migrations>.sqlite` in `data-dir`, and keeps the newest two. Each needs as much free space as the database; without it, or if the copy fails, Studio stops before changing anything and says why.

**Anything made since the copy is lost from the gallery**, along with ratings, chats and settings changed since. New media files stay in `studio/` but nothing lists them. To keep that work, run the newer version again instead. To go back:

1. Stop Studio, and turn off `updates.mode: auto` so it doesn't upgrade again.
2. In `data-dir`, move `studio.sqlite`, `studio.sqlite-wal` and `studio.sqlite-shm` (those that exist) into another folder, so you can return to them.
3. Copy the file the message names to `studio.sqlite`, owned by the user Studio runs as.
4. Start the older version.

## Native App on TestFlight

The `Apple` workflow uploads the app for iPhone, iPad and Mac to internal testers when run by hand on `main` with **Upload to TestFlight** ticked. The upload is skipped until all of these exist:

- A paid Apple Developer team, with an App Store Connect app record for `com.excloo.studio` covering iOS and macOS.
- Repository secrets `APPLE_TEAM_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_ID` and `APP_STORE_CONNECT_KEY` (the whole `.p8` file). The key needs the Admin role, as Xcode makes the certificates and profiles with it.

## Local Development

Use [Mise](https://mise.jdx.dev/) to install the Go, Node and `ffmpeg` toolchain and run project tasks. Studio starts in single-user mode with no sign-in unless `--config` says otherwise:

```sh
mise run setup
mise run build
go run ./cmd/fake-radiance
./studio
STUDIO_ORIGIN=http://127.0.0.1:8787 npm run dev --prefix frontend
```

Run the last three commands in separate terminals. `fake-radiance` serves fixture images, videos, chat and embeddings without a GPU — enter `http://127.0.0.1:8090` in the setup wizard. The Vite dev server reloads frontend changes live.

Run `mise run check` for all Go, contract, lint, format and frontend unit checks, and `mise run browser` to run the Playwright browser specs in a container (Podman or Docker).
