import { WandSparkles } from "lucide";
import { lazy } from "solid-js";

import type { PluginUI } from "../../data/plugins/define";
import { queryClient } from "../../queries/client";
import { prefs } from "./deck-prefs";
import { dreamQueries } from "./queries";

export default {
  id: "dream",
  tab: { icon: WandSparkles, label: "Dream" },
  screen: lazy(() => import("./dream")),
  preload: () => {
    void queryClient.prefetchQuery(dreamQueries.cards(prefs));
    // Its bar is there from the first frame, rather than moving the deck.
    void queryClient.prefetchQuery(dreamQueries.morning());
    void queryClient.prefetchQuery(dreamQueries.state());
    void queryClient.prefetchQuery(dreamQueries.projects());
  },
} satisfies PluginUI;
