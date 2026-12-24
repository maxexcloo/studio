import { MessageSquare } from "lucide";
import { lazy } from "solid-js";

import { chatQueries } from "../../data/plugins/chat/queries";
import type { PluginUI } from "../../data/plugins/define";
import { queryClient } from "../../queries/client";
import { current } from "./current";

export default {
  id: "chat",
  tab: { icon: MessageSquare, label: "Chat" },
  screen: lazy(() => import("./chat")),
  preload: () => {
    void queryClient.prefetchQuery(chatQueries.models());
    // The chat it opens: the one picked, else the latest.
    const list = chatQueries.conversations();
    void queryClient.prefetchInfiniteQuery(list).then(() => {
      const id = current() ?? queryClient.getQueryData(list.queryKey)?.pages[0]?.items?.[0]?.id;
      if (id && id !== "new") return queryClient.prefetchQuery(chatQueries.conversation(id));
    });
  },
  shortcuts: "Chat",
} satisfies PluginUI;
