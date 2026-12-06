// The day's cloud use changes as work runs or an administrator raises a limit; the event carries
// the account's new usage. The key is written out so the handler loads without the queries.
import type { StudioPlugin } from "../define.ts";

export default {
  events: {
    "cloud.quota": (usage, client) => client.setQueryData(["plugin", "cloud", "usage"], usage),
  },
  id: "cloud",
  title: "Cloud",
} satisfies StudioPlugin;
