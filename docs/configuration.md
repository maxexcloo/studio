# Configuration

Studio runs with defaults and no file. A `studio.yaml` passed with `--config` sets how it runs, and [`config/studio.example.yaml`](../config/studio.example.yaml) lists every key with its default or an example.

- **In the app:** administrators change the settings marked `(app)` in the example, and turn plugins on, in Administration. A value in the file wins and shows locked.
- **Secrets** are never written in the file. Each comes from [its environment variable](#environment-variables), such as `STUDIO_CLOUD_API_KEY`, which a setting ending `-env` can rename.
- **Checking:** `studio --config studio.yaml --check` validates a file and serves nothing. An error names the setting to fix, such as `plugins.reddit: redlib-url: …`.
- **Plugins** are one switch each, `plugins.<name>.enabled`, and take effect when Studio restarts. Chat, Compare, Dream, Push, Shares and Taste run unless turned off; the rest start off.
- **Health:** Administration › Connections says whether Radiance, studio-agent and each running plugin's service (a cloud gateway, Redlib, Civitai) answer, with the service's own error.

## Services

Each table lists what Studio needs to reach a service: settings, and [environment variables](#environment-variables) in capitals. Required means required once that service or plugin is in use.

### Radiance

Runs the local models. Studio always needs one.

| Setting                   | For                                                                           | Required                          |
| ------------------------- | ----------------------------------------------------------------------------- | --------------------------------- |
| `radiance.url`            | Radiance's address                                                            | Asked for in the setup steps      |
| `radiance.gpu-use`        | How models share Radiance's cards (`automatic`, `side-by-side`, `full-speed`) | Optional                          |
| `STUDIO_RADIANCE_API_KEY` | Its API key                                                                   | Only when Radiance asks for a key |
| `models.embedding`        | Similar, and Taste (local or Cloud gateway)                                   | Optional                          |
| `models.vision`           | Captions, tags and Dream reviews                                              | Optional                          |
| `assistant.model`         | Writing next steps and reading images                                         | Optional                          |
| `assistant.away-model`    | Writing suggestions, titles and Dream's prompts                               | Optional                          |

### studio-agent

Manages Radiance's model and LoRA files and its fleet file from Administration. Without it Studio offers no downloads. Set `url`, or `model-dir`, never both.

| Setting                                               | For                                                         | Required         |
| ----------------------------------------------------- | ----------------------------------------------------------- | ---------------- |
| `agent.url`                                           | A studio-agent running beside Radiance                      | With its key     |
| `STUDIO_AGENT_API_KEY`                                | The key the two share                                       | With `url`       |
| `agent.model-dir`                                     | Radiance's models, for Studio to run it itself              | With `lora-dir`  |
| `agent.lora-dir`                                      | Radiance's LoRAs                                            | With `model-dir` |
| `agent.radiance-config`                               | Radiance's fleet file, to edit it                           | Optional         |
| `STUDIO_AGENT_HF_TOKEN`, `STUDIO_AGENT_CIVITAI_TOKEN` | Download tokens, when Studio runs it with `agent.model-dir` | Optional         |

A standalone studio-agent (named by `agent.url`) takes its own flags instead: `--hf-token-env`, `--civitai-token-env` and `--max-bytes`.

### Single Sign-On

OpenID Connect, with `auth.mode: oidc`. Serve Studio over HTTPS at `server.public-url` and allow `<public-url>/api/auth/callback` as a redirect at the identity provider.

| Setting                                  | For                                                   | Required |
| ---------------------------------------- | ----------------------------------------------------- | -------- |
| `server.public-url`                      | The address browsers reach Studio at                  | Yes      |
| `auth.issuer`                            | The identity provider                                 | Yes      |
| `auth.client-id`                         | Studio's client ID there                              | Yes      |
| `STUDIO_AUTH_CLIENT_SECRET`              | The client secret                                     | Yes      |
| `auth.admin-group`, `auth.admin-subject` | Who becomes the first administrator                   | Optional |
| `auth.password-sign-in`                  | An administrator's password while the provider is out | Optional |

### Cloud Gateway

An OpenAI-compatible gateway for cloud images and videos. Plugin: `cloud`.

| Setting                                                    | For                                                                                                 | Required |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------- |
| `plugins.cloud.url`                                        | The gateway's address                                                                               | Yes      |
| `STUDIO_CLOUD_API_KEY`                                     | Its API key                                                                                         | Yes      |
| `plugins.cloud.media-hosts`                                | Other hosts its results may download from                                                           | Optional |
| `plugins.cloud.chat.url`, `STUDIO_CLOUD_CHAT_API_KEY`      | A second gateway, for cloud text and embedding models                                               | Optional |
| `plugins.cloud.chat.metrics-url`                           | A [Bifrost](https://github.com/maximhq/bifrost) gateway's metrics, for Administration › Performance | Optional |
| `STUDIO_CLOUD_CHAT_METRICS_TOKEN`                          | The metrics' token                                                                                  | Optional |
| `plugins.cloud.chat.metrics-header`                        | Header to send the metrics' token in, unprefixed, in place of `Authorization`                       | Optional |
| `plugins.cloud.grok-usage`, `.text-credits`, `.dashboards` | Credit checks and links for Administration › Connections                                            | Optional |

`models.embedding` may name a model of the second gateway, which then receives the thumbnail, prompt and caption of every item. Studio offers its `cloud/` models that list `text` and `image` among `architecture.input_modalities` and only `embeddings` in `output_modalities`. Never give one a fallback to a different model, or point its name at another: vectors from two models can't be compared, and Studio starts over only when the name changes.

### Civitai

Browses Civitai and imports from it. Plugin: `civitai`. Each person adds their own key in Settings › Connections for their collections.

| Setting                         | For                                   | Required                  |
| ------------------------------- | ------------------------------------- | ------------------------- |
| `STUDIO_CIVITAI_API_KEY`        | A Civitai API key                     | Yes                       |
| `plugins.civitai.url`           | The Civitai API                       | Defaults to Civitai's own |
| `plugins.civitai.update-checks` | A daily check for newer LoRA versions | Optional                  |

### Redlib

Reddit, read through a [Redlib](https://github.com/redlib-org/redlib) instance with RSS enabled. Plugin: `reddit`.

| Setting                             | For                                | Required |
| ----------------------------------- | ---------------------------------- | -------- |
| `plugins.reddit.redlib-url`         | The Redlib instance                | Yes      |
| `plugins.reddit.redlib-link-url`    | The address links to posts open at | Optional |
| `plugins.reddit.blocked-subreddits` | Subreddits Studio never shows      | Optional |

### Notifications

Web Push, to browsers and phones. Plugin: `push`, on by default. It has no settings: Studio makes its own keys in its data folder. Browsers accept notifications only over HTTPS or on `localhost`, so set `server.public-url` to the HTTPS address.

### MCP

Lets other apps use Studio, and Chat use the outside MCP servers people add in Settings › Chat. Plugin: `mcp`. [`setup.md`](setup.md) shows how clients connect.

| Setting                  | For                                                            | Required                       |
| ------------------------ | -------------------------------------------------------------- | ------------------------------ |
| `STUDIO_MCP_SIGNING_KEY` | At least 32 random bytes, such as `openssl rand -hex 32` makes | Yes                            |
| `server.public-url`      | The address clients reach Studio at                            | For clients on other computers |

### Share Links

Public links to gallery items and chats. Plugin: `shares`, on by default.

| Setting                     | For                                                           | Required |
| --------------------------- | ------------------------------------------------------------- | -------- |
| `STUDIO_SHARES_SIGNING_KEY` | At least 32 random bytes, so a link can be copied again later | Optional |

### Benchmarks

BetterBench, microBenchmark and QualityBench, run from Administration › Performance. Studio offers each one it finds, and always a Smoke Test and MediaBench for image and video models, which need no setup. microBenchmark has no single command of its own, so Studio runs the one in [`maxexcloo/images`](https://github.com/maxexcloo/images).

| Setting                                                                          | For                                             | Required |
| -------------------------------------------------------------------------------- | ----------------------------------------------- | -------- |
| `benchmarks.betterbench`, `benchmarks.microbenchmark`, `benchmarks.qualitybench` | The command, or the URL of a sidecar running it | Optional |

## Plugins Without a Service

| Plugin    | Starts | Needs                                        |
| --------- | ------ | -------------------------------------------- |
| `chat`    | On     | A text model, in Radiance or a cloud gateway |
| `compare` | On     | Nothing                                      |
| `taste`   | On     | Nothing                                      |
| `dream`   | On     | Taste                                        |

## Environment Variables

A key reaches Studio through an environment variable alone. Each `-env` setting has a variable of its own, `STUDIO_` and the setting's name without `plugins.` and `-env`; set it, restart Studio and the file needs no line. To use another variable, name it in the file, which then wins. While a key a turned-on plugin needs is unset, Studio starts with that plugin off and Administration › Plugins names the variable; any other named variable that is unset stops Studio from starting. Studio never logs a key or shows one in the app, only its variable's name.

| Variable                                 | Named Otherwise By                            | Holds                                                       |
| ---------------------------------------- | --------------------------------------------- | ----------------------------------------------------------- |
| `STUDIO_RADIANCE_API_KEY`                | `radiance.api-key-env`                        | Radiance's API key, if it asks for one                      |
| `STUDIO_AGENT_API_KEY`                   | `agent.api-key-env`                           | The key Studio and studio-agent share                       |
| `STUDIO_AGENT_HF_TOKEN`                  | `agent.hf-token-env`                          | A Hugging Face token for downloads (with `agent.model-dir`) |
| `STUDIO_AGENT_CIVITAI_TOKEN`             | `agent.civitai-token-env`                     | A Civitai token for downloads (with `agent.model-dir`)      |
| `STUDIO_AUTH_CLIENT_SECRET`              | `auth.client-secret-env`                      | The single sign-on client secret                            |
| `STUDIO_CIVITAI_API_KEY`                 | `plugins.civitai.api-key-env`                 | A Civitai API key                                           |
| `STUDIO_CLOUD_API_KEY`                   | `plugins.cloud.api-key-env`                   | The cloud gateway's API key                                 |
| `STUDIO_CLOUD_CHAT_API_KEY`              | `plugins.cloud.chat.api-key-env`              | The cloud text gateway's API key                            |
| `STUDIO_CLOUD_CHAT_METRICS_TOKEN`        | `plugins.cloud.chat.metrics-token-env`        | The text gateway's metrics token                            |
| `STUDIO_CLOUD_GROK_USAGE_MANAGEMENT_KEY` | `plugins.cloud.grok-usage.management-key-env` | The gateway's management key                                |
| `STUDIO_MCP_SIGNING_KEY`                 | `plugins.mcp.signing-key-env`                 | At least 32 bytes, from `openssl rand -hex 32`              |
| `STUDIO_SHARES_SIGNING_KEY`              | `plugins.shares.signing-key-env`              | At least 32 bytes, from `openssl rand -hex 32`              |

Each `plugins.cloud.text-credits` entry names its own variable. `STUDIO_ADMIN_PASSWORD` gives `studio create-admin` its password.

Keep a signing key once it is set. Adding one changes nothing already made: share links keep opening, though only links made from then on can be copied again. After changing the share key, older links still open but can't be copied again. After changing the MCP key, clients' tokens still work, but can't be shown again, and outside servers need theirs entered again.
