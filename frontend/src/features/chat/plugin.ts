import { lazy } from "solid-js";

import type { PluginScreen } from "../../data/plugins/define";
import { assistantQueries } from "../../data/prompts/assistant";
import { queryClient } from "../../queries/client/client";
import { chatQueries } from "./conversation/cache";
import { current } from "./conversation/current";

export default {
  screen: lazy(() => import("./chat")),
  preload: (path) => {
    void queryClient.prefetchQuery(assistantQueries.models());
    void queryClient.prefetchInfiniteQuery(chatQueries.conversations());
    void queryClient.prefetchQuery(chatQueries.reads());
    const id = path ? /^\/chat\/([^/]+)/.exec(path)?.[1] : current();
    if (id && id !== "new") void queryClient.prefetchQuery(chatQueries.conversation(id));
  },
} satisfies PluginScreen;
