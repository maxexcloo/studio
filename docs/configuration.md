# Configuration

Studio runs with sensible defaults and no configuration file. Pass `--config studio.yaml` to use a YAML file; [`config/studio.example.yaml`](../config/studio.example.yaml) is generated directly from the codebase and lists every key.

## Precedence

Every scalar and list setting resolves in the same four-tier order (highest to lowest):

1. **Environment variables (`STUDIO_<KEY>`):** replace dots and hyphens in the dotted key with underscores and prefix `STUDIO_` — for example `STUDIO_SERVER_PORT`, `STUDIO_RADIANCE_URL`, `STUDIO_PLUGINS_CLOUD_ENABLED`, or comma-separated lists like `STUDIO_PLUGINS_CLOUD_MEDIA_HOSTS=a.example.org,b.example.org`. Always overrides file and in-app values, and shows locked in Administration.
2. **Config file (`studio.yaml`):** overrides in-app settings and defaults. When `studio.yaml` is writable on disk (not a read-only mount such as a Kubernetes ConfigMap), editing any setting in Administration writes directly back to `studio.yaml` while preserving comments, and resetting clears it from both `studio.yaml` and SQLite. When `studio.yaml` is read-only, keys set in the file stay locked and only **App** keys left unset can be edited in SQLite.
3. **In-app settings (SQLite):** changes made in Administration or Set Up Studio when no writable `studio.yaml` is used (or for unset **App** keys alongside a read-only `studio.yaml`). Without `--config`, every setting except `data-dir` can be configured in-app and persists across restarts.
4. **Defaults:** built-in defaults defined on each setting.

