import { patch } from "../../cache/lists.ts";
import { keys } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import { dreamKeys, type DreamState } from "./queries.ts";

export default {
  events: {
    // A card change moves its jobs, media and the pending and ready counts together.
    "dream.card": (card, client) => {
      void client.invalidateQueries({ queryKey: dreamKeys.cards });
      void client.invalidateQueries({ queryKey: dreamKeys.state });
      // Keeping or withdrawing a verdict adds media to or removes it from the gallery.
      const changed = [
        ...("galleryAdded" in card ? (card.galleryAdded ?? []) : []),
        ...("galleryRemoved" in card ? (card.galleryRemoved ?? []) : []),
      ];
      if (changed.length === 0) return;
      void client.invalidateQueries({ queryKey: keys.mediaLists });
      for (const id of changed) void client.invalidateQueries({ queryKey: keys.item(id) });
    },
    "dream.quota": (payload, client) => {
      if ("allocation" in payload) {
        patch<DreamState>(client, dreamKeys.state, (state) => ({
          ...state,
          allocation: payload.allocation,
        }));
      } else if (!("quota" in payload)) {
        void client.invalidateQueries({ queryKey: dreamKeys.state });
      } else if (payload.kind === "image" || payload.kind === "video") {
        patch<DreamState>(client, dreamKeys.state, (state) => ({
          ...state,
          [payload.kind]: payload.quota,
        }));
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
} satisfies StudioPlugin;
