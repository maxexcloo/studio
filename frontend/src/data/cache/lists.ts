// Edits to cursor-paged lists held as infinite query data. Cursors are positions, not offsets,
// so inserting or removing loaded items never shifts a later page.
import {
  type InfiniteData,
  Query,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
} from "@tanstack/query-core";

import type { Page } from "./queries.ts";

export type Pages<T> = InfiniteData<Page<T>, string | undefined>;

// The queries under each first key, kept as the cache adds and drops them: the cache holds a query
// per job and item, and searching all of it for each tile and job a long chat reads was slow.
const indexes = new WeakMap<QueryClient, Map<unknown, Set<Query>>>();
/** The cached queries whose key starts with `prefix`'s one element, such as every media list. */
export function queriesUnder(client: QueryClient, prefix: readonly [unknown]) {
  let index = indexes.get(client);
  if (!index) {
    const all = (index = new Map());
    const add = (query: Query) => {
      const under = all.get(query.queryKey[0]);
      if (under) under.add(query);
      else all.set(query.queryKey[0], new Set([query]));
    };
    const cache = client.getQueryCache();
    cache.getAll().forEach(add);
    cache.subscribe(({ type, query }) => {
      if (type === "added") add(query);
      else if (type === "removed") all.get(query.queryKey[0])?.delete(query);
    });
    indexes.set(client, index);
  }
  return index.get(prefix[0]) ?? new Set<Query>();
}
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

/** A query's fetch under way, which `queries/client/client.ts` hides from Solid Query once there is data. */
const promise = Object.getOwnPropertyDescriptor(Query.prototype, "promise")!.get!;
export const underWay = (query: Query<any, any, any, any>): Promise<unknown> | undefined =>
  promise.call(query);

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
  // A change that leaves the data as it was tells no reader.
  const apply = () => {
    const data = client.getQueryData<T>(key);
    const next = data && change(data);
    if (next !== data) client.setQueryData<T>(key, next);
  };
  if (query.state.data !== undefined) apply();
  const fetching =
    besideOf(client).get(query.queryHash) ??
    (query.state.fetchStatus === "fetching" ? underWay(query) : undefined);
  if (!fetching) return;
  if (query.state.fetchMeta?.fetchMore) {
    fetching.then(apply, apply);
    return;
  }
  refreshAfter(client, key, fetching);
}

/** Marks a query stale, for `refetchVisible` to read once it shows. */
const markStale = (client: QueryClient, query: Query) =>
  void client.invalidateQueries({ exact: true, queryKey: query.queryKey, refetchType: "none" });

/**
 * Whether a change waits for a query to be shown again: a hidden page's, and a list so deep that
 * reading every page of it again, one after another, would cost more than the change is worth.
 */
const waits = (query: Query) =>
  !queryVisible(query) ||
  ((query.state.data as Pages<unknown> | undefined)?.pages?.length ?? 0) > 2;

/**
 * Refetches `key` once `fetching` settles, however often it is asked to. The refetch starts after
 * the cache has told its readers the result landed: Solid Query holds a query's shown data while a
 * fetch is in flight, so one started at once would hide that result until it lands too.
 */
function refreshAfter(client: QueryClient, key: QueryKey, fetching: Promise<unknown>) {
  if (refreshing.has(fetching)) return;
  refreshing.add(fetching);
  const refresh = () =>
    void setTimeout(() => {
      const query = client.getQueryCache().find({ exact: true, queryKey: key });
      // Hidden, it waits to be shown, stale again as the result that landed marked it fresh.
      if (query && waits(query)) return markStale(client, query);
      if (!query || !refetchBeside(client, query))
        void client.invalidateQueries({ exact: true, queryKey: key });
    });
  fetching.then(refresh, refresh);
}

/**
 * Invalidates the queries `filters` match. A first load under way can't be restarted and its
 * answer may predate the change, so it reads again once it lands.
 */
export function invalidate(client: QueryClient, filters: QueryFilters) {
  for (const query of client.getQueryCache().findAll(filters)) {
    const fetching =
      query.state.data === undefined && query.state.fetchStatus === "fetching"
        ? underWay(query)
        : undefined;
    if (fetching) refreshAfter(client, query.queryKey, fetching);
  }
  // A hidden page's lists wait until it shows, rather than each reading every page it holds.
  const hidden = new Set(
    client
      .getQueryCache()
      .findAll(filters)
      .filter(
        (query) => (query.state.data as Pages<unknown> | undefined)?.pages && !queryVisible(query),
      ),
  );
  for (const query of hidden) markStale(client, query);
  void client.invalidateQueries({
    ...filters,
    predicate: (query) => !hidden.has(query) && (filters.predicate?.(query) ?? true),
  });
}

