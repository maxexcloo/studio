// Shares' events: a link made or revoked on any device refreshes that item's or the chats' links.
import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../data/cache/lists.ts";
import { keys, shareKeys } from "../../data/cache/queries.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";

const links = (id: number) => ({ queryKey: keys.shares(id) });
const relist = (_: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: shareKeys.links });

export default {
  events: {
    "shares.chat.changed": (payload, client) => {
      invalidate(client, { queryKey: shareKeys.chats });
      relist(payload, client);
    },
    "shares.created": (payload, client) => {
      invalidate(client, links(payload.mediaId));
      relist(payload, client);
    },
    "shares.revoked": (payload, client) => {
      invalidate(client, links(payload.mediaId));
      relist(payload, client);
    },
    "shares.run.changed": relist,
    // A link to what is deleted opens nothing, so it leaves the list.
    "chat.conversation.deleted": relist,
    "gallery.purged": relist,
    "media.deleted": relist,
  },
  id: "shares",
} satisfies StudioPlugin;
