import { invalidate } from "../../cache/lists.ts";
// Shares' events: a link made or revoked on any device refreshes that item's links. The key is
// keys.shares, written out so these handlers load without the queries.
import type { StudioPlugin } from "../define.ts";

const links = (id: number) => ({ queryKey: ["item", id, "shares"] });

export default {
  events: {
    "shares.created": (payload, client) => invalidate(client, links(payload.mediaId)),
    "shares.revoked": (payload, client) => invalidate(client, links(payload.mediaId)),
  },
  id: "shares",
} satisfies StudioPlugin;
