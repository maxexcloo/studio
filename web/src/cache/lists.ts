// Edits to cursor-paged lists held as infinite query data. Cursors are positions, not offsets,
// so inserting or removing loaded items never shifts a later page.
import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";

import type { Page } from "./queries.ts";

export type Pages<T> = InfiniteData<Page<T>, string | undefined>;
type Identified = { id: number };

export function contains<T extends Identified>(data: Pages<T> | undefined, id: number) {
  return data?.pages.some((page) => page.items?.some((item) => item.id === id)) ?? false;
}

export function find<T extends Identified>(data: Pages<T> | undefined, id: number) {
  for (const page of data?.pages ?? []) {
    const item = page.items?.find((candidate) => candidate.id === id);
    if (item) return item;
  }
  return undefined;
}

function mapItems<T>(data: Pages<T>, change: (items: T[]) => T[]): Pages<T> {
  return {
    ...data,
    pages: data.pages.map((page) => ({ ...page, items: change(page.items ?? []) })),
  };
}

export function replace<T extends Identified>(data: Pages<T>, next: T) {
  return mapItems(data, (items) => items.map((item) => (item.id === next.id ? next : item)));
}

export function remove<T extends Identified>(data: Pages<T>, id: number) {
  return mapItems(data, (items) => items.filter((item) => item.id !== id));
}

/**
 * Inserts an item where the list's order puts it. An item that sorts after everything loaded
 * belongs to a page not fetched yet, so it is left for that page to bring.
 */
export function insert<T>(data: Pages<T>, next: T, before: (a: T, b: T) => boolean): Pages<T> {
  const pages = data.pages.map((page) => ({ ...page, items: [...(page.items ?? [])] }));
  for (const page of pages) {
    const index = page.items.findIndex((item) => before(next, item));
    if (index !== -1) {
      page.items.splice(index, 0, next);
      return { ...data, pages };
    }
  }
  const last = pages.at(-1);
  if (!last || last.nextCursor) return data;
  last.items.push(next);
  return { ...data, pages };
}

/** In-flight fetches already followed by a refresh. */
const refreshing = new WeakSet<Promise<unknown>>();

/**
 * Applies a change to one cached query. A query that is mid-fetch refetches once that fetch
 * settles, however many changes arrive, because its response may predate them.
 */
export function patch<T>(client: QueryClient, key: QueryKey, change: (data: T) => T) {
  const query = client.getQueryCache().find<T>({ exact: true, queryKey: key });
  if (!query) return;
  if (query.state.data !== undefined) client.setQueryData<T>(key, (data) => data && change(data));
  const fetching = query.promise;
  if (!fetching || refreshing.has(fetching)) return;
  refreshing.add(fetching);
  const refresh = () => client.invalidateQueries({ exact: true, queryKey: key });
  fetching.then(refresh, refresh);
}
