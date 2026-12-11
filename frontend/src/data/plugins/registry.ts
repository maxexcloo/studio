import type { QueryClient } from "@tanstack/query-core";

import type { StudioEvent } from "../../api/types.gen.ts";
import type { StudioPlugin } from "./define.ts";

export type Catalogue = Record<string, () => Promise<{ default: StudioPlugin }>>;

/** One event dispatcher over the plugins' handlers. */
export function createRegistry(plugins: StudioPlugin[]) {
  return {
    handle(client: QueryClient, event: StudioEvent) {
      for (const plugin of plugins) {
        const handle = plugin.events?.[event.type] as
          | ((payload: unknown, client: QueryClient) => void)
          | undefined;
        handle?.(event.payload, client);
      }
    },
  };
}

export type Registry = ReturnType<typeof createRegistry>;

/** Imports only the enabled plugins, so disabled ones are never fetched. */
export async function loadRegistry(catalogue: Catalogue, enabled: readonly string[]) {
  const loaders = enabled.flatMap((id) => catalogue[id] ?? []);
  return createRegistry(await Promise.all(loaders.map(async (load) => (await load()).default)));
}
