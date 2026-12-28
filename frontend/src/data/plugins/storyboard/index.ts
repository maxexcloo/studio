// Storyboard's events keep the list and an open storyboard current, as does a character one names
// being renamed or deleted, a still's job starting again or settling and a still leaving or coming
// back. The keys are storyboardKeys', written out so these handlers load without the queries.
import type { QueryClient } from "@tanstack/query-core";

import type { StoreJob, StoreMedia, StoryboardStoryboard } from "../../../api/types.gen.ts";
import { invalidate } from "../../cache/lists.ts";
import type { StudioPlugin } from "../define.ts";

const all = ["plugin", "storyboard"];
const refresh = (_: unknown, client: QueryClient) => invalidate(client, { queryKey: all });
const changed = ({ id }: { id: number }, client: QueryClient) => {
  invalidate(client, { queryKey: [...all, "list"] });
  invalidate(client, { queryKey: [...all, "storyboard", id] });
};

type Shot = NonNullable<StoryboardStoryboard["shots"]>[number];
function holding(client: QueryClient, held: (shot: Shot) => boolean) {
  for (const [, board] of client.getQueriesData<StoryboardStoryboard>({
    queryKey: [...all, "storyboard"],
  }))
    if (board?.shots?.some(held)) changed(board, client);
}
// A retry is a job of its own, which names the first of its line.
const job = (j: StoreJob, client: QueryClient) =>
  holding(client, (s) => !!s.job && [j.id, j.retryOf].includes(s.job.first));

export default {
  events: {
    "character.deleted": refresh,
    "character.saved": refresh,
    "job.cancelled": job,
    "job.done": job,
    "job.failed": job,
    "job.queued": job,
    "media.created": (m: StoreMedia, client) => {
      const [kind, id] = (m.originRef ?? "").split(":");
      if (kind === "storyboard") changed({ id: Number(id) }, client);
    },
    "media.deleted": ({ id }, client) => holding(client, (s) => s.still?.id === id),
    "storyboard.changed": changed,
  },
  id: "storyboard",
} satisfies StudioPlugin;
