import { toast } from "solid-sonner";
import { createQueryClient } from "studio-web/core";

/**
 * studio-web's client: events keep the cache fresh, so nothing goes stale on a timer. Failed changes
 * report once as a toast, unless the mutation sets `meta: { inlineError: true }` because its form
 * shows the error in place.
 */
export const queryClient = createQueryClient((error) => toast.error(error.message));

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