/** Refetches of lists made beside them, per client and query hash, while in flight. */
const besideByClient = new WeakMap<QueryClient, Map<string, Promise<unknown>>>();
const besideOf = (client: QueryClient) => {
  let map = besideByClient.get(client);
  if (!map) besideByClient.set(client, (map = new Map()));
  return map;
};

/**
 * Refetches a loaded list in use beside its query, under a key of its own, and writes the result
 * in once it lands; false for any other query, or a list already fetching. Solid Query holds the
 * data a list shows while the list's own query fetches, which would hide every change patched in
 * meanwhile (a Like, a rename, a delete) until the fetch lands.
 */
function refetchBeside(client: QueryClient, query: Query) {
  const data = query.state.data as Pages<unknown> | undefined;
  if (!data?.pages || !query.getObserversCount() || query.state.fetchStatus !== "idle")
    return false;
  const beside = besideOf(client);
  const fetching = client
    .fetchInfiniteQuery({
      ...(query.options as Parameters<QueryClient["fetchInfiniteQuery"]>[0]),
      gcTime: 0,
      pages: data.pages.length,
      queryHash: undefined,
      queryKey: ["beside", ...query.queryKey],
      staleTime: 0,
    })
    .then(
      (fresh) => {
        // A list that paged on meanwhile would lose those pages, and its reader their place: it
        // reads again instead.
        const now = client.getQueryData<Pages<unknown>>(query.queryKey);
        if ((now?.pages.length ?? 0) > data.pages.length)
          return refreshSoon(client, query.queryKey, true);
        client.setQueryData(query.queryKey, fresh);
      },
      () => void client.invalidateQueries({ exact: true, queryKey: query.queryKey }),
    )
    .finally(() => beside.delete(query.queryHash));
  beside.set(query.queryHash, fetching);
  return true;
}

/** Queries waiting to refetch, by client, each listed once. */
const due = new WeakMap<QueryClient, Map<string, { exact?: boolean; queryKey: QueryKey }>>();

/** Whether a query belongs to a visible view and should refetch immediately rather than wait until shown. */
let queryVisible: (query: Query) => boolean = () => true;

/** Registers how the shell tells whether a query's tab is currently visible. */
export function setQueryVisibility(check: (query: Query) => boolean) {
  queryVisible = check;
}

/** Refetches active queries that were marked stale while their tab was hidden and are now visible. */
export function refetchVisible(client: QueryClient) {
  const beside = besideOf(client);
  for (const query of client.getQueryCache().getAll()) {
    if (
      !query.getObserversCount() ||
      !query.state.isInvalidated ||
      query.state.fetchStatus !== "idle" ||
      beside.has(query.queryHash) ||
      !queryVisible(query)
    )
      continue;
    if (!refetchBeside(client, query))
      void client.refetchQueries(
        { exact: true, queryKey: query.queryKey },
        { cancelRefetch: false },
      );
  }
}

/**
 * Refetches a query once per burst of changes, half a second after the burst's first. A query
 * mid-fetch finishes that fetch and then refetches, as cancelling it for each burst would starve a
 * list slower to answer than changes arrive. Queries belonging to a hidden tab, and lists more than
 * two pages deep, are marked stale without fetching until next shown.
 */
export function refreshSoon(client: QueryClient, queryKey: QueryKey, exact?: boolean) {
  let queued = due.get(client);
  if (!queued) {
    const batch = new Map<string, { exact?: boolean; queryKey: QueryKey }>();
    queued = batch;
    due.set(client, batch);
    setTimeout(() => {
      due.delete(client);
      const beside = besideOf(client);
      for (const filters of batch.values()) {
        // Lists refetched beside their query and hidden-tab queries take no eager refetch of their own.
        const quiet = new Set<Query>();
        for (const query of client.getQueryCache().findAll(filters)) {
          const fetching =
            beside.get(query.queryHash) ??
            (query.state.fetchStatus === "fetching" ? underWay(query) : undefined);
          if (fetching) refreshAfter(client, query.queryKey, fetching);
          if (waits(query)) {
            quiet.add(query);
            markStale(client, query);
            continue;
          }
          if (beside.has(query.queryHash) || (!fetching && refetchBeside(client, query)))
            quiet.add(query);
        }
        void client.invalidateQueries(
          { ...filters, predicate: (query) => !quiet.has(query) },
          { cancelRefetch: false },
        );
      }
    }, 500);
  }
  queued.set(JSON.stringify([queryKey, exact]), { exact, queryKey });
}
