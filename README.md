# Studio

Studio is a fast, self-hosted app for generating, refining and organising images, videos and audio with [Radiance](https://codeberg.org/StillDeadcode/radiance) locally and optional cloud models. It ships as a single Go binary with an embedded, installable web app (PWA) and starts with zero configuration.

|                                                             |                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| ![The gallery](docs/screenshots/desktop-light/images.png)   | ![The viewer](docs/screenshots/desktop-dark/viewer-image.png) |
| ![The composer](docs/screenshots/tablet-light/composer.png) | ![Dream on a phone](docs/screenshots/phone-dark/dream.png)    |

[`docs/screenshots`](docs/screenshots) has all four views across desktop, tablet and phone, in light and dark themes.

## Features

- **Images, Videos & Audio:** generate, edit in words or with a painted mask, animate, extend clips, reverse or smooth motion and upscale, plus speech with model voices and music from lyrics. Only the LoRAs, references and settings the chosen model supports are shown.
- **Guided Setup & Zero-Config Start:** runs with defaults and no config file. A 5-step setup wizard connects Radiance, picks default models, switches plugins and makes a first picture.
- **Characters & Character Wizard:** turn a photo or short description into a reusable character with an AI-written appearance and up to six consistent reference cards, then insert them into prompts by name.
- **Ideas, Suggestions & Iterate:** picture-aware edit and motion suggestions, ready-made templates, and branched Iterate sessions to refine a result step by step or vary one change several ways.
- **Compare & Review:** test one prompt across models, seeds, sizes, prompts or LoRA strengths side by side, pick winners, show run differences on gallery tiles and review unrated work card by card with bulk **Mark Older Viewed** backlog cleanup.
- **Chat & External Tools:** ask a text model to write prompts, generate, edit, inspect gallery, Civitai and Reddit media, install Civitai LoRAs and organise your gallery; attach files, branch replies, connect outside MCP tool servers with per-tool approval and share read-only public chat links.
- **Dream & Taste:** generates images, comparisons and long videos while Radiance is idle, dealt as a deck of cards to keep or pass. Taste learns from your ratings and requests, steers Dream and suggestions, and enforces `Always` and `Never` rules.
- **Civitai & Reddit:** browse both inside Studio with a card-by-card **Review** swipe deck, spot compatible LoRAs with `Works Here` and `Won't Run Here` indicators and base-model filters, install LoRAs into Library, import media with prompts and send finds straight to Dream projects.
- **Gallery, Activity & GPU Sharing:** search, visual similarity, model family filters, collections, version history, public share links and ZIP export. Activity lets you reorder, pause, retry and see `Side by Side` GPU sharing live.
- **MCP Server:** drive Studio from Claude Desktop, LibreChat, Open WebUI or any Streamable HTTP MCP client under your account's permissions.
- **Administration & Library:** single-user, local password or OIDC single sign-on accounts and groups, `studio-agent` model, LoRA and fleet management, Radiance `/history` telemetry, per-card VRAM bars and proxied dashboard (`/admin/radiance/`), GPU use (`Automatic`, `Side by Side`, `Full Speed`), usage, performance, Bifrost cloud metrics, benchmarks, YAML settings export and standalone binary self-updates.

Chat, comparisons, Dream, storyboards, Taste, notifications and share links are on by default; Civitai, Reddit, cloud models and MCP are compiled-in plugins an administrator turns on in Administration › Plugins. See [`docs/features.md`](docs/features.md) for the full tour.

## Quick Start

Studio needs a running Radiance server (with at least one image model) and `ffmpeg` for thumbnails and video tools (the container images include `ffmpeg`). Once running, open <http://localhost:8787>.

- **Single binary** (Linux and macOS, single-user mode on this computer) from the [latest release](https://github.com/maxexcloo/studio/releases/latest):

  ```sh
  curl -fLo studio "https://github.com/maxexcloo/studio/releases/latest/download/studio-$(uname -s)-$(uname -m)" && chmod +x studio && ./studio
  ```

  On Windows, download [`studio-Windows-x86_64.exe`](https://github.com/maxexcloo/studio/releases/latest/download/studio-Windows-x86_64.exe) and run it.

- **Docker or Podman** (single-user mode):

  ```sh
  docker run -d --name studio --network host -v studio-data:/data ghcr.io/maxexcloo/studio:latest
  ```

- **Docker Compose** (with Radiance, `studio-agent` and local password accounts — copy [`config/.env.example`](config/.env.example) to `config/.env` and fill it in first):

  ```sh
  docker compose -f config/compose.yaml up -d
  ```

- **Kubernetes** (with OIDC single sign-on, cloud models and optional `studio-agent` — see [`config/kubernetes.yaml`](config/kubernetes.yaml) for the namespace and secrets):

  ```sh
  kubectl -n studio apply -f config/kubernetes.yaml
  ```

Secrets are passed through environment variables only (such as `STUDIO_RADIANCE_API_KEY` or `STUDIO_CIVITAI_API_KEY`), never written to YAML. Administration › Plugins names the variable each plugin needs.

## Documentation

| Guide                                                      | Covers                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [`docs/setup.md`](docs/setup.md)                           | Installation, Compose, Kubernetes, reverse proxies, `studio-agent`, MCP, backups |
| [`docs/features.md`](docs/features.md)                     | Every screen and workflow, and how Studio's parts link together                  |
| [`docs/configuration.md`](docs/configuration.md)           | All settings, defaults, plugins and environment variables                        |
| [`docs/troubleshooting.md`](docs/troubleshooting.md)       | Error messages, diagnostics and common self-hosting fixes                        |
| [`config/studio.example.yaml`](config/studio.example.yaml) | Complete generated reference of every YAML key                                   |
| [`SECURITY.md`](SECURITY.md)                               | Trust model, sessions, tokens and vulnerability reporting                        |

## Companion Projects & Integrations

Studio builds on and integrates directly with several open-source projects:

- **[Radiance](https://codeberg.org/StillDeadcode/radiance):** local multi-GPU inference engine powering Studio's image, video, audio, text, vision and embedding models.
- **[Redlib](https://github.com/redlib-org/redlib):** privacy-respecting Reddit frontend used by the optional Reddit plugin (with RSS enabled).
- **[Bifrost](https://github.com/maximhq/bifrost):** OpenAI-compatible AI gateway used for cloud text and embedding models, with optional Prometheus metrics surfaced in Administration › Performance.
- **[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI):** OpenAI-compatible proxy supported by the Cloud plugin for cloud media generation and optional weekly quota checks.
- **Model Benchmarking:** [BetterBench](https://github.com/GGZ14/BetterBench), [microBenchmark](https://github.com/Code000-211/microBenchmark) and [QualityBench](https://github.com/launch80/QualityBench) for evaluating Radiance's text models from Administration › Performance (run locally on `PATH` or as HTTP sidecars — container images live in [`maxexcloo/images`](https://github.com/maxexcloo/images)).

## Credits & Licence

Studio is a hard fork of [HEISS UI](https://github.com/tristmeister/HEISS-UI), based on [J-AI Studio](https://github.com/jasperdevs/J-AI-Studio). Studio is licensed under [AGPL-3.0](LICENSE). The HEISS UI and J-AI Studio code keeps its MIT copyright and licence notice in [NOTICE](NOTICE). Studio's typeface is [Mona Sans](https://github.com/github/mona-sans) by GitHub, under the SIL Open Font License, also in [NOTICE](NOTICE). The starter voices are recordings from the [CSTR VCTK Corpus](https://datashare.ed.ac.uk/handle/10283/3443) (version 0.92) by Junichi Yamagishi, Christophe Veaux and Kirsten MacDonald, University of Edinburgh, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted to MP3. The Civitai and Reddit logos are trademarks of their owners, used only to identify those sites.
