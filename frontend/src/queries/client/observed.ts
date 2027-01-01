import {
  type DefaultError,
  InfiniteQueryObserver,
  type InfiniteQueryObserverOptions,
  type InfiniteQueryObserverResult,
  type QueryKey,
  QueryObserver,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

import { plainDefaults, queryClient } from "./client";

type Observer<O, R> = {
  setOptions: (options: O) => void;
  subscribe: (run: () => void) => () => void;
  getOptimisticResult: (options: never) => R;
};

/**
 * A query's result as plain signals. Solid Query's own hooks hold every update that shares its data
 * until a fetch under way lands; a listing that pages as it scrolls, and a viewer stepping through
 * posts, must answer a press meanwhile. Reading `data` here never suspends or throws. It is the cached
 * data itself, not a copy, so a reader never changes it in place.
 */
function observe<O extends { queryKey: QueryKey }, R extends object>(
  options: () => O,
  create: (options: O) => Observer<O, R>,
): R {
  const opts = createMemo(() => plainDefaults(options() as never) as unknown as O);
  let asked = untrack(opts);
  const observer = create(asked);
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  const result = createMemo(() => {
    version();
    return observer.getOptimisticResult(opts() as never);
  });
  // Effects wait while the reader is held back loading, so its first run may already ask for another key.
  createEffect(opts, (next) => {
    if (next === asked) return;
    asked = next;
    observer.setOptions(next);
  });
  onCleanup(observer.subscribe(() => void setVersion((v) => v + 1)));
  return new Proxy({} as R, { get: (_, key) => result()[key as keyof R] });
}

/**
 * Reads a list's pages one after another to its end, while `on`. A page that failed stops the
 * reading rather than retrying it endlessly. Readers that mount together share the list, so one's
 * call never restarts another's read.
 */
export const readToEnd = (
  list: Pick<
    InfiniteQueryObserverResult,
    "hasNextPage" | "isFetchingNextPage" | "isFetchNextPageError"
  > & { fetchNextPage: (options: { cancelRefetch: boolean }) => unknown },
  on = () => true,
) =>
  createEffect(
    () => on() && list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError,
    (more) => void (more && list.fetchNextPage({ cancelRefetch: false })),
  );

export const useObserved = <T, D = T, K extends QueryKey = QueryKey>(
  options: () => QueryObserverOptions<T, DefaultError, D, T, K>,
): QueryObserverResult<D> => observe(options, (o) => new QueryObserver(queryClient, o) as never);
export const useObservedPages = <T, D, K extends QueryKey, P>(
  options: () => InfiniteQueryObserverOptions<T, DefaultError, D, K, P>,
): InfiniteQueryObserverResult<D> =>
  observe(options, (o) => new InfiniteQueryObserver(queryClient, o) as never);
