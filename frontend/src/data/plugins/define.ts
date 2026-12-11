// The web plugin contract: cache handlers for a plugin's own account events.
import type { QueryClient } from "@tanstack/query-core";

import type { StudioEventMap, StudioEventName } from "../../api/types.gen.ts";

/** Cache handlers for the plugin's own events, named `<plugin id>.<event>`. */
export type EventHandlers = {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
};

export type StudioPlugin = { events?: EventHandlers; id: string };
