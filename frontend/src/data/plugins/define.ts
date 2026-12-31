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

/** What a plugin adds to the shell (`app/pages/plugins.ts`), shown only while it runs. */
export type PluginUI = {
  id: string;
  /** Its page's tab; the owner's page order is the shell's. */
  tab?: { icon: IconNode; label: string };
  /** Addresses of its own, which go to Images while it's off. */
  paths?: string[];
  /** Its surface in the shortcut list. */
  shortcuts?: string;
};

/** A plugin's code for the shell, declared in `features/<id>/plugin.ts`. */
export type PluginScreen = {
  /** Its page's, or its own address's, screen. */
  screen: Component & { preload: () => Promise<unknown> };
  /** What its own address with something open shows over the page, for a plugin with a page too. */
  over?: Component;
  /** Its page's first data, fetched ahead of a visit; as Studio starts, `path` is the address it opens at. */
  preload?: (path?: string) => void;
};
