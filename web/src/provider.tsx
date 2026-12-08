import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createContext, use, useSyncExternalStore, type ReactNode } from "react";

import type { Sync } from "./sync.ts";

const SyncContext = createContext<Sync | null>(null);

export function StudioProvider({
  children,
  client,
  sync,
}: {
  children: ReactNode;
  client: QueryClient;
  sync: Sync;
}) {
  return (
    <QueryClientProvider client={client}>
      <SyncContext value={sync}>{children}</SyncContext>
    </QueryClientProvider>
  );
}

function useSync() {
  const sync = use(SyncContext);
  if (!sync) throw new Error("Studio hooks need a StudioProvider");
  return sync;
}

/** The event stream's state, for showing connection, offline and signed-out states. */
export function useStreamState() {
  const { stream } = useSync();
  return useSyncExternalStore(stream.subscribe, stream.state);
}
