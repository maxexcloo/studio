# Configuration

Studio runs with defaults and no file. A `studio.yaml` passed with `--config` sets how it runs, and [`config/studio.example.yaml`](../config/studio.example.yaml) lists every key with its default or an example.

- **In the app:** administrators change the settings marked `(app)` in the example, and turn plugins on, in Administration. A value in the file wins and shows locked.
- **Secrets** are never written in the file. A key ending `-env` names the environment variable that holds one.
- **Checking:** `studio --config studio.yaml --check` validates a file and serves nothing. An error names the setting to fix, such as `plugins.reddit: redlib-url: …`.
- **Plugins** are one switch each, `plugins.<name>.enabled`, and take effect when Studio restarts. Chat, Compare, Dream, Push, Shares and Taste run unless turned off; the rest start off.
- **Health:** Administration › Connections says whether Radiance, studio-agent and each running plugin's service (a cloud gateway, Redlib, Civitai) answer, with the service's own error.

## Services

Each table lists what Studio needs to reach a service. Required means required once that service or plugin is in use.

### Radiance

Runs the local models. Studio always needs one.

| Setting                | For                                             | Required                          |
| ---------------------- | ----------------------------------------------- | --------------------------------- |
| `radiance.url`         | Radiance's address                              | Asked for in the setup steps      |
| `radiance.api-key-env` | The variable holding its API key                | Only when Radiance asks for a key |
| `models.embedding`     | Similar, and Taste                              | Optional                          |
| `models.vision`        | Captions, tags and Dream reviews                | Optional                          |
| `assistant.model`      | Writing next steps and reading images           | Optional                          |
| `assistant.away-model` | Writing suggestions, titles and Dream's prompts | Optional                          |

### studio-agent

Manages Radiance's model and LoRA files and its fleet file from Administration. Without it Studio offers no downloads. Set `url`, or `model-dir`, never both.

| Setting                                         | For                                            | Required           |
| ----------------------------------------------- | ---------------------------------------------- | ------------------ |
| `agent.url`                                     | A studio-agent running beside Radiance         | With `api-key-env` |
| `agent.api-key-env`                             | The variable holding the key the two share     | With `url`         |
| `agent.model-dir`                               | Radiance's models, for Studio to run it itself | With `lora-dir`    |
| `agent.lora-dir`                                | Radiance's LoRAs                               | With `model-dir`   |
| `agent.radiance-config`                         | Radiance's fleet file, to edit it              | Optional           |
| `agent.hf-token-env`, `agent.civitai-token-env` | The variables holding download tokens          | Optional           |

### Single Sign-On

OpenID Connect, with `auth.mode: oidc`. Serve Studio over HTTPS at `server.public-url` and allow `<public-url>/api/auth/callback` as a redirect at the identity provider.

| Setting                                  | For                                                   | Required |
| ---------------------------------------- | ----------------------------------------------------- | -------- |
| `server.public-url`                      | The address browsers reach Studio at                  | Yes      |
| `auth.issuer`                            | The identity provider                                 | Yes      |
| `auth.client-id`                         | Studio's client ID there                              | Yes      |
| `auth.client-secret-env`                 | The variable holding the client secret                | Yes      |
| `auth.admin-group`, `auth.admin-subject` | Who becomes the first administrator                   | Optional |
| `auth.password-sign-in`                  | An administrator's password while the provider is out | Optional |

### Cloud Gateway

An OpenAI-compatible gateway for cloud images and videos. Plugin: `cloud`.

| Setting                                                    | For                                                                                                 | Required |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------- |
| `plugins.cloud.url`                                        | The gateway's address                                                                               | Yes      |
| `plugins.cloud.api-key-env`                                | The variable holding its API key                                                                    | Yes      |
| `plugins.cloud.media-hosts`                                | Other hosts its results may download from                                                           | Optional |
| `plugins.cloud.chat.url`, `.api-key-env`                   | A second gateway, for cloud text models                                                             | Optional |
| `plugins.cloud.chat.metrics-url`                           | A [Bifrost](https://github.com/maximhq/bifrost) gateway's metrics, for Administration › Performance | Optional |
| `plugins.cloud.chat.metrics-token-env`                     | The variable holding the metrics' token                                                             | Optional |
| `plugins.cloud.grok-usage`, `.text-credits`, `.dashboards` | Credit checks and links for Administration › Connections                                            | Optional |

### Civitai

Browses Civitai and imports from it. Plugin: `civitai`. Each person adds their own key in Settings › Connections for their collections.

| Setting                         | For                                    | Required                  |
| ------------------------------- | -------------------------------------- | ------------------------- |
| `plugins.civitai.api-key-env`   | The variable holding a Civitai API key | Yes                       |
| `plugins.civitai.url`           | The Civitai API                        | Defaults to Civitai's own |
| `plugins.civitai.update-checks` | A daily check for newer LoRA versions  | Optional                  |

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

| Setting                       | For                                                                                 | Required                       |
| ----------------------------- | ----------------------------------------------------------------------------------- | ------------------------------ |
| `plugins.mcp.signing-key-env` | The variable holding at least 32 random bytes, such as `openssl rand -hex 32` makes | Yes                            |
| `server.public-url`           | The address clients reach Studio at                                                 | For clients on other computers |

### Share Links

Public links to gallery items and chats. Plugin: `shares`, on by default.

| Setting                          | For                                                                                | Required |
| -------------------------------- | ---------------------------------------------------------------------------------- | -------- |
| `plugins.shares.signing-key-env` | The variable holding at least 32 random bytes, so a link can be copied again later | Optional |

### Benchmarks

BetterBench, microBenchmark and QualityBench, run from Administration › Performance. Studio offers each one it finds, and always a Smoke Test of the image and video models, which needs no setup. microBenchmark has no single command of its own, so Studio runs the one in [`maxexcloo/images`](https://github.com/maxexcloo/images).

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

Studio reads only the variables its `-env` settings name, plus `STUDIO_ADMIN_PASSWORD` for `studio create-admin`. The samples use these names:

| Variable                    | Named By                         |
| --------------------------- | -------------------------------- |
| `RADIANCE_API_KEY`          | `radiance.api-key-env`           |
| `STUDIO_AGENT_KEY`          | `agent.api-key-env`              |
| `STUDIO_OIDC_CLIENT_SECRET` | `auth.client-secret-env`         |
| `STUDIO_CLOUD_API_KEY`      | `plugins.cloud.api-key-env`      |
| `CIVITAI_API_KEY`           | `plugins.civitai.api-key-env`    |
| `STUDIO_MCP_SIGNING_KEY`    | `plugins.mcp.signing-key-env`    |
| `STUDIO_SHARE_SIGNING_KEY`  | `plugins.shares.signing-key-env` |
