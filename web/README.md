# Studio Next Client Contract

Run `go generate ./web` from the repository root after changing a Go handler or event payload. Studio Next CI checks that `web/src/api/types.gen.ts` matches the Go source. Import `StudioRequest<"METHOD /path">` and `StudioResponse<"METHOD /path">` for JSON bodies, or look up the path parameters, query and transport in `StudioRoutes`. Provider-defined JSON is represented by `JSONValue`.

## Account Events

Open one authenticated `EventSource` on `/api/events`. Subscribe by event name. `StudioEventMap` maps each name to its JSON payload, and `StudioEvent` is the corresponding discriminated union.

```ts
import type { StudioEventMap, StudioEventName } from "./src/api/types.gen";

export function listen<K extends StudioEventName>(
  stream: EventSource,
  name: K,
  receive: (payload: StudioEventMap[K]) => void,
) {
  const onEvent: EventListener = (event) => {
    const message = event as MessageEvent<string>;
    receive(JSON.parse(message.data) as StudioEventMap[K]);
  };
  stream.addEventListener(name, onEvent);
  return () => stream.removeEventListener(name, onEvent);
}
```

The browser supplies `Last-Event-ID` on reconnect. A `reset` event means the server could not replay the missing events. Reload the affected application state through the REST API when it arrives. Heartbeats are SSE comments, so they do not need an event listener.

## Web Push

When the user opts in, read `GET /api/push/key` and use its public key with `PushManager.subscribe` as the application server key. Send the browser's subscription JSON, a stable device ID and a label to `POST /api/push/subscriptions`. Use `PUT /api/settings/notifications` to opt into individual notification kinds. To remove a device, call `DELETE /api/push/subscriptions/{id}` and unsubscribe it in the browser.

In the service worker's `push` handler, read the `PushNotification` payload. The deep link and optional thumbnail URL are relative to the Studio origin. Use `notificationclick` to open the deep link in the installed app. Studio attempts Push delivery only when the account has no active SSE stream.
