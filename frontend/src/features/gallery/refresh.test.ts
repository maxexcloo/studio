import { QueryClient } from "@tanstack/query-core";
import { expect, test } from "vitest";

import { keys } from "../../data/cache/queries";
import { refreshGallery } from "./refresh";

test("pulling a gallery reads only its own kind again, however its lists are narrowed", async () => {
  const client = new QueryClient();
  const of = (kind: string) => [
    keys.facets({ kind, q: "cat" }),
    keys.media({ kind, sort: "newest", q: "cat" }),
    keys.pageCounts(kind),
    keys.timeline({ kind, q: "cat" }),
  ];
  for (const kind of ["image", "video", "audio"])
    for (const key of of(kind)) client.setQueryData(key, {});
  await refreshGallery(client, "video");
  const stale = client
    .getQueryCache()
    .findAll({ predicate: (q) => q.state.isInvalidated })
    .map((q) => q.queryKey);
  expect(stale).toHaveLength(4);
  expect(stale).toEqual(expect.arrayContaining(of("video")));
});
