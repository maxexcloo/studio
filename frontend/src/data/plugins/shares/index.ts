import type { QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../cache/lists.ts";
// Shares' events: a link made or revoked on any device refreshes that item's or the chats' links. An item's key is
// keys.shares, written out so these handlers load without the queries.
import type { StudioPlugin } from "../define.ts";
import { shareKeys } from "./queries.ts";

const links = (id: number) => ({ queryKey: ["item", id, "shares"] });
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
