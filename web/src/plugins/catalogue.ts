import type { Catalogue } from "./registry.ts";

/** Every web plugin, keyed by the Go plugin ID it pairs with. Each loads as its own chunk. */
export const catalogue: Catalogue = {
  dream: () => import("./dream/index.ts"),
};
