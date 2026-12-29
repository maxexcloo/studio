import { MessageSquare } from "lucide";
import { lazy } from "solid-js";

import { assistantQueries } from "../../data/core";
import { chatQueries } from "../../data/plugins/chat/queries";
import type { PluginUI } from "../../data/plugins/define";
import { queryClient } from "../../queries/client";
import { current } from "./current";

export default {
  id: "chat",
  tab: { icon: MessageSquare, label: "Chat" },
  screen: lazy(() => import("./chat")),
  preload: () => {
    void queryClient.prefetchQuery(assistantQueries.models());
    void queryClient.prefetchInfiniteQuery(chatQueries.conversations());
    const id = current();
    if (id && id !== "new") void queryClient.prefetchQuery(chatQueries.conversation(id));
  },
  shortcuts: "Chat",
} satisfies PluginUI;
