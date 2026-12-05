// Push opt-in for this device: Web Push in browsers, APNs in the iPhone app.
import {
  mutationOptions,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import { keys } from "./cache/queries.ts";
import { disablePush, enablePush, pushStatus } from "./platform/push";

/** "install" means the browser offers Push only once the app is on the Home Screen. */
export type PushStatus = "denied" | "install" | "off" | "on" | "unsupported";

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
