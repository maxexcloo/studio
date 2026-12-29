// Storyboard's events keep the list and an open storyboard current, as does a character one names
// being renamed or deleted, a change of default models, a still's or clip's job starting again or settling and one leaving or coming
// back. The keys are storyboardKeys', written out so these handlers load without the queries.
import type { QueryClient } from "@tanstack/query-core";

import type { StoreJob, StoreMedia, StoryboardStoryboard } from "../../api/types.gen.ts";
import { invalidate } from "../../data/cache/lists.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";

const all = ["plugin", "storyboard"];
const refresh = (_: unknown, client: QueryClient) => invalidate(client, { queryKey: all });
const changed = ({ id }: { id: number }, client: QueryClient) => {
  invalidate(client, { queryKey: [...all, "list"] });
  invalidate(client, { queryKey: [...all, "storyboard", id] });
};

type Shot = NonNullable<StoryboardStoryboard["shots"]>[number];
function holding(client: QueryClient, held: (shot: Shot) => boolean, video?: number) {
  for (const [, board] of client.getQueriesData<StoryboardStoryboard>({
    queryKey: [...all, "storyboard"],
  }))
    if (board?.shots?.some(held) || (video && board?.video?.id === video)) changed(board, client);
}
// A retry is a job of its own, which names the first of its line.
const job = (j: StoreJob, client: QueryClient) =>
  holding(client, (s) =>
    [s.job, s.clipJob].some((of) => !!of && [j.id, j.retryOf].includes(of.first)),
  );

export default {
  events: {
    "character.deleted": refresh,
    "character.saved": refresh,
    "job.cancelled": job,
    "job.done": job,
    "job.failed": job,
    "job.queued": job,
    // The default video model or what it makes may be another, and so the shots' lengths.
    "library.fleet.changed": refresh,
    "media.created": (m: StoreMedia, client) => {
      const [kind, id] = (m.originRef ?? "").split(":");
      if (kind === "storyboard") changed({ id: Number(id) }, client);
    },
    "media.deleted": ({ id }, client) =>
      holding(client, (s) => s.still?.id === id || s.clip?.id === id, id),
    "preferences.changed": refresh,
    "preferences.patched": refresh,
    "settings.work": refresh,
    "storyboard.changed": changed,
  },
  id: "storyboard",
} satisfies StudioPlugin;
