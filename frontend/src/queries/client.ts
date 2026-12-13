import type { MutationObserverOptions } from "@tanstack/solid-query";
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
 * Solid Query's useMutation drops `onMutate`'s result and gives `onError` none, so this runs
 * `onMutate` inside the request and hands its result to `onError` itself.
 */
export function withRollback<TData, TError, TVars, TContext>(
  options: MutationObserverOptions<TData, TError, TVars, TContext>,
): MutationObserverOptions<TData, TError, TVars, TContext> {
  const { mutationFn, onError, onMutate } = options;
  if (!mutationFn || !onMutate) return options;
  return {
    ...options,
    mutationFn: async (vars, context) => {
      const result = await onMutate(vars, context);
      try {
        return await mutationFn(vars, context);
      } catch (error) {
        await onError?.(error as TError, vars, result, context);
        throw error;
      }
    },
    onError: undefined,
    onMutate: undefined,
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
