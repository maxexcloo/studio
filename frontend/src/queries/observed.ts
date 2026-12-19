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
import { createEffect, createMemo, createSignal, untrack } from "solid-js";

import { queryClient } from "./client";

type Observer<O, R> = {
  setOptions: (options: O) => void;
  subscribe: (run: () => void) => () => void;
  getOptimisticResult: (options: never) => R;
};

/**
 * A query's result as plain signals. Solid Query's own hooks hold every update that shares its data
 * until a fetch under way lands; a listing that pages as it scrolls, and a viewer stepping through
 * posts, must answer a press meanwhile. Reading `data` here never suspends or throws.
 */
function observe<O extends { queryKey: QueryKey }, R extends object>(
  options: () => O,
  create: (options: O) => Observer<O, R>,
): R {
  const observer = create(untrack(options));
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  const result = createMemo(() => {
    version();
    return observer.getOptimisticResult(
      queryClient.defaultQueryOptions(options() as never) as never,
    );
  });
  createEffect(options, (next) => {
    observer.setOptions(next);
    setVersion((v) => v + 1);
  });
  createEffect(
    () => undefined,
    () => observer.subscribe(() => void setVersion((v) => v + 1)),
  );
  return new Proxy({} as R, { get: (_, key) => result()[key as keyof R] });
}

export const useObserved = <T, D = T, K extends QueryKey = QueryKey>(
  options: () => QueryObserverOptions<T, DefaultError, D, T, K>,
): QueryObserverResult<D> => observe(options, (o) => new QueryObserver(queryClient, o) as never);
export const useObservedPages = <T, D, K extends QueryKey, P>(
  options: () => InfiniteQueryObserverOptions<T, DefaultError, D, K, P>,
): InfiniteQueryObserverResult<D> =>
  observe(options, (o) => new InfiniteQueryObserver(queryClient, o) as never);
