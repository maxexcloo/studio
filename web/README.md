# Studio Data Layer

The Expo app's data layer (`studio-web`): a typed client, an event-fed query cache, job lifecycle hooks, plugins and the PWA layer. `src/index.ts` lists what the app builds on, on iPhone and on the web. React, React Native, Expo and TanStack Query are peer dependencies that the app provides.

```sh
npm run check -w web        # Lint, and types for the web and native builds
npm test -w web             # Unit tests
STUDIO_BINARY=/path/to/studio npm run test:server -w web
```

## Client Contract

Run `go generate ./cmd/studiocontract` from the repository root after changing a Go handler or event payload. Studio Next CI checks that `web/src/api/types.gen.ts` matches the Go source. Import `StudioRequest<"METHOD /path">` and `StudioResponse<"METHOD /path">` for JSON bodies, or look up the path parameters, query and transport in `StudioRoutes`. Provider-defined JSON is represented by `JSONValue`.

## Platforms

Shared code never touches browser globals; lint enforces it. Each `src/platform/` module has a `.web.ts` and a `.native.ts` file with the same exports, which Metro (and Vitest, for tests) choose by platform: the server origin and fetch, app foreground and network state, sign-in, and Push. Import them without an extension so the bundler can choose. Web-only code, such as the service worker and its update flow in `src/pwa/`, is imported only by the app's web build (`studio-web/pwa`); the app's build bundles `src/pwa/sw.ts` into the export's `sw.js`.

The native app talks to the server named by `EXPO_PUBLIC_STUDIO_ORIGIN` through `expo/fetch`, which streams the event stream's body. It signs in through the system authentication browser and sends the resulting session token as a bearer token. Show media with `mediaSource(path)`, which adds that token on native. Mount `useNotifications(open)` once in the root layout to follow notification links and keep the APNs token registered.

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

Until cutover, sync a live legacy Studio by mounting its data folder read-only and setting the `legacy` block shown in `config/studio.example.yaml`. `GET /api/admin/legacy-sync` reports the last sync and `POST /api/admin/legacy-sync` starts one. At cutover, stop the legacy Studio, run the import against the mount, then remove the `legacy` block and the mount.

## Radiance Fixtures

Run `go run ./cmd/fake-radiance` and point `radiance.url` at `http://127.0.0.1:8090` for images, videos, chat and embeddings without a model or GPU.

## Native iPhone Sign-In

List the app's exact redirect URIs in `auth.native-redirect-uris`. Open `/api/auth/login?redirect_uri=…&code_challenge=…&code_challenge_method=S256` in an authentication session, exchange the returned `code` and PKCE verifier at `POST /api/auth/token` for a token, and send it as `Authorization: Bearer`. Failures return `error` and `error_description`. [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)

## Native iPhone Push

Set `push.apns` in Studio's YAML to the Apple team ID, key ID and app bundle ID as the topic. Supply the multiline contents of the Apple `.p8` key through the environment variable named by `key-env`. Leave the block absent to disable native registration. [Apple APNs documentation](https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns)

After the iPhone user grants permission, get the native token from `expo-notifications` with `getDevicePushTokenAsync()`. Send its hexadecimal `data` as `token`, with a stable installation `deviceId`, a `label` and the build's APNs `environment` (`sandbox` for development builds, `production` for TestFlight and App Store builds), to `POST /api/push/apns` using the Studio session. Register token changes through the same route. `GET /api/push/subscriptions` lists both providers, each native device's environment and whether APNs is enabled. Remove a native registration through `DELETE /api/push/subscriptions/{id}` while still signed in when opting the device out or signing out. [Expo native push documentation](https://docs.expo.dev/push-notifications/sending-notifications-custom/)

Both providers use `/api/settings/notifications` and send only when the account has no live SSE stream. Native alerts use `aps.alert` for their title and body, the default sound, and `aps.badge` for the account's unseen finished jobs; call `POST /api/push/seen` once the user has seen them to clear the count. `url` and optional `thumbnailUrl` sit at the top level of the APNs payload, which `expo-notifications` exposes as `request.trigger.payload` rather than `content.data`. Fetch the thumbnail with the Studio session.
