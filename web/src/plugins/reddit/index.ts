// Reddit's own changes on any device: saved feeds and bookmarks. The keys are written out so these
// handlers load without the queries.
import type { StudioPlugin } from "../define.ts";

export default {
  events: {
    "reddit.bookmark.changed": (_change, client) =>
      void client.invalidateQueries({ queryKey: ["plugin", "reddit", "bookmarks"] }),
    "reddit.feeds.changed": (_change, client) =>
      void client.invalidateQueries({ queryKey: ["plugin", "reddit", "feeds"] }),
  },
  id: "reddit",
  title: "Reddit",
} satisfies StudioPlugin;
