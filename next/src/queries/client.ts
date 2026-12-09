import { MutationCache, QueryClient } from "@tanstack/solid-query";
import { toast } from "solid-sonner";

/**
 * Events keep the cache fresh, so nothing goes stale on a timer. Failed changes report once as a
 * toast, unless the mutation sets `meta: { quiet: true }` because its form shows the error in place.
 */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: 1 } },
  mutationCache: new MutationCache({
    onError: (error, _v, _c, mutation) => void (mutation.meta?.quiet || toast.error(error.message)),
  }),
});
