import { patch } from "../../cache/lists.ts";
import { upsertMedia } from "../../cache/media.ts";
import { keys, queries } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import { cardSeen, dreamKeys, type DreamCards, type DreamState } from "./queries.ts";

export default {
  events: {
    // A card shows in the decks, comparisons, Past and projects; its status also moves the counts,
    // and a verdict the keep rates. A decided card only leaves the decks, which need no reload for it.
    "dream.card": (card, client) => {
      cardSeen.set(card.id, performance.now());
      const status = "status" in card;
      const decided = status && card.status === "decided";
      const changed = [
        ...("galleryAdded" in card ? (card.galleryAdded ?? []) : []),
        ...("galleryRemoved" in card ? (card.galleryRemoved ?? []) : []),
      ];
      const verdict = "galleryAdded" in card || "galleryRemoved" in card;
      if (decided)
        client.setQueriesData<DreamCards>(
          { queryKey: dreamKeys.cards },
          (list) => list && { ...list, cards: (list.cards ?? []).filter((c) => c.id !== card.id) },
        );
      for (const queryKey of [
        ...(decided ? [] : [dreamKeys.cards]),
        dreamKeys.comparisons,
        dreamKeys.projects,
        ...(status ? [dreamKeys.count, dreamKeys.state] : []),
        ...(verdict || !status ? [dreamKeys.past] : []),
        ...(verdict ? [dreamKeys.keepRates] : []),
      ])
        void client.invalidateQueries({ queryKey });
      // Keeping or withdrawing a verdict shows or hides its media, which no media event reports.
      for (const id of changed)
        client.fetchQuery({ ...queries.item(id), staleTime: 0 }).then(
          (item) => upsertMedia(client, item),
          () => void client.invalidateQueries({ queryKey: keys.mediaLists }),
        );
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
