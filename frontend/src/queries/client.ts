import { type MutationObserverOptions, useMutation } from "@tanstack/solid-query";
import { flush } from "solid-js";
import { toast } from "solid-sonner";

import { createQueryClient } from "../data/core";

/**
 * the data layer's client: events keep the cache fresh, so nothing goes stale on a timer. Failed changes
 * report once as a toast, unless the mutation sets `meta: { inlineError: true }` because its form
 * shows the error in place.
 */
export const queryClient = createQueryClient((error) => reportError(error));

/** The one failure notice, for changes sent outside a mutation too. */
/** Reads a query's data only once it has some, so a view never suspends on it. */
export const ready = <T>(q: { isSuccess: boolean; data: T | undefined }) =>
  q.isSuccess ? q.data : undefined;

export const reportError = (error: unknown) =>
  void toast.error(error instanceof Error ? error.message : String(error));

/**
 * The projection that holds a query's data skips re-merging a page object it merged before, so an
 * infinite query returning to a cached key kept showing the last one's pages; fresh page objects
 * defeat that. Queries that select their own data are unaffected.
 */
const { queries } = queryClient.getDefaultOptions();
queryClient.setDefaultOptions({
  queries: {
    ...queries,
    select: (data: unknown) => {
      const pages = (data as { pages?: object[] } | undefined)?.pages;
      return Array.isArray(pages)
        ? { ...(data as object), pages: pages.map((page) => ({ ...page })) }
        : data;
    },
  },
});

/** Refetches every query that failed, so a retry after an error boundary finds fresh data. */
export const refetchFailed = () =>
  void queryClient.refetchQueries({ predicate: (q) => q.state.status === "error" });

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
      flush();
      const request = mutation.mutate(vars);
      request.catch((error: TError) => onError?.(error, vars, context, undefined as never));
      return request;
    },
  };
}

/**
 * Runs `apply` and shows it before `mutation` starts. Solid Query runs each mutation as an action,
 * whose transaction takes every write still unflushed when it opens, `onMutate`'s included, and
 * holds them until the request settles. An `apply` that returns a function runs it as the undo if the request fails.
 */
export const optimistic =
  <V>(mutation: { mutate: (vars: V) => Promise<unknown> }, apply: (vars: V) => unknown) =>
  (vars: V) => {
    const undo = apply(vars);
    flush();
    const request = mutation.mutate(vars);
    if (typeof undo === "function") request.catch(undo as () => void);
    return request;
  };
