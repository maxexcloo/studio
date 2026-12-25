# Studio

Studio is a clean, fast app for generating and refining images, videos and audio with [Radiance](https://codeberg.org/StillDeadcode/radiance). It is a single Go binary with its installable web app embedded.

|                                                             |                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| ![The gallery](docs/screenshots/desktop-light/images.png)   | ![The viewer](docs/screenshots/desktop-dark/viewer-image.png) |
| ![The composer](docs/screenshots/tablet-light/composer.png) | ![Dream on a phone](docs/screenshots/phone-dark/dream.png)    |

[`docs/screenshots`](docs/screenshots) holds each on desktop, tablet and phone, in light and dark.

## Features

- **Images, Videos & Audio:** generate them, edit them in words or by painting a mask, animate a picture, extend a clip and upscale. The LoRAs, references and settings on offer are those the model takes.
- **Ideas & Suggestions:** menus offer changes and motions written for the picture you are looking at, beside a library of templates.
- **Iterate:** say what to change and get the next step, vary a prompt several ways, or go back and branch.
- **Compare:** one prompt across models, seeds, sizes, prompts or LoRA strengths, side by side. Pick a winner.
- **Chat:** ask for what you want. A text model writes the prompts, makes and edits the media, looks at the results and can use outside tools.
- **Dream:** new images and videos made while Radiance is idle, dealt as a deck of cards to keep or pass.
- **Taste:** learns what you like from your ratings and requests, steers Dream and suggestions, and shows you all of it to change.
- **Civitai & Reddit:** browse them inside Studio, import media with its prompt, install LoRAs and turn finds into projects.
- **Characters:** save a person's looks and pictures, and use them again by name.
- **Gallery:** search, find similar items, collections, version history, sharing and export.
- **MCP:** drive Studio from Claude, LibreChat, Open WebUI or any other MCP client.
- **For Administrators:** accounts and groups, model files, usage, performance and benchmarks.

Chat, comparisons, notifications and share links are on from the start. Taste, Dream, Civitai, Reddit, cloud models and MCP are plugins an administrator turns on. [`docs/features.md`](docs/features.md) goes through each part and how they work together.

## Quick Start

Studio needs a Radiance server, and ffmpeg for thumbnails and video (the container images include it). It opens at <http://localhost:8787>.

- **Binary**, for one person on this computer, from the [latest release](https://github.com/maxexcloo/studio/releases/latest):

  ```sh
  curl -fLo studio "https://github.com/maxexcloo/studio/releases/latest/download/studio-$(uname -s)-$(uname -m)" && chmod +x studio && ./studio
  ```

- **Docker or Podman**, the same in a container:

  ```sh
  docker run -d --name studio --network host -v studio-data:/data ghcr.io/maxexcloo/studio:latest
  ```

- **Compose**, with Radiance, studio-agent and accounts with passwords ([`config/compose.yaml`](config/compose.yaml)):

  ```sh
  docker compose -f config/compose.yaml up -d
  ```

- **Kubernetes**, with single sign-on and cloud models ([`config/kubernetes.yaml`](config/kubernetes.yaml)):

  ```sh
  kubectl -n studio apply -f config/kubernetes.yaml
  ```

Services that need a key take it from an environment variable alone, such as `STUDIO_CIVITAI_API_KEY`, and Administration › Plugins names the one each plugin needs. [`docs/configuration.md`](docs/configuration.md#environment-variables) lists them.

[`docs/setup.md`](docs/setup.md) covers what each needs first, studio-agent, other apps and development; [`docs/troubleshooting.md`](docs/troubleshooting.md) explains Studio's messages.

## Configuration

Studio runs with defaults and no file. Administrators change settings and turn plugins on in the app; a `studio.yaml` passed with `--config` sets how Studio runs and fixes any setting it names. [`docs/configuration.md`](docs/configuration.md) has a table for each service and plugin, and [`config/studio.example.yaml`](config/studio.example.yaml) lists every key.

## Credits & Licence

Studio is a hard fork of [HEISS UI](https://github.com/tristmeister/HEISS-UI), based on [J-AI Studio](https://github.com/jasperdevs/J-AI-Studio). Studio is licensed under [AGPL-3.0](LICENSE). The HEISS UI and J-AI Studio code keeps its MIT copyright and licence notice in [NOTICE](NOTICE). Studio's typeface is [Mona Sans](https://github.com/github/mona-sans) by GitHub, under the SIL Open Font License, also in [NOTICE](NOTICE). The Civitai and Reddit logos are trademarks of their owners, used only to identify those sites.
