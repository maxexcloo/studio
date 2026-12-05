// Compare's events keep the list and open comparisons current. Compare publishes its own changes;
// a variant's job finishing is a core job event, which refreshes only comparisons holding it. The
// key is compareKeys.all, written out so these handlers load without the queries.
const all = ["plugin", "compare"];
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import type { StoreJob } from "../../api/types.gen.ts";
import type { StudioPlugin } from "../define.ts";
import type { Comparison, ComparisonPage } from "./queries.ts";

const holds = (job: StoreJob) => (data: unknown) => {
  const comparisons = (data as InfiniteData<ComparisonPage> | undefined)?.pages?.flatMap(
    (page) => page.comparisons ?? [],
  ) ?? [data as Comparison | undefined];
  return comparisons.some((each) => each?.variants?.some((variant) => variant.jobId === job.id));
};

function settled(job: StoreJob, client: QueryClient) {
  const held = holds(job);
  void client.invalidateQueries({
    predicate: (query) =>
      query.queryKey[0] === all[0] && query.queryKey[1] === all[1] && held(query.state.data),
  });
}

export default {
  events: {
    "compare.changed": (_change, client) => void client.invalidateQueries({ queryKey: all }),
    "job.cancelled": settled,
    "job.done": settled,
    "job.failed": settled,
  },
  id: "compare",
  title: "Compare",
} satisfies StudioPlugin;
