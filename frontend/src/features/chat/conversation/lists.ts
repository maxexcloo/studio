// Every loaded list of chats, changed together: the list itself and each search of it.
import type { InfiniteData, QueryClient } from "@tanstack/query-core";

import { chatKeys, type Conversation, type ConversationPage } from "./cache.ts";

export type List = InfiniteData<ConversationPage, string | undefined>;

export const inPages = (
  list: List | undefined,
  change: (items: Conversation[]) => Conversation[],
) =>
  list && {
    ...list,
    pages: list.pages.map((page) => ({ ...page, items: change(page.items ?? []) })),
  };

/**
 * Drops a conversation from every loaded page of the list and of each search, and when it changed
 * puts it first in the list and back in place in a search, whose query decides what it holds.
 */
export function relist(client: QueryClient, id: string, changed?: Conversation) {
  patchLists(client, chatKeys.search(), (list) =>
    inPages(list, (items) =>
      items.flatMap((each) => (each.id !== id ? [each] : changed ? [changed] : [])),
    ),
  );
  patchLists(client, chatKeys.conversations, (list) => {
    const pages = inPages(list, (items) => items.filter((each) => each.id !== id))?.pages;
    if (!list || !pages) return list;
    if (changed && pages[0])
      pages[0] = { ...pages[0], items: [changed, ...(pages[0].items ?? [])] };
    return { ...list, pages };
  });
}

/** Changes every list under a key, and what a load of one under way brings, as `patchThread` (`events.ts`) does. */
export function patchLists(
  client: QueryClient,
  queryKey: readonly unknown[],
  change: (list: List | undefined) => List | undefined,
) {
  for (const query of client.getQueryCache().findAll({ queryKey })) {
    const apply = () => client.setQueryData<List>(query.queryKey, change);
    apply();
    if (query.state.fetchStatus === "fetching") void query.fetch().then(apply, () => {});
  }
}
