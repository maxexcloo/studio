// Edits to cursor-paged lists held as infinite query data. Cursors are positions, not offsets,
// so inserting or removing loaded items never shifts a later page.
import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/query-core";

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

/** Changes the items of each page holding `id`, keeping every other page as it was. */
function onPages<T extends Identified>(data: Pages<T>, id: number, change: (items: T[]) => T[]) {
  const pages = data.pages.map((page) =>
    page.items?.some((item) => item.id === id) ? { ...page, items: change(page.items) } : page,
  );
  return pages.every((page, i) => page === data.pages[i]) ? data : { ...data, pages };
}

export function replace<T extends Identified>(data: Pages<T>, next: T) {
  return onPages(data, next.id, (items) =>
    items.map((item) => (item.id === next.id ? next : item)),
  );
}

export function remove<T extends Identified>(data: Pages<T>, id: number) {
  return onPages(data, id, (items) => items.filter((item) => item.id !== id));
}

/**
 * Inserts an item where the list's order puts it. An item that sorts after everything loaded
 * belongs to a page not fetched yet, so it is left for that page to bring.
 */
export function insert<T>(data: Pages<T>, next: T, before: (a: T, b: T) => boolean): Pages<T> {
  for (const [at, page] of data.pages.entries()) {
    const index = (page.items ?? []).findIndex((item) => before(next, item));
    if (index !== -1)
      return {
        ...data,
        pages: data.pages.with(at, {
          ...page,
          items: (page.items ?? []).toSpliced(index, 0, next),
        }),
      };
  }
  const last = data.pages.at(-1);
  if (!last || last.nextCursor) return data;
  return { ...data, pages: data.pages.with(-1, { ...last, items: [...(last.items ?? []), next] }) };
}

/** In-flight fetches already followed by a refresh. */
const refreshing = new WeakSet<Promise<unknown>>();

/**
 * Applies a change to one cached query. A query that is mid-fetch refetches once that fetch
 * settles, however many changes arrive, because its response may predate them. A next-page fetch
 * instead keeps the pages it started from, so the change is applied again once it lands.
 */
export function patch<T>(client: QueryClient, key: QueryKey, change: (data: T) => T) {
  const query = client.getQueryCache().find<T>({ exact: true, queryKey: key });
  if (!query) return;
  const apply = () => client.setQueryData<T>(key, (data) => data && change(data));
  if (query.state.data !== undefined) apply();
  const fetching = query.promise;
  if (!fetching) return;
  if (query.state.fetchMeta?.fetchMore) {
    fetching.then(apply, apply);
    return;
  }
  refreshAfter(client, key, fetching);
}

/**
 * Refetches `key` once `fetching` settles, however often it is asked to. The refetch starts after
 * the cache has told its readers the result landed: Solid Query holds a query's shown data while a
 * fetch is in flight, so one started at once would hide that result until it lands too.
 */
function refreshAfter(client: QueryClient, key: QueryKey, fetching: Promise<unknown>) {
  if (refreshing.has(fetching)) return;
  refreshing.add(fetching);
  const refresh = () =>
    void setTimeout(() => client.invalidateQueries({ exact: true, queryKey: key }));
  fetching.then(refresh, refresh);
}

/** Queries waiting to refetch, by client, each listed once. */
const due = new WeakMap<QueryClient, Map<string, { exact?: boolean; queryKey: QueryKey }>>();

/**
 * Refetches a query once per burst of changes, half a second after the burst's first. A query
 * mid-fetch finishes that fetch and then refetches, as cancelling it for each burst would starve a
 * list slower to answer than changes arrive.
 */
export function refreshSoon(client: QueryClient, queryKey: QueryKey, exact?: boolean) {
  let queued = due.get(client);
  if (!queued) {
    const batch = new Map<string, { exact?: boolean; queryKey: QueryKey }>();
    queued = batch;
    due.set(client, batch);
    setTimeout(() => {
      due.delete(client);
      for (const filters of batch.values()) {
        for (const query of client.getQueryCache().findAll(filters))
          if (query.state.fetchStatus === "fetching" && query.promise)
            refreshAfter(client, query.queryKey, query.promise);
        void client.invalidateQueries(filters, { cancelRefetch: false });
      }
    }, 500);
  }
  queued.set(JSON.stringify([queryKey, exact]), { exact, queryKey });
}
