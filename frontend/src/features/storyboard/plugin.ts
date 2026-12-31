import { lazy } from "solid-js";

import type { PluginScreen } from "../../data/plugins/define";
import { queryClient } from "../../queries/client/client";
import { storyboardQueries } from "./cache";

export default {
  screen: lazy(() => import("./list")),
  over: lazy(() => import("./storyboard")),
  preload: () => void queryClient.prefetchQuery(storyboardQueries.list()),
} satisfies PluginScreen;
