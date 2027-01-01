import type { DataTag, FetchQueryOptions, QueryKey } from "@tanstack/query-core";
import { type MutationObserverOptions, Query, useMutation } from "@tanstack/solid-query";
import { createRoot, flush, runWithOwner } from "solid-js";

import { createQueryClient } from "../../data/cache/client";
import { underWay } from "../../data/cache/lists";
import { toast } from "../../ui/notices/toast";

/**
 * the data layer's client: events keep the cache fresh, so nothing goes stale on a timer. Failed changes
 * report once as a toast, unless the mutation sets `meta: { inlineError: true }` because its form
 * shows the error in place.
 */
export const queryClient = createQueryClient((error) => reportError(error));

/**
 * One reader of a query for every caller. Each of Solid Query's hooks listens to the whole cache and
 * copies the data it reads, so a row that made its own readers of Studio-wide data (the account,
 * the models) cost more the more rows there were. The reader lives as long as the page: made without
 * an owner, as a root otherwise ends with the component that first asked, a layout left for another
 * say, and goes on showing its last answer. So it has no context either, and names its query client.
 */
export function shared<T>(read: () => T): () => T {
  let made: T | undefined;
  return () => (made ??= runWithOwner(null, () => createRoot(() => read())));
}
/** Reads a query's data only once it has some, so a view never suspends on it. */
export const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

/** Whether any of `queries` has yet to answer or fail once, so a page that shows them all together waits. */
export const awaiting = (...queries: { isPending: boolean; failureCount: number }[]) =>
  queries.some((q) => q.isPending && !q.failureCount);

/** The one failure notice, for changes sent outside a mutation too. */
export const reportError = (error: unknown) =>
  void toast.error(error instanceof Error ? error.message : String(error));
/** Waits for every change and reports the first that failed, so the rest still count. */
export const settle = async <T>(changes: Promise<T>[]) => {
  const settled = await Promise.allSettled(changes);
  const failed = settled.find((r) => r.status === "rejected");
  if (failed) reportError(failed.reason);
  return settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
};
/** Failures already show through the mutation cache's toast. */
export const noop = () => {};

/**
 * A fresh copy of a query's data. The store that holds a view's data in @tanstack/solid-query
 * 6.0.0-rc.7 skips any object it has held before, so a query going back to a cached key (a filter
 * chosen then cleared, a list's earlier pages) kept showing the last key's data. Arrays and plain
 * objects are copied; records with an `id` are kept, as the store matches those by id, which keeps
 * the copy cheap on long lists.
 */
const fresh = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(fresh)
    : typeof value === "object" &&
        value &&
        Object.getPrototypeOf(value) === Object.prototype &&
        !("id" in value)
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fresh(v)]))
      : value;
/** Every query hands its view a fresh copy, whatever its own `select`, reusing wrapper references so TanStack memoises `select`. */
const freshOnly = (data: unknown) => fresh(data);
const wrappedFor = new WeakMap<object, (data: unknown) => unknown>();
/**
 * A query's options as the data layer has them, for a reader that takes the cached data itself
 * (`queries/client/observed.ts`): it holds no store, so it needs no copy. An observer given these keeps them.
 */
export const plainDefaults: typeof queryClient.defaultQueryOptions =
  queryClient.defaultQueryOptions.bind(queryClient);
queryClient.defaultQueryOptions = ((options) => {
  // Defaults already set, by here or by `plainDefaults`, stay as they are.
  if (options._defaulted) return plainDefaults(options);
  const o = plainDefaults(options);
  const own = o.select;
  if (!own) return { ...o, select: freshOnly };
  let select = wrappedFor.get(own);
  if (!select) {
    select = (data: unknown) => fresh(own(data as never));
    wrappedFor.set(own, select);
  }
  return { ...o, select };
}) as typeof queryClient.defaultQueryOptions;

/**
 * Solid Query waits on the promise of any fetch under way, so refreshing data already shown held
 * every change made beneath it, such as a switch flipped in a form, until the answer came. Only a
 * first load, which has nothing to show, waits.
 */
Object.defineProperty(Query.prototype, "promise", {
  get(this: Query) {
    return this.state.data === undefined ? underWay(this) : undefined;
  },
});

/**
 * What the cache holds of a query now, asking for it when it is missing or has gone stale: for a row
 * of a menu or a tile, where a reader each would be too many.
 */
export function heldOrAsked<T>(
  options: FetchQueryOptions<any, any, any, any> & { queryKey: DataTag<QueryKey, T, Error> },
) {
  const state = queryClient.getQueryState<T>(options.queryKey);
  if (!state || (state.isInvalidated && state.fetchStatus === "idle"))
    void queryClient.prefetchQuery(options);
  return state;
}

/** Refetches every query that failed, so a retry after an error boundary finds fresh data. */
export const refetchFailed = () =>
  void queryClient.refetchQueries({ predicate: (q) => q.state.status === "error" });

/**
 * Starts a request once what it changed has been shown. Solid Query runs each mutation as an action,
 * whose transaction takes every write still unflushed when it opens and holds them, and whatever is
 * read with them, until the request settles. An effect runs within a flush, where another does
 * nothing, so the request starts a moment later: a gallery saving its visit as it showed held every
 * change of page until Studio had answered.
 */
const afterShown = <T>(send: () => Promise<T>) => {
  flush();
  const request = Promise.resolve().then(() => {
    flush();
    return send();
  });
  // The client reports a failure, so a caller may leave the promise be, as it may `mutate`'s own.
  request.catch(noop);
  return request;
};

/**
 * A mutation whose `onMutate` applies its change before the request's action opens, so it shows at
 * once (see `optimistic`), and whose `onError` gets `onMutate`'s result to put it back.
 */
export function useRollback<TData, TError, TVars, TContext>(
  options: MutationObserverOptions<TData, TError, TVars, TContext>,
) {
  const { onError, onMutate, ...rest } = options;
  const mutation = useMutation(() => rest);
  return {
    mutate: (vars: TVars) => {
      const context = onMutate?.(vars, undefined as never) as TContext | undefined;
      const request = afterShown(() => mutation.mutate(vars));
      request.catch((error: TError) => onError?.(error, vars, context, undefined as never));
      return request;
    },
  };
}

/**
 * Closes a dialog and shows it closed before `send` starts its mutations, whose transactions would
 * otherwise keep it open, over what lies beneath, until every one of them was answered.
 */
export const closeThen = (close: () => void, send: () => void) => {
  close();
  flush();
  send();
};

/**
 * Runs `apply` and shows it before `mutation` starts (see `afterShown`). An `apply` that returns a
 * function runs it as the undo if the request fails.
 */
export const optimistic =
  <V>(mutation: { mutate: (vars: V) => Promise<unknown> }, apply: (vars: V) => unknown) =>
  (vars: V) => {
    const undo = apply(vars);
    const request = afterShown(() => mutation.mutate(vars));
    if (typeof undo === "function") request.catch(undo as () => void);
    return request;
  };
