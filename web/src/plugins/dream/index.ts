import { patch } from "../../cache/lists.ts";
import { definePlugin } from "../define.ts";
import { dreamKeys, type DreamState } from "./queries.ts";

export default definePlugin({
  events: {
    // A card change moves its jobs, media and the pending and ready counts together.
    "dream.card": (_card, client) => {
      void client.invalidateQueries({ queryKey: dreamKeys.cards });
      void client.invalidateQueries({ queryKey: dreamKeys.state });
    },
    "dream.quota": ({ kind, quota }, client) => {
      if (kind === "image" || kind === "video") {
        patch<DreamState>(client, dreamKeys.state, (state) => ({ ...state, [kind]: quota }));
      }
    },
    "dream.state": (settings, client) =>
      patch<DreamState>(client, dreamKeys.state, (state) => ({
        ...state,
        settings: { ...state.settings, ...settings },
      })),
  },
  id: "dream",
  title: "Dream",
});
