# Studio Data Layer

The web app's data layer (`studio-web`): a typed client, an event-fed query cache, job lifecycle hooks, plugins and the PWA layer. `src/index.ts` lists what the app builds on. React and TanStack Query are peer dependencies that the app provides.

```sh
npm run check -w web        # Lint and types
npm test -w web             # Unit tests
STUDIO_BINARY=/path/to/studio npm run test:server -w web
```

## Client Contract

Run `go generate ./cmd/studiocontract` from the repository root after changing a Go handler or event payload. Studio Next CI checks that `web/src/api/types.gen.ts` matches the Go source. Import `StudioRequest<"METHOD /path">` and `StudioResponse<"METHOD /path">` for JSON bodies, or look up the path parameters, query and transport in `StudioRoutes`. Provider-defined JSON is represented by `JSONValue`.

## Service Worker

`src/pwa/` holds the service worker and its page side (`studio-web/pwa`). The frontend's build bundles `src/pwa/sw.ts` into `dist/sw.js` with the files the page loads up front, and calls `reloadForChunk()` when a route chunk a newer deploy removed fails to load.

## Account Events

`startSync` opens one authenticated stream on `/api/events` over `fetch`, so every reconnect sends `Last-Event-ID` and the server replays what was missed. `StudioEventMap` maps each event name to its JSON payload. A `reset` event means the server could not replay the gap, so every active query refetches. The opening `heartbeat` follows any replay, so its cursor never skips pending events. Later heartbeats are SSE comments.

## Web Push

When the user opts in, read `GET /api/push/key` and use its public key with `PushManager.subscribe` as the application server key. Send the browser's subscription JSON, a stable device ID and a label to `POST /api/push/subscriptions`. Use `PUT /api/settings/notifications` to opt into individual notification kinds. To remove a device, call `DELETE /api/push/subscriptions/{id}` and unsubscribe it in the browser.

In the service worker's `push` handler, read the `PushNotification` payload. The deep link and optional thumbnail URL are relative to the Studio origin. Use `notificationclick` to open the deep link in the installed app. Studio attempts Push delivery only when the account has no active SSE stream.

## Legacy Import

Check a stopped legacy Studio, or a snapshot that keeps `studio.sqlite` and its WAL together, without writing. The check copies the database into `TMPDIR`; an import copies it into the data directory.

```sh
studio import-legacy --from <legacy data dir> --dry-run --fail-on-mismatch
```

Import it into the data directory, copying its media into Studio's storage:

```sh
studio --config studio.yaml import-legacy --from <legacy data dir>
```

Until cutover, sync a live legacy Studio by mounting its data folder read-only and setting the `legacy` block shown in `config/studio.example.yaml`. `GET /api/admin/legacy-sync` reports the last sync and `POST /api/admin/legacy-sync` starts one. At cutover, stop the legacy Studio and Studio, run the import against the mount, which also copies every original Studio still reads from the mount, check the copy, then remove the `legacy` block and the mount:

```sh
studio --config studio.yaml verify-legacy-copy --from <legacy data dir> --samples 50
```

## Radiance Fixtures

Run `go run ./cmd/fake-radiance` and point `radiance.url` at `http://127.0.0.1:8090` for images, videos, chat and embeddings without a model or GPU.

## Native Clients

Studio also signs in native clients with PKCE (`auth.native-redirect-uris`) and sends them APNs notifications (`push.apns`), as [`config/studio.example.yaml`](../config/studio.example.yaml) shows. The parked iPhone app on the `expo` branch is their client.
