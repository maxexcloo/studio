# Studio Data Layer

The web app's data layer (`studio-web`): a typed client, an event-fed query cache, job lifecycle hooks, plugins and the PWA layer. `src/index.ts` lists what the app builds on. React and TanStack Query are peer dependencies that the app provides.

```sh
npm run check -w web        # Lint and types
npm test -w web             # Unit tests
STUDIO_BINARY=/path/to/studio npm run test:server -w web
```

## Client Contract

Run `go generate ./cmd/studiocontract` from the repository root after changing a Go handler or event payload. Studio CI checks that `web/src/api/types.gen.ts` matches the Go source. Import `StudioRequest<"METHOD /path">` and `StudioResponse<"METHOD /path">` for JSON bodies, or look up the path parameters, query and transport in `StudioRoutes`. Provider-defined JSON is represented by `JSONValue`.

## Service Worker

`src/pwa/` holds the service worker and its page side (`studio-web/pwa`). The frontend's build bundles `src/pwa/sw.ts` into `dist/sw.js` with the files the page loads up front, and calls `reloadForChunk()` when a route chunk a newer deploy removed fails to load.

## Account Events

`startSync` opens one authenticated stream on `/api/events` over `fetch`, so every reconnect sends `Last-Event-ID` and the server replays what was missed. `StudioEventMap` maps each event name to its JSON payload. A `reset` event means the server could not replay the gap, so every active query refetches. The opening `heartbeat` follows any replay, so its cursor never skips pending events. Later heartbeats are SSE comments.

## Radiance Fixtures

Run `go run ./cmd/fake-radiance` and point `radiance.url` at `http://127.0.0.1:8090` for images, videos, chat and embeddings without a model or GPU.

## Native Clients

Studio also signs in native clients with PKCE (`auth.native-redirect-uris`) and sends them APNs notifications (`push.apns`), as [`config/studio.example.yaml`](../config/studio.example.yaml) shows. The parked iPhone app on the `expo` branch is their client.
