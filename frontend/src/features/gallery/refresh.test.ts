import { QueryClient } from "@tanstack/query-core";
import { expect, test } from "vitest";

import { keys } from "../../data/cache/queries";
import { refreshGallery } from "./refresh";

test("pulling a gallery reads only its own kinds again, however its lists are narrowed", async () => {
  const client = new QueryClient();
  const of = (kind: string) => [
    keys.facets({ kind, q: "cat" }),
    keys.media({ kind, sort: "newest", q: "cat" }),
    keys.pageCounts(kind),
    keys.timeline({ kind, q: "cat" }),
  ];
  for (const kind of ["image", "video", "audio", "video,audio"])
    for (const key of of(kind)) client.setQueryData(key, {});
  await refreshGallery(client, "video");
  const stale = client
    .getQueryCache()
    .findAll({ predicate: (q) => q.state.isInvalidated })
    .map((q) => q.queryKey);
  expect(stale).toHaveLength(12);
  for (const kind of ["video", "audio", "video,audio"])
    expect(stale).toEqual(expect.arrayContaining(of(kind)));
});
