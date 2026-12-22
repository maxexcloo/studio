// Compare's events keep the list and open comparisons current. Compare publishes its own changes;
// a variant's job settling or its media leaving is a core event, which refreshes only the
// comparisons that hold it, and its media changing patches them in place. The key is compareKeys.all, written out so these handlers load without
// the queries.
const all = ["plugin", "compare"];
import type { InfiniteData, QueryClient } from "@tanstack/query-core";

import type { StoreJob, StoreMedia } from "../../../api/types.gen.ts";
import { patch, refreshSoon } from "../../cache/lists.ts";
import { keys } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import type { Comparison, ComparisonPage } from "./queries.ts";

type Holds = (variant: NonNullable<Comparison["variants"]>[number]) => boolean;

function refresh(client: QueryClient, held: Holds) {
  const holds = (data: unknown) => {
    const comparisons = (data as InfiniteData<ComparisonPage> | undefined)?.pages?.flatMap(
      (page) => page.comparisons ?? [],
    ) ?? [data as Comparison | undefined];
    return comparisons.some((each) => each?.variants?.some(held));
  };
  void client.invalidateQueries({
    predicate: (query) =>
      query.queryKey[0] === all[0] && query.queryKey[1] === all[1] && holds(query.state.data),
  });
}

const settled = (job: StoreJob, client: QueryClient) =>
  refresh(client, (variant) => variant.jobId === job.id);

const media = ({ id }: { id: number }, client: QueryClient) =>
  refresh(client, (variant) => Boolean(variant.media?.some((m) => m.id === id)));

const changed = (item: StoreMedia, client: QueryClient) => {
  const apply = (c: Comparison): Comparison =>
    c.variants?.some((v) => v.media?.some((m) => m.id === item.id))
      ? {
          ...c,
          variants: c.variants.map((v) => ({
            ...v,
            media: v.media?.map((m) => (m.id === item.id ? { ...m, ...item } : m)) ?? v.media,
          })),
        }
      : c;
  // A read already under way may predate the change, so `patch` reads again after it.
  for (const { queryKey } of client.getQueryCache().findAll({ queryKey: [...all, "comparison"] }))
    patch<Comparison>(client, queryKey, apply);
};

export default {
  events: {
    "compare.changed": (_change, client) => {
      void client.invalidateQueries({ queryKey: all });
      // The gallery counts how many of its items are compared.
      refreshSoon(client, keys.pageCountLists);
    },
    "job.cancelled": settled,
    "job.done": settled,
    "job.failed": settled,
    "media.deleted": media,
    "media.marked": changed,
    "media.updated": changed,
    "media.verdict": changed,
  },
  id: "compare",
} satisfies StudioPlugin;
