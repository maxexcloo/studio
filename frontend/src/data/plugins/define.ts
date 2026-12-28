// The web plugin contract: cache handlers for a plugin's own account events, and what it adds to the shell.
import type { QueryClient } from "@tanstack/query-core";
import type { IconNode } from "lucide";
import type { Component } from "solid-js";

import type { StudioEventMap, StudioEventName } from "../../api/types.gen.ts";

/** Cache handlers for the plugin's own events, named `<plugin id>.<event>`. */
type EventHandlers = {
  [K in StudioEventName]?: (payload: StudioEventMap[K], client: QueryClient) => void;
};

export type StudioPlugin = { events?: EventHandlers; id: string };

/** What a plugin adds to the shell (`features/shell/plugins.ts`), declared in `features/<id>/plugin.ts` and shown only while it runs. */
export type PluginUI = {
  id: string;
  /** Its page's tab; the owner's page order is the shell's. */
  tab?: { icon: IconNode; label: string };
  /** Its page's, or its own address's, screen. */
  screen?: Component;
  /** Its page's first data, fetched ahead of a visit. */
  preload?: () => void;
  /** Addresses of its own, which go to Images while it's off. */
  paths?: string[];
  /** Its surface in the shortcut list. */
  shortcuts?: string;
};
