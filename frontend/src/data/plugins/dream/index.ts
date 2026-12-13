import { patch } from "../../cache/lists.ts";
import { keys } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import { cardSeen, dreamKeys, type DreamCards, type DreamState } from "./queries.ts";

export default {
  events: {
    // A card change moves its jobs, media, counts and every view and project it shows in. A decided
    // card only leaves the decks, which need no reload for it.
    "dream.card": (card, client) => {
      cardSeen.set(card.id, performance.now());
      const decided = "status" in card && card.status === "decided";
      if (decided)
        client.setQueriesData<DreamCards>(
          { queryKey: dreamKeys.cards },
          (list) => list && { ...list, cards: (list.cards ?? []).filter((c) => c.id !== card.id) },
        );
      void client.invalidateQueries({
        queryKey: dreamKeys.all,
        predicate: (q) => !decided || q.queryKey[2] !== "cards",
      });
      // Keeping or withdrawing a verdict adds media to or removes it from the gallery.
      const changed = [
        ...("galleryAdded" in card ? (card.galleryAdded ?? []) : []),
        ...("galleryRemoved" in card ? (card.galleryRemoved ?? []) : []),
      ];
      if (changed.length === 0) return;
      void client.invalidateQueries({ queryKey: keys.mediaLists });
      for (const id of changed) void client.invalidateQueries({ queryKey: keys.item(id) });
    },
    "dream.project": (_, client) => void client.invalidateQueries({ queryKey: dreamKeys.all }),
    "dream.proposal": (_, client) => void client.invalidateQueries({ queryKey: dreamKeys.inbox }),
    "dream.quota": (payload, client) => {
      if ("allocation" in payload) {
        patch<DreamState>(client, dreamKeys.state, (state) => ({
          ...state,
          allocation: payload.allocation,
        }));
      } else if ("policy" in payload) {
        // The policy's version moved; its limits and override change every account's state.
        for (const queryKey of [dreamKeys.count, dreamKeys.policy, dreamKeys.state])
          void client.invalidateQueries({ queryKey });
      } else if (payload.kind === "image" || payload.kind === "video") {
        patch<DreamState>(client, dreamKeys.state, (state) => ({
          ...state,
          [payload.kind]: payload.quota,
        }));
      }
    },
    // An account's settings change sends its whole state, which may turn Dream off and its badge
    // with it; the worker sends its status alone.
    "dream.state": (change, client) => {
      patch<DreamState>(client, dreamKeys.state, (state) => ({ ...state, ...change }));
      if ("effective" in change) void client.invalidateQueries({ queryKey: dreamKeys.count });
    },
  },
  id: "dream",
} satisfies StudioPlugin;
