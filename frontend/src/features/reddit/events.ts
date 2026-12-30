// Reddit's own changes on any device: saved feeds, bookmarks and what is hidden.
import { invalidate } from "../../data/cache/lists.ts";
import { hidesKey } from "../../data/plugin-cache/hides.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";
import { redditKeys } from "./cache.ts";

export default {
  events: {
    "reddit.bookmark.changed": (_change, client) =>
      invalidate(client, { queryKey: redditKeys.bookmarks }),
    "reddit.feeds.changed": (_change, client) => invalidate(client, { queryKey: redditKeys.feeds }),
    "reddit.hides.changed": (_change, client) =>
      invalidate(client, { queryKey: hidesKey("reddit") }),
  },
  id: "reddit",
} satisfies StudioPlugin;
