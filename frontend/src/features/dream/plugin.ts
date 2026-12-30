import { lazy } from "solid-js";

import type { PluginScreen } from "../../data/plugins/define";
import { queryClient } from "../../queries/client/client";
import { dreamQueries } from "../../queries/plugins/dream";
import { prefs } from "./cards/deck-prefs";
import { deckQueries } from "./queries/deck";

export default {
  screen: lazy(() => import("./dream")),
  preload: () => {
    void queryClient.prefetchQuery(deckQueries.cards(prefs));
    // Its bar is there from the first frame, rather than moving the deck.
    void queryClient.prefetchQuery(deckQueries.morning());
    void queryClient.prefetchQuery(deckQueries.state());
    void queryClient.prefetchQuery(dreamQueries.projects());
  },
} satisfies PluginScreen;
