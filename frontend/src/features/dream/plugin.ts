import { WandSparkles } from "lucide";
import { lazy } from "solid-js";

import type { PluginUI } from "../../data/plugins/define";
import { dreamQueries } from "../../data/plugins/dream/queries";
import { queryClient } from "../../queries/client";
import { prefs } from "./state";

export default {
  id: "dream",
  tab: { icon: WandSparkles, label: "Dream" },
  screen: lazy(() => import("./dream")),
  preload: () => {
    void queryClient.prefetchQuery(dreamQueries.cards(prefs.kind));
    void queryClient.prefetchQuery(dreamQueries.state());
    import("../../data/plugins/dream/views")
      .then((m) => queryClient.prefetchQuery(m.dreamViews.projects()))
      .catch(() => {});
  },
} satisfies PluginUI;
