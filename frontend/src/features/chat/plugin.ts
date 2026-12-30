import { lazy } from "solid-js";

import { loadToolReaders } from "../../app/tools/readers";
import type { PluginScreen } from "../../data/plugins/define";
import { assistantQueries } from "../../data/prompts/assistant";
import { meQuery } from "../../queries/account/settings";
import { noop, queryClient } from "../../queries/client/client";
import { chatQueries } from "./conversation/cache";
import { current } from "./conversation/current";

export default {
  // With how the plugins' tools read, so a card never changes its words as it shows.
  screen: lazy(async () => {
    const readers = queryClient
      .fetchQuery(meQuery)
      .then((me) => loadToolReaders(me.enabledPlugins ?? []));
    const [chat] = await Promise.all([import("./chat"), readers.catch(noop)]);
    return chat;
  }),
  preload: (path) => {
    void queryClient.prefetchQuery(assistantQueries.models());
    void queryClient.prefetchInfiniteQuery(chatQueries.conversations());
    void queryClient.prefetchQuery(chatQueries.reads());
    const id = path ? /^\/chat\/([^/]+)/.exec(path)?.[1] : current();
    if (id && id !== "new") void queryClient.prefetchQuery(chatQueries.conversation(id));
  },
} satisfies PluginScreen;
