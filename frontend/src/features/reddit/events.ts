// Reddit's own changes on any device: saved feeds and bookmarks. The keys are written out so these
// handlers load without the queries.
import { invalidate } from "../../data/cache/lists.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";

export default {
  events: {
    "reddit.bookmark.changed": (_change, client) =>
      invalidate(client, { queryKey: ["plugin", "reddit", "bookmarks"] }),
    "reddit.feeds.changed": (_change, client) =>
      invalidate(client, { queryKey: ["plugin", "reddit", "feeds"] }),
    "reddit.hides.changed": (_change, client) =>
      invalidate(client, { queryKey: ["plugin", "reddit", "hides"] }),
  },
  id: "reddit",
} satisfies StudioPlugin;
