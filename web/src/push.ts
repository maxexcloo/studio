// Web Push opt-in state for the React app.
import {
  mutationOptions,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { keys } from "./cache/queries.ts";
import { disablePush, enablePush, pushStatus } from "./pwa/push.ts";

export type { PushStatus } from "./pwa/push.ts";

const statusKey = ["push-status"] as const;

function settle(client: QueryClient) {
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: statusKey }),
      client.invalidateQueries({ queryKey: keys.pushDevices }),
    ]);
}

export function usePushStatus() {
  return useQuery(queryOptions({ queryFn: pushStatus, queryKey: statusKey }));
}

/** Subscribes this device; call `mutate(label)` from a tap. */
export function useEnablePush() {
  return useMutation(
    mutationOptions({ mutationFn: enablePush, onSettled: settle(useQueryClient()) }),
  );
}

export function useDisablePush() {
  return useMutation(
    mutationOptions({ mutationFn: disablePush, onSettled: settle(useQueryClient()) }),
  );
}
