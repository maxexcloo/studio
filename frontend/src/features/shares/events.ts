// Shares' events: a link made or revoked on any device refreshes that item's or the chats' links, and
// revoking all empties every one.
import type { Query, QueryClient } from "@tanstack/query-core";

import { invalidate } from "../../data/cache/lists.ts";
import { keys } from "../../data/cache/queries.ts";
import { shareKeys } from "../../data/plugin-cache/shares.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";

const links = (id: number) => ({ queryKey: keys.shares(id) });
const relist = (_: unknown, client: QueryClient) =>
  invalidate(client, { queryKey: shareKeys.links });
const ofItem = (query: Query) => query.queryKey[0] === "item" && query.queryKey[2] === "shares";
/** Empties every list of links held once all are revoked, reading those on screen again. */
export function clearLinks(client: QueryClient) {
  client.setQueriesData({ predicate: ofItem }, []);
  client.setQueriesData({ queryKey: shareKeys.chats }, []);
  client.setQueriesData({ queryKey: shareKeys.links }, []);
  invalidate(client, { predicate: ofItem });
  invalidate(client, { queryKey: shareKeys.chats });
  relist(undefined, client);
}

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
    "shares.revoked.all": (_, client) => clearLinks(client),
    "shares.run.changed": relist,
    // A link to what is deleted opens nothing, so it leaves the list.
    "chat.conversation.deleted": relist,
    "gallery.purged": relist,
    "media.deleted": relist,
  },
  id: "shares",
} satisfies StudioPlugin;
