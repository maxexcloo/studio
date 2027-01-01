import type { QueryClient } from "@tanstack/query-core";

import type { StudioEvent } from "../../api/types.gen.ts";
import { handleEvent } from "../cache/handlers.ts";
import type { StudioPlugin } from "./define.ts";

export type Catalogue = Record<string, () => Promise<{ default: StudioPlugin }>>;

/** One event dispatcher over the plugins' handlers. */
export function createRegistry(plugins: StudioPlugin[]) {
  return {
    handle(client: QueryClient, event: StudioEvent) {
      for (const plugin of plugins) handleEvent(plugin.events, client, event);
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;

/** Imports only the enabled plugins, so disabled ones are never fetched. */
export async function loadRegistry(catalogue: Catalogue, enabled: readonly string[]) {
  const loaders = enabled.flatMap((id) => catalogue[id] ?? []);
  return createRegistry(await Promise.all(loaders.map(async (load) => (await load()).default)));
}
