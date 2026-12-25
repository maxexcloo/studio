import { invalidate, patch } from "../../cache/lists.ts";
import { upsertMedia } from "../../cache/media.ts";
import { keys, queries } from "../../cache/queries.ts";
import type { StudioPlugin } from "../define.ts";
import {
  cardGone,
  cardSeen,
  dreamKeys,
  type DreamCards,
  type DreamState,
  withList,
} from "./queries.ts";

export default {
  events: {
    // A card shows in the decks and Past; its status also moves the projects and counts,
    // and a verdict the like rates. A decided card only leaves the decks, which need no reload for it.
    "dream.card": (card, client) => {
      cardSeen.set(card.id, performance.now());
      const status = "status" in card;
      const decided = status && card.status === "decided";
      if (status) cardGone[card.status === "ready" ? "delete" : "add"](card.id);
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
        ...(status ? [dreamKeys.projects, dreamKeys.count, dreamKeys.state] : []),
        ...(verdict || !status ? [dreamKeys.past] : []),
        ...(verdict ? [dreamKeys.likeRates] : []),
      ])
        invalidate(client, { queryKey });
      // Keeping or withdrawing a verdict shows or hides its media, which no media event reports.
      for (const id of changed)
        client.fetchQuery({ ...queries.item(id), staleTime: 0 }).then(
          (item) => upsertMedia(client, item),
          () => invalidate(client, { queryKey: keys.mediaLists }),
        );
    },
    "dream.ideas": (list, client) => client.setQueryData(dreamKeys.ideas, withList(list)),
    "dream.project": (_, client) => invalidate(client, { queryKey: dreamKeys.all }),
    "dream.proposal": (_, client) => invalidate(client, { queryKey: dreamKeys.inbox }),
    "dream.quota": (payload, client) => {
      if ("allocation" in payload) {
        patch<DreamState>(client, dreamKeys.state, (state) => ({
          ...state,
          allocation: payload.allocation,
        }));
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
      if ("effective" in change) invalidate(client, { queryKey: dreamKeys.count });
    },
  },
  id: "dream",
} satisfies StudioPlugin;
