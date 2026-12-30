import { MutationCache, QueryClient } from "@tanstack/query-core";

import { restarting, StudioError } from "../../api/client.ts";
import { share } from "./share.ts";

/**
 * Events keep cached data current, so queries never refetch on a timer, focus or reconnect. Query
 * functions take no `signal`: with one, a fetch is aborted when its last observer unmounts, and a
 * view still reading that query's data gets the cancellation as an error.
 */
export function createQueryClient(onMutationError: (error: Error) => void) {
  return new QueryClient({
    // Every failed change reaches the app's one failure notice, except a form's own, which it
    // shows inline (`meta.inlineError`); optimistic rollbacks stay per mutation.
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (!mutation.meta?.inlineError) onMutationError(error);
      },
    }),
    defaultOptions: {
      // Offline, reads and changes fail at once ("You're offline."), changes rolling back, rather
      // than pausing until the browser reports a connection.
      mutations: { networkMode: "always" },
      queries: {
        networkMode: "always",
        refetchOnReconnect: false,
        refetchOnWindowFocus: false,
        // The client already rides out a restart and network failures; other server errors
        // get two more tries.
        retry: (failures, error) =>
          failures < 2 &&
          error instanceof StudioError &&
          error.status >= 500 &&
          !restarting.has(error.status),
        staleTime: Infinity,
        structuralSharing: (last, next) => (last === undefined ? next : share(last, next)),
      },
    },
  });
}
