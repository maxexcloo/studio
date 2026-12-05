import type { QueryClient } from "@tanstack/react-query";

import type { StudioEvent } from "../api/types.gen.ts";
import type { StudioPlugin } from "./define.ts";

export type Catalogue = Record<string, () => Promise<{ default: StudioPlugin }>>;

const byOrder = <T extends { order: number }>(items: T[]) =>
  items.toSorted((a, b) => a.order - b.order);

/** Flattens plugins into ordered contribution lists and one event dispatcher. */
export function createRegistry(plugins: StudioPlugin[]) {
  return {
    composerTools: byOrder(plugins.flatMap((plugin) => plugin.composerTools ?? [])),
    handle(client: QueryClient, event: StudioEvent) {
      for (const plugin of plugins) {
        const handle = plugin.events?.[event.type] as
          | ((payload: unknown, client: QueryClient) => void)
          | undefined;
        handle?.(event.payload, client);
      }
    },
    itemActions: byOrder(plugins.flatMap((plugin) => plugin.itemActions ?? [])),
    plugins,
    settings: byOrder(plugins.flatMap((plugin) => plugin.settings ?? [])),
    spaces: byOrder(plugins.flatMap((plugin) => plugin.spaces ?? [])),
  };
}

export type Registry = ReturnType<typeof createRegistry>;

/** Imports only the enabled plugins, so disabled ones are never fetched. */
export async function loadRegistry(catalogue: Catalogue, enabled: readonly string[]) {
  const loaders = enabled.flatMap((id) => catalogue[id] ?? []);
  return createRegistry(await Promise.all(loaders.map(async (load) => (await load()).default)));
}
