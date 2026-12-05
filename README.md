# Studio

Studio is a workspace for generating and refining images and videos with [Radiance](https://github.com/maxexcloo/radiance). It is a single Go binary with its installable web app embedded.

## Run

Copy [`config/studio.example.yaml`](config/studio.example.yaml), point `radiance.url` at your Radiance server and check it with `studio --config studio.yaml --check`. Secrets are read from the environment variables the file names.

Build the web app first so the image embeds it rather than a placeholder page.

```sh
npm ci && npm run build -w frontend
docker build -t studio .
docker run -d --name studio -p 127.0.0.1:8787:8787 -e RADIANCE_API_KEY -v "$PWD/studio.yaml:/etc/studio/studio.yaml:ro" -v studio-data:/data studio --config /etc/studio/studio.yaml
```

[`config/compose.yaml`](config/compose.yaml) runs Radiance and Studio side by side.

## Development

Use [Mise](https://mise.jdx.dev/): `mise run setup`, then `mise run check` for the Go and web checks and `mise run build` for a binary with the web app. With a Studio running, `STUDIO_ORIGIN=http://127.0.0.1:8787 npm run dev -w frontend` serves the web app with hot reload. [`web/README.md`](web/README.md) covers its data layer and client contract. `mise run screenshots` compares key screens with the baseline in [`frontend/e2e/screenshots`](frontend/e2e/screenshots) in the Playwright container (Podman or Docker), and `mise run screenshots:update` regenerates it.

The app that runs at studio.excloo.com until Studio replaces it lives on the [`legacy`](https://github.com/maxexcloo/studio/tree/legacy) branch, and the parked Expo app on [`expo`](https://github.com/maxexcloo/studio/tree/expo).

## Credits & Licence

Studio is a hard fork of [HEISS UI](https://github.com/tristmeister/HEISS-UI), based on [J-AI Studio](https://github.com/jasperdevs/J-AI-Studio). Studio is licensed under [AGPL-3.0](LICENSE). The HEISS UI and J-AI Studio code, and the MantineHub theme adapted from RubixCube Innovations, keep their MIT copyright and licence notices in [NOTICE](NOTICE).
