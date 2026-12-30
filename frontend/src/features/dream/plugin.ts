import { lazy } from "solid-js";

import type { PluginScreen } from "../../data/plugins/define";
import { queryClient } from "../../queries/client";
import { dreamQueries } from "../../queries/dream";
import { prefs } from "./cards/deck-prefs";

export default {
  screen: lazy(() => import("./dream")),
  preload: () => {
    void queryClient.prefetchQuery(dreamQueries.cards(prefs));
    // Its bar is there from the first frame, rather than moving the deck.
    void queryClient.prefetchQuery(dreamQueries.morning());
    void queryClient.prefetchQuery(dreamQueries.state());
    void queryClient.prefetchQuery(dreamQueries.projects());
  },
} satisfies PluginScreen;
