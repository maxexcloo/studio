import type { QueryClient } from "@tanstack/query-core";

import type { Kind } from "../../app/gallery/gallery-state";
import { keys } from "../../data/cache/queries";

/** Reads one gallery's lists, timelines, counts and filters again, however each is narrowed; the others stay. */
export const refreshGallery = (client: QueryClient, kind: Kind) =>
  Promise.all(
    [
      keys.facets({ kind }),
      keys.media({ kind }),
      keys.pageCounts(kind),
      keys.timeline({ kind }),
    ].map((queryKey) => client.invalidateQueries({ queryKey })),
  );
