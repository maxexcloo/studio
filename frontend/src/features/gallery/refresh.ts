import type { QueryClient } from "@tanstack/query-core";

import type { Kind } from "../../app/gallery/gallery-state";
import { keys, VIDEO_AUDIO } from "../../data/cache/queries";

/** Reads one gallery's lists, timelines, counts and filters again, however each is narrowed; the other stays. */
export const refreshGallery = (client: QueryClient, kind: Kind) =>
  Promise.all(
    (kind === "image" ? [kind] : [kind, "audio", VIDEO_AUDIO])
      .flatMap((kind) => [
        keys.facets({ kind }),
        keys.media({ kind }),
        keys.pageCounts(kind),
        keys.timeline({ kind }),
      ])
      .map((queryKey) => client.invalidateQueries({ queryKey })),
  );
