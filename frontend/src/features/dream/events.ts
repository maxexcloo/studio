import { invalidate, patch, refreshSoon } from "../../data/cache/lists.ts";
import { keys, queries } from "../../data/cache/queries.ts";
import { refreshDiscards, upsertMedia } from "../../data/items/media.ts";
import { dreamKeys } from "../../data/plugin-cache/dream.ts";
import type { StudioPlugin } from "../../data/plugins/define.ts";
import { cardGone, cardSeen, type DreamCards, type DreamState } from "./queries/deck.ts";

export default {
  events: {
    // A card shows in the decks and Discards; its status also moves the projects and counts,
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
        ...(status
          ? [dreamKeys.projects, dreamKeys.count, dreamKeys.morning, dreamKeys.state]
          : []),
        ...(verdict ? [dreamKeys.likeRates] : []),
      ])
        refreshSoon(client, queryKey);
      if (verdict || !status) refreshDiscards(client);
      // Keeping or withdrawing a verdict shows or hides its media, which no media event reports.
      for (const id of changed)
        client.fetchQuery({ ...queries.item(id), staleTime: 0 }).then(
          (item) => upsertMedia(client, item),
          () => invalidate(client, { queryKey: keys.mediaLists }),
        );
    },
    "dream.project": (_, client) => refreshSoon(client, dreamKeys.all),
    "dream.proposal": (_, client) => refreshSoon(client, dreamKeys.inbox),
    // Suggestions naming what the person now never wants wait unseen.
    "taste.changed": ({ action }, client) => {
      if (action === "preferences") refreshSoon(client, dreamKeys.inbox);
    },
    "dream.quota": ({ allocation, kind, quota }, client) =>
      patch<DreamState>(client, dreamKeys.state, (state) => ({
        ...state,
        ...(allocation && { allocation }),
        ...(quota && (kind === "image" || kind === "video") && { [kind]: quota }),
      })),
    // An account's settings change sends its whole state, which may turn Dream off and its badge
    // with it; the worker sends its status alone.
    "dream.state": (change, client) => {
      patch<DreamState>(client, dreamKeys.state, (state) => ({ ...state, ...change }));
      if ("effective" in change) refreshSoon(client, dreamKeys.count);
    },
  },
  id: "dream",
} satisfies StudioPlugin;
