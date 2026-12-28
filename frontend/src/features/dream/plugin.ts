import { WandSparkles } from "lucide";
import { lazy } from "solid-js";

import type { PluginUI } from "../../data/plugins/define";
import { dreamQueries } from "../../data/plugins/dream/queries";
import { queryClient } from "../../queries/client";
import { prefs } from "./deck-prefs";

export default {
  id: "dream",
  tab: { icon: WandSparkles, label: "Dream" },
  screen: lazy(() => import("./dream")),
  preload: () => {
    void queryClient.prefetchQuery(dreamQueries.cards(prefs));
    // Its bar is there from the first frame, rather than moving the deck.
    void queryClient.prefetchQuery(dreamQueries.morning());
    void queryClient.prefetchQuery(dreamQueries.state());
    import("../../data/plugins/dream/views")
      .then((m) => queryClient.prefetchQuery(m.dreamViews.projects()))
      .catch(() => {});
  },
} satisfies PluginUI;