- **Live vs restart:** `radiance.gpu-use`, `updates.mode` and every `models.` key except `models.embedding` apply immediately; other changes apply after restarting Studio.
- **Settings that left the app:** retries, pauses after failures (`generation.retry-attempts`, `generation.retry-delay-seconds`, `generation.pause-after-failures`, `generation.pause-minutes`) and separate hours for captions, embeddings and Dream reviews (`background.captions-window`, `background.embeddings-window`, `background.dream-reviews-window`) are set only in `studio.yaml` or by environment variable. A value an administrator saved in the app before goes on applying: Studio names it in its log at each start, and **Export Settings** includes it, ready to copy into `studio.yaml`. Once the file or the environment sets the key, Studio forgets the saved value.
- **Secrets:** never written to YAML or SQLite. Each comes from [its secret environment variable](#environment-variables) (such as `STUDIO_CLOUD_API_KEY`), which its `-env` key (or `STUDIO_*_ENV`) can rename.
- **Radiance config:** when `agent.radiance-config` (or `--radiance-config` on standalone `studio-agent`) is configured, **Administration › Workers › More** offers **Edit `radiance.yaml`…** (validated by Radiance before saving and reloading) and **Reload Radiance**. When the file has changed since Radiance last loaded it, administrators see a notice offering **Reload**.
- **Validation:** run `studio --config studio.yaml --check` to validate environment variables, YAML and stored settings without starting the server. Errors name the exact key or environment variable to fix.
- **Export:** **Administration › Upkeep › Export Settings** downloads your effective non-default settings as a clean `studio.yaml` file (referencing secrets by `-env` variable name only, never secret values).
- **Plugins:** enabled or disabled via `plugins.<name>.enabled` (restarts to apply). **Chat**, **Compare**, **Dream**, **Push**, **Shares**, **Storyboard** and **Taste** are on by default; **Civitai**, **Cloud**, **MCP** and **Reddit** start off.
- **Connection Health:** **Administration › Connections** tests Radiance, `studio-agent` and every enabled plugin's upstream service, one with **Test** or all with **Test All**, and reports any error.

- [Precedence](#precedence)
- [Server & Storage](#server--storage)
- [Authentication](#authentication)
- [Radiance & Models](#radiance--models)
- [studio-agent](#studio-agent)
- [Generation, Gallery & Background Work](#generation-gallery--background-work)
- [Benchmarks & Library](#benchmarks--library)
- [Plugins](#plugins)
- [Environment Variables](#environment-variables)

## Server & Storage

| Setting             | Default                   | App        | Purpose                                                                                                                                                                                              |
| ------------------- | ------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server.host`       | `127.0.0.1`               | No         | Interface to bind; use `0.0.0.0` for other devices. Single-user mode answers loopback only.                                                                                                          |
| `server.port`       | `8787`                    | No         | TCP port Studio listens on (`1`–`65535`).                                                                                                                                                            |
| `server.public-url` | `http://localhost:<port>` | No         | Origin browsers and MCP clients use; must be `https://…` for OIDC and Web Push.                                                                                                                      |
| `data-dir`          | `data`                    | No         | Folder holding `studio.sqlite`, media and generated keys (`/data` in container images).                                                                                                              |
| `updates.mode`      | `check`                   | Yes (live) | Standalone binaries only (ignored in containers): `off`, `check` (check periodically and update on demand) or `auto` (download, verify SHA-256, replace and restart when idle with no running jobs). |

## Authentication

| Setting                  | Default                     | App | Purpose                                                                                 |
| ------------------------ | --------------------------- | --- | --------------------------------------------------------------------------------------- |
| `auth.mode`              | `single-user`               | No  | `single-user` (loopback, no sign-in), `local` (passwords), or `oidc` (single sign-on).  |
| `auth.issuer`            | —                           | No  | OIDC issuer URL (required for `oidc`).                                                  |
| `auth.client-id`         | —                           | No  | OIDC client ID (required for `oidc`).                                                   |
| `auth.client-secret-env` | `STUDIO_AUTH_CLIENT_SECRET` | No  | Environment variable holding the OIDC client secret (required for `oidc`).              |
| `auth.admin-group`       | —                           | No  | OIDC group whose members become administrator on sign-in while no administrator exists. |
| `auth.admin-subject`     | —                           | No  | OIDC subject who becomes administrator on sign-in while no administrator exists.        |
| `auth.password-sign-in`  | `false`                     | No  | For `oidc`: lets a `create-admin` administrator sign in at `/sign-in?password=1`.       |

For `auth.mode: oidc`, serve Studio over HTTPS at `server.public-url` and register `<server.public-url>/api/auth/callback` as a redirect URI at your identity provider.

## Radiance & Models

Radiance runs your local models. Studio always connects to a Radiance server; every model below is optional and set in **Administration › Models**.

| Setting                     | Default                        | App        | Purpose                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `radiance.url`              | `http://localhost:8000`        | Yes        | Radiance server address (tested and saved during setup).                                                                                                                                                                                                                                                                         |
| `radiance.api-key-env`      | `STUDIO_RADIANCE_API_KEY`      | No         | Environment variable holding Radiance's API key, if Radiance requires one.                                                                                                                                                                                                                                                       |
| `radiance.text-url`         | —                              | Yes        | Optional separate OpenAI-compatible server for local text, vision and embedding models (for example, a second Radiance instance, llama.cpp or vLLM).                                                                                                                                                                             |
| `radiance.text-api-key-env` | `STUDIO_RADIANCE_TEXT_API_KEY` | No         | Environment variable holding the local text server's API key, if it requires one.                                                                                                                                                                                                                                                |
| `radiance.gpu-use`          | `automatic`                    | Yes (live) | How multi-GPU models share cards: `automatic` (full speed for videos and whatever a person asks for, except images while a local text or speech model holds one card that full speed would push out; side by side for those and Dream's images), `side-by-side` (one card beside local text), or `full-speed` (all cards alone). |
| `models.image-fast`         | Best fast model ready          | Yes (live) | Makes images and drafts unless `Quality` is picked. Accepts local or cloud image models. With no fast model, Quality's stands in.                                                                                                                                                                                                |
| `models.image-quality`      | Best quality model ready       | Yes (live) | Makes images when `Quality` is picked. With no quality model, Fast's stands in.                                                                                                                                                                                                                                                  |
| `models.video-fast`         | Best fast model ready          | Yes (live) | Makes videos unless `Quality` is picked, as for images.                                                                                                                                                                                                                                                                          |
| `models.video-quality`      | Best quality model ready       | Yes (live) | Makes videos when `Quality` is picked, as for images.                                                                                                                                                                                                                                                                            |
| `models.text`               | Any ready text model           | Yes (live) | Starts chats, writes next steps and enhances prompts. Accepts local or `cloud/` models, or a preset offered to everyone (`preset:everyone:<name>`).                                                                                                                                                                              |
| `models.background-text`    | `models.text`                  | Yes (live) | Writes suggestions, titles and Dream's prompts. Accepts what `models.text` does.                                                                                                                                                                                                                                                 |
| `models.vision`             | Any ready vision model         | Yes (live) | Local vision model that reads images for everyone: image inspection, import descriptions, gallery captions and Dream reviews. Captions and reviews run only with one chosen.                                                                                                                                                     |
| `models.embedding`          | —                              | Yes        | Embedding model for Similar, telling ideas apart and Taste's themes. Accepts local or `cloud/` embedding models from `plugins.cloud.chat`.                                                                                                                                                                                       |
| `models.mask`               | First one Radiance lists       | Yes (live) | Mask model that selects a picture's subject for Paint Mask. Radiance's cards don't rank mask models, so choose the best where it lists several.                                                                                                                                                                                  |

Every part of Studio picks a model in the same order: the one named for the run or call, the chat's, board's or project's own, the account's in **Settings › Models**, Studio's here, then the best one ready. An account that turns on **Prefer Uncensored** takes a default's **Uncensored Version** where its Library record names one; a model picked by name never changes.

Older files keep working: `assistant.model` reads as `models.text`, and `assistant.away-model` (or `plugins.dream.writer-model`, where `models.text` is in the cloud or unset) as `models.background-text`. `plugins.dream.models` sets each Library model's **Use in Dream** once. Studio names the old keys as it starts, and they can then be removed.

Using a `cloud/` model for `models.embedding` sends item thumbnails, prompts and captions to the configured `plugins.cloud.chat` gateway. Studio lists cloud models that declare `text` and `image` in `architecture.input_modalities` and only `embeddings` in `output_modalities`. Never configure a fallback to a different embedding model or alias one name to another: vectors from different models cannot be compared, and Studio re-embeds only when the model name changes.

## studio-agent

Optional file and fleet manager for Radiance. Configure either `agent.url` (standalone) or `agent.model-dir` + `agent.lora-dir` (built-in) — never both.

| Setting                   | Default                      | App | Purpose                                                                 |
| ------------------------- | ---------------------------- | --- | ----------------------------------------------------------------------- |
| `agent.url`               | —                            | Yes | Address of a standalone `studio-agent` running beside Radiance.         |
| `agent.api-key-env`       | `STUDIO_AGENT_API_KEY`       | No  | Shared secret environment variable (required with `agent.url`).         |
| `agent.model-dir`         | —                            | Yes | Radiance's models directory when Studio runs `studio-agent` itself.     |
| `agent.extra-model-dirs`  | —                            | Yes | More models directories, on other disks (with `agent.model-dir`).       |
| `agent.lora-dir`          | —                            | Yes | Radiance's LoRAs directory (required with `agent.model-dir`).           |
| `agent.radiance-config`   | —                            | Yes | Path to Radiance's `radiance.yaml` fleet file (with `agent.model-dir`). |
| `agent.hf-token-env`      | `STUDIO_AGENT_HF_TOKEN`      | No  | Optional Hugging Face token variable (with `agent.model-dir`).          |
| `agent.civitai-token-env` | `STUDIO_AGENT_CIVITAI_TOKEN` | No  | Optional Civitai token variable (with `agent.model-dir`).               |

A standalone `studio-agent` uses CLI flags (`--hf-token-env`, `--civitai-token-env`, `--max-bytes`) instead of the last two keys.

## Generation, Gallery & Background Work

### Generation

Controls automatic retries, concurrency and circuit breaking. How much runs at once is also in Administration › Generation.

| Setting                           | Default | Range      | App | Purpose                                                |
| --------------------------------- | ------- | ---------- | --- | ------------------------------------------------------ |
| `generation.retry-attempts`       | `1`     | `0`–`10`   | No  | Retries on the same model before switching models.     |
| `generation.retry-delay-seconds`  | `30`    | `1`–`3600` | No  | Initial retry delay (doubles on each retry).           |
| `generation.upscale-runs`         | `1`     | `1`–`16`   | Yes | Concurrent upscale jobs.                               |
| `generation.audio-runs`           | `1`     | `1`–`16`   | Yes | Concurrent audio jobs.                                 |
| `generation.cloud-runs`           | `4`     | `1`–`32`   | Yes | Concurrent cloud jobs (images and videos each).        |
| `generation.pause-after-failures` | `5`     | `0`–`100`  | No  | Consecutive failures before pausing a model (`0` off). |
| `generation.pause-minutes`        | `30`    | `1`–`1440` | No  | Minutes a paused model waits before retrying.          |

### Gallery

| Setting                        | Default | Range      | App | Purpose                                                       |
| ------------------------------ | ------- | ---------- | --- | ------------------------------------------------------------- |
| `gallery.archive-unrated-days` | `0`     | `0`–`3650` | Yes | Days before unused, unrated results are archived (`0` never). |

### Background Work

Schedules, paces and switches background AI tasks (Administration › Upkeep). People's work always goes first. In a task's hours it takes turns ahead of Dream, holding Dream's next run until the turn ends and loading its own model in place of idle ones; at any other time it runs once Studio is idle, or while a GPU has room. What a night leaves carries on in the next, and **Catch Up** runs it at once.

| Setting                           | Default             | App | Purpose                                                                       |
| --------------------------------- | ------------------- | --- | ----------------------------------------------------------------------------- |
| `background.window`               | `01:00-07:00`       | Yes | Upkeep's daily hours (`HH:MM-HH:MM`); `00:00-00:00` is any hour.              |
| `background.captions-window`      | `background.window` | No  | Hours for captions.                                                           |
| `background.embeddings-window`    | `background.window` | No  | Hours for embeddings.                                                         |
| `background.dream-reviews-window` | `background.window` | No  | Hours for Dream reviews (requires `dream` plugin).                            |
| `background.timezone`             | Server local        | Yes | IANA time zone for Upkeep's and Dream's hours (such as `Australia/Sydney`).   |
| `background.idle-minutes`         | `15`                | Yes | Also run after this many idle minutes (`0` disables idle runs).               |
| `background.max-per-minute`       | `12`                | Yes | Rate limit for background requests (`1`–`600`), but in a turn ahead of Dream. |
| `background.captions`             | `true`              | Yes | Title and tag gallery media using `models.vision`.                            |
| `background.titles`               | `true`              | Yes | Generate quick prompt-based titles for new items until captioned.             |
| `background.embeddings`           | `true`              | Yes | Compute embeddings for Similar.                                               |
| `background.dream-reviews`        | `true`              | Yes | Vision-score Dream images (requires `dream` plugin).                          |
| `background.dream-proposals`      | `true`              | Yes | Propose Dream projects in Dream › Suggestions (requires `dream` plugin).      |

## Benchmarks & Library

### Benchmarks

Smoke Test and MediaBench (for image and video models) work out of the box. For Radiance text models, Studio exposes each text benchmark suite it finds on `PATH`, at a configured binary path, or at an HTTP(S) sidecar URL (Studio's container image ships none of these tools):

| Setting                     | Default          | App | Purpose                                                                                                   |
| --------------------------- | ---------------- | --- | --------------------------------------------------------------------------------------------------------- |
| `benchmarks.betterbench`    | `betterbench`    | No  | BetterBench command or sidecar URL.                                                                       |
| `benchmarks.microbenchmark` | `microbenchmark` | No  | `microbenchmark` command (from [`maxexcloo/images`](https://github.com/maxexcloo/images)) or sidecar URL. |
| `benchmarks.qualitybench`   | `qualitybench`   | No  | QualityBench command or sidecar URL.                                                                      |

### Library

| Setting                 | Default | App | Purpose                                                                   |
| ----------------------- | ------- | --- | ------------------------------------------------------------------------- |
| `library.adapter-paths` | —       | No  | Map of adapter ID to LoRA file path, for adapters Radiance does not list. |

### Safety

| Setting             | Default | App | Purpose                                                                                                                                                                           |
| ------------------- | ------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `safety.words-file` | —       | No  | File changing the words of the check that refuses sexual work plainly naming someone under 18, relative to `studio.yaml` ([Words Studio Refuses](setup.md#words-studio-refuses)). |

## Plugins

Every plugin has a `plugins.<name>.enabled` switch (editable in Administration › Plugins). A plugin enabled by default stays off if a plugin it depends on (`Needs`) is turned off.

### Overview

| Plugin       | Default | Needs   | Purpose                                                                                   |
| ------------ | ------- | ------- | ----------------------------------------------------------------------------------------- |
| `chat`       | **On**  | —       | Conversational assistant with Studio media, gallery and external tools                    |
| `compare`    | **On**  | —       | Side-by-side multi-parameter comparisons                                                  |
| `dream`      | **On**  | `taste` | Idle-time image and video generation deck                                                 |
| `push`       | **On**  | —       | Web Push notifications (generates its own keys in `data-dir`; needs HTTPS or `localhost`) |
| `shares`     | **On**  | —       | Revocable public share links for gallery items and chats                                  |
| `storyboard` | **On**  | —       | Videos planned shot by shot and made from stills you approve                              |
| `taste`      | **On**  | —       | Learnt taste profile and `Always` / `Never` rules                                         |
| `civitai`    | Off     | —       | Browse Civitai, import media and install LoRAs                                            |
| `cloud`      | Off     | —       | OpenAI-compatible cloud image, video, text and embedding gateways                         |
| `mcp`        | Off     | —       | Streamable HTTP MCP server (`/mcp`) and outside MCP servers for Chat                      |
| `reddit`     | Off     | —       | Browse Reddit through Redlib and import posts                                             |

### Civitai (`plugins.civitai`)

Each user can also add their own Civitai API key in Settings › Connections to sync personal collections and post to Civitai. Posting needs a key that may write **Media & Posts**, and deleting a draft one that may delete them; only a key with **Full Access** lets Studio look for a draft when Civitai doesn't answer.

| Setting                         | Default                      | App | Purpose                                                  |
| ------------------------------- | ---------------------------- | --- | -------------------------------------------------------- |
| `plugins.civitai.enabled`       | `false`                      | Yes | Enable the Civitai plugin.                               |
| `plugins.civitai.url`           | `https://civitai.com/api/v1` | Yes | Civitai API base URL.                                    |
| `plugins.civitai.api-key-env`   | `STUDIO_CIVITAI_API_KEY`     | No  | Required environment variable holding a Civitai API key. |
| `plugins.civitai.update-checks` | `true`                       | Yes | Check Library LoRAs daily for newer versions on Civitai. |

### Cloud (`plugins.cloud`)

Connects an OpenAI-compatible gateway for cloud images and videos, an OpenAI-compatible gateway for cloud text and embedding models, or both (at least one of `plugins.cloud.url` or `plugins.cloud.chat.url` is required).

| Setting                                       | Default                                  | App | Purpose                                                                                                         |
| --------------------------------------------- | ---------------------------------------- | --- | --------------------------------------------------------------------------------------------------------------- |
| `plugins.cloud.enabled`                       | `false`                                  | Yes | Enable the Cloud plugin.                                                                                        |
| `plugins.cloud.url`                           | — (required unless `chat.url` set)       | Yes | OpenAI-compatible image/video gateway URL.                                                                      |
| `plugins.cloud.api-key-env`                   | `STUDIO_CLOUD_API_KEY`                   | No  | Environment variable holding the media gateway API key (required with `plugins.cloud.url`).                     |
| `plugins.cloud.media-hosts`                   | —                                        | Yes | Extra lowercase HTTPS hostnames cloud media may download from (besides the gateway's host).                     |
| `plugins.cloud.chat.url`                      | — (required unless `url` set)            | Yes | OpenAI-compatible gateway URL for cloud text and embedding models.                                              |
| `plugins.cloud.chat.api-key-env`              | `STUDIO_CLOUD_CHAT_API_KEY`              | No  | Environment variable holding the text/embedding gateway API key.                                                |
| `plugins.cloud.chat.metrics-url`              | —                                        | No  | Optional [Bifrost](https://github.com/maximhq/bifrost) Prometheus metrics URL for Administration › Performance. |
| `plugins.cloud.chat.metrics-token-env`        | `STUDIO_CLOUD_CHAT_METRICS_TOKEN`        | No  | Optional environment variable holding the metrics token (sent as `Bearer` unless header set).                   |
| `plugins.cloud.chat.metrics-header`           | —                                        | No  | Optional header name to send the metrics token unprefixed instead of `Authorization`.                           |
| `plugins.cloud.grok-usage.url`                | —                                        | No  | Optional gateway management URL for weekly credit checks (falls back locally past 80%).                         |
| `plugins.cloud.grok-usage.management-key-env` | `STUDIO_CLOUD_GROK_USAGE_MANAGEMENT_KEY` | No  | Environment variable holding the management API key.                                                            |
| `plugins.cloud.text-credits`                  | —                                        | No  | Optional list of balance endpoints (`kind`: `deepseek` or `refuseless`, `url`, `api-key-env`, `dashboard-url`). |
| `plugins.cloud.dashboards`                    | —                                        | No  | Optional list of provider usage links (`label`, `url`) shown in Administration › Connections.                   |

### Dream (`plugins.dream`)

Needs `taste` enabled. Settings appear in Administration › Dream. Dream makes cards on the Library models with **Use in Dream** on, and writes with `models.background-text`.

| Setting                            | Default                   | Range        | App | Purpose                                                                          |
| ---------------------------------- | ------------------------- | ------------ | --- | -------------------------------------------------------------------------------- |
| `plugins.dream.enabled`            | `true`                    | —            | Yes | Enable Dream (requires `taste`).                                                 |
| `plugins.dream.stops-cloud-at`     | `50`                      | `0`–`100`    | Yes | Cloud quota percentage after which Dream uses local models only (needs `cloud`). |
| `plugins.dream.daily-limit-images` | `200`                     | `0`–`10000`  | Yes | Maximum Dream images per account per day (`0` disables).                         |
| `plugins.dream.daily-limit-videos` | `100`                     | `0`–`10000`  | Yes | Maximum Dream videos per account per day (`0` disables).                         |
| `plugins.dream.override`           | Unset (each user chooses) | `on` / `off` | Yes | Force Dream on or off for every account.                                         |
| `plugins.dream.unseen-limit`       | `1000`                    | `0`–`2000`   | Yes | Highest unseen-card cap users can set (`0` never pauses).                        |
| `plugins.dream.window`             | `00:00-00:00` (any hour)  | —            | Yes | Daily hours Dream may start runs in (`HH:MM-HH:MM`, in `background.timezone`).   |
| `plugins.dream.idle-minutes`       | `10`                      | `0`–`120`    | Yes | Idle minutes before Dream starts generating.                                     |
| `plugins.dream.quality-steering`   | `true`                    | —            | Yes | Use vision quality reviews to draw weaker models less often.                     |

### MCP (`plugins.mcp`)

| Setting                       | Default                  | App | Purpose                                                                                  |
| ----------------------------- | ------------------------ | --- | ---------------------------------------------------------------------------------------- |
| `plugins.mcp.enabled`         | `false`                  | Yes | Enable the MCP server (`/mcp`) and external MCP servers in Chat.                         |
| `plugins.mcp.signing-key-env` | `STUDIO_MCP_SIGNING_KEY` | No  | Required environment variable holding at least 32 random bytes (`openssl rand -hex 32`). |

Set `server.public-url` whenever MCP clients connect from another computer.

### Reddit (`plugins.reddit`)

Reads Reddit through a [Redlib](https://github.com/redlib-org/redlib) instance with RSS enabled.

| Setting                             | Default      | App | Purpose                                                           |
| ----------------------------------- | ------------ | --- | ----------------------------------------------------------------- |
| `plugins.reddit.enabled`            | `false`      | Yes | Enable the Reddit plugin.                                         |
| `plugins.reddit.redlib-url`         | — (required) | Yes | Redlib base URL (must have RSS enabled).                          |
| `plugins.reddit.redlib-link-url`    | `reddit.com` | Yes | Optional base URL used when opening external post links.          |
| `plugins.reddit.blocked-subreddits` | —            | Yes | Subreddits hidden from listings, suggestions and imports for all. |

### Shares (`plugins.shares`)

| Setting                          | Default                     | App | Purpose                                                                                                 |
| -------------------------------- | --------------------------- | --- | ------------------------------------------------------------------------------------------------------- |
| `plugins.shares.enabled`         | `true`                      | Yes | Enable public share links for items and chats.                                                          |
| `plugins.shares.signing-key-env` | `STUDIO_SHARES_SIGNING_KEY` | No  | Optional environment variable (at least 32 random bytes) so owners can copy existing share links again. |

## Environment Variables

Any scalar or list setting can be set with `STUDIO_` plus its full dotted key uppercased with dots and hyphens replaced by underscores (such as `STUDIO_SERVER_PORT=9090`, `STUDIO_DATA_DIR=/data`, `STUDIO_RADIANCE_URL=http://radiance:8000`, `STUDIO_PLUGINS_CLOUD_ENABLED=true`, or `STUDIO_PLUGINS_CLOUD_MEDIA_HOSTS=a.example.org,b.example.org`). Environment variables take highest precedence over `studio.yaml`, in-app settings and defaults.

Secrets reach Studio through environment variables alone. Each `-env` key defaults to `STUDIO_` plus its path without `plugins.` and `-env`; set that variable and restart Studio with no line needed in `studio.yaml`. Naming a different variable in `studio.yaml` or via `STUDIO_<KEY>_ENV` overrides the default and makes that variable required.

While an enabled plugin's required key variable is unset, Studio starts with that plugin off and Administration › Plugins shows which variable it is waiting for. Any other explicitly named `-env` variable that is unset prevents Studio from starting. Studio never logs or displays secret values — only variable names.

| Variable                                 | Overridden By                                 | Holds                                                          |
| ---------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| `STUDIO_RADIANCE_API_KEY`                | `radiance.api-key-env`                        | Radiance's API key, if required                                |
| `STUDIO_RADIANCE_TEXT_API_KEY`           | `radiance.text-api-key-env`                   | Local text server's API key, if required                       |
| `STUDIO_AGENT_API_KEY`                   | `agent.api-key-env`                           | Shared key between Studio and standalone `studio-agent`        |
| `STUDIO_AGENT_HF_TOKEN`                  | `agent.hf-token-env`                          | Hugging Face download token (built-in `agent.model-dir`)       |
| `STUDIO_AGENT_CIVITAI_TOKEN`             | `agent.civitai-token-env`                     | Civitai download token (built-in `agent.model-dir`)            |
| `STUDIO_AUTH_CLIENT_SECRET`              | `auth.client-secret-env`                      | OIDC client secret                                             |
| `STUDIO_CIVITAI_API_KEY`                 | `plugins.civitai.api-key-env`                 | Civitai API key                                                |
| `STUDIO_CLOUD_API_KEY`                   | `plugins.cloud.api-key-env`                   | Cloud image/video gateway API key                              |
| `STUDIO_CLOUD_CHAT_API_KEY`              | `plugins.cloud.chat.api-key-env`              | Cloud text/embedding gateway API key                           |
| `STUDIO_CLOUD_CHAT_METRICS_TOKEN`        | `plugins.cloud.chat.metrics-token-env`        | Bifrost gateway metrics token                                  |
| `STUDIO_CLOUD_GROK_USAGE_MANAGEMENT_KEY` | `plugins.cloud.grok-usage.management-key-env` | Cloud gateway management API key                               |
| `STUDIO_MCP_SIGNING_KEY`                 | `plugins.mcp.signing-key-env`                 | At least 32 random bytes (`openssl rand -hex 32`)              |
| `STUDIO_SHARES_SIGNING_KEY`              | `plugins.shares.signing-key-env`              | At least 32 random bytes (`openssl rand -hex 32`)              |
| `STUDIO_ADMIN_PASSWORD`                  | —                                             | Password for `studio create-admin` (otherwise read from stdin) |
| `STUDIO_POLL_INTERVAL`                   | —                                             | Optional Go duration for Radiance job polling (default `1s`)   |

Each `plugins.cloud.text-credits` entry specifies its own `api-key-env`.

**Keep signing keys stable once set:** adding `STUDIO_SHARES_SIGNING_KEY` later keeps existing links working (only links created afterwards can be copied again); rotating it leaves older links working but uncopyable. Rotating `STUDIO_MCP_SIGNING_KEY` keeps existing MCP client tokens working, though they can no longer be revealed in Settings › MCP and outside Chat MCP server tokens must be re-entered.
