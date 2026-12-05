# Studio Next Web

The Studio Next web app: a typed client, an event-fed query cache, job lifecycle hooks, web plugins and the PWA layer. `src/index.ts` lists what the UI builds on.

```sh
npm ci
npm run dev          # Proxies /api to a Studio on localhost:8787
npm run check        # Lint and types
npm test             # Unit tests
npm run build        # Fails when the entry exceeds 150 KB gzip
STUDIO_BINARY=/path/to/studio npm run test:server
```

## Client Contract

Run `go generate ./web` from the repository root after changing a Go handler or event payload. Studio Next CI checks that `web/src/api/types.gen.ts` matches the Go source. Import `StudioRequest<"METHOD /path">` and `StudioResponse<"METHOD /path">` for JSON bodies, or look up the path parameters, query and transport in `StudioRoutes`. Provider-defined JSON is represented by `JSONValue`.

## Account Events

`startSync` opens one authenticated stream on `/api/events` over `fetch`, so every reconnect sends `Last-Event-ID` and the server replays what was missed. `StudioEventMap` maps each event name to its JSON payload. A `reset` event means the server could not replay the gap, so every active query refetches. The opening `heartbeat` follows any replay, so its cursor never skips pending events. Later heartbeats are SSE comments.

## Web Push

When the user opts in, read `GET /api/push/key` and use its public key with `PushManager.subscribe` as the application server key. Send the browser's subscription JSON, a stable device ID and a label to `POST /api/push/subscriptions`. Use `PUT /api/settings/notifications` to opt into individual notification kinds. To remove a device, call `DELETE /api/push/subscriptions/{id}` and unsubscribe it in the browser.

In the service worker's `push` handler, read the `PushNotification` payload. The deep link and optional thumbnail URL are relative to the Studio origin. Use `notificationclick` to open the deep link in the installed app. Studio attempts Push delivery only when the account has no active SSE stream.

## Legacy Import

Stop the legacy Studio or restore a snapshot that keeps `studio.sqlite` and its WAL together, then run `studio import-legacy --from <legacy data dir> --dry-run --fail-on-mismatch` to check it without writing. Drop `--dry-run` to import into the configured data directory; reruns update records in place.

## Radiance Fixtures

Run `go run ./cmd/fake-radiance` and point the Studio test configuration's `radiance.url` to `http://127.0.0.1:8090`. Use a disposable value for the configured API key environment variable. The fixture serves prebuilt images and videos and deterministic chat and embedding responses without a model or GPU.

To use the Go fixture in `web/test/server.test.ts`, build it with `go build -o /tmp/studio-fake-radiance ./cmd/fake-radiance`. Spawn that binary with `-listen 127.0.0.1:0`, read the URL on its first stdout line, and put that URL in the test's `radiance.url` setting. Submit model `fixture-image` and terminate the fixture alongside Studio in teardown. Keep the test's ffmpeg stand-in if CI should avoid running thumbnail transforms.
