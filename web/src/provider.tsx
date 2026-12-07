import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { StudioEventMap, StudioEventName } from "./api/types.gen.ts";
import { pageLifecycle } from "./events/stream.ts";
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

/** The enabled plugins' contributions; empty until they load. */
export function useRegistry() {
  const sync = useSync();
  return useSyncExternalStore(sync.subscribeRegistry, sync.registry);
}

/** Reacts to one account event, such as a notice when a job fails. The cache is already updated. */
export function useStudioEvent<K extends StudioEventName>(
  name: K,
  receive: (payload: StudioEventMap[K]) => void,
) {
  const { bus } = useSync();
  const onEvent = useEffectEvent(receive);
  useEffect(() => bus.on(name, (payload) => onEvent(payload)), [bus, name]);
}

export function useOnline() {
  return useSyncExternalStore(pageLifecycle.subscribe, pageLifecycle.online, () => true);
}
