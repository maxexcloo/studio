// How a module lists what it does to the cache for each event, and passes one on.
import type { QueryClient } from "@tanstack/query-core";

import type { StudioEvent, StudioEventMap, StudioEventName } from "../../api/types.gen.ts";

export type EventHandlers = {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
};

/** Gives an event to its handler, if there is one. */
export function handleEvent(
  handlers: EventHandlers | undefined,
  client: QueryClient,
  event: StudioEvent,
) {
  const handle = handlers?.[event.type] as
    | ((payload: unknown, client: QueryClient) => void)
    | undefined;
  handle?.(event.payload, client);
}
