// Compare's events keep the list and open comparisons current. Compare publishes its own changes;
// a variant's job settling or its media leaving is a core event, which refreshes only the
// comparisons that hold it. The key is compareKeys.all, written out so these handlers load without
// the queries.
const all = ["plugin", "compare"];
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import type { StoreJob } from "../../api/types.gen.ts";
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
  refresh(client, (variant) => Boolean(variant.mediaIds?.includes(id)));

export default {
  events: {
    "compare.changed": (_change, client) => void client.invalidateQueries({ queryKey: all }),
    "job.cancelled": settled,
    "job.done": settled,
    "job.failed": settled,
    "media.deleted": media,
    "media.purged": media,
    // A comparison leaves out its deleted media, so nothing says which one a restore returns to.
    "media.restored": (_item, client) => void client.invalidateQueries({ queryKey: all }),
  },
  id: "compare",
  title: "Compare",
} satisfies StudioPlugin;
