import type { StudioEvent, StudioEventMap, StudioEventName } from "../api/types.gen.ts";

type Listener = (event: StudioEvent) => void;

/** A typed fan-out for account events. A throwing listener is reported and skipped. */
export function createBus() {
  const named = new Map<StudioEventName, Set<Listener>>();
  const every = new Set<Listener>();

  function call(listener: Listener, event: StudioEvent) {
    try {
      listener(event);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  return {
    emit(event: StudioEvent) {
      for (const listener of every) call(listener, event);
      for (const listener of named.get(event.type) ?? []) call(listener, event);
    },
    on<K extends StudioEventName>(name: K, receive: (payload: StudioEventMap[K]) => void) {
      const listener: Listener = (event) => receive(event.payload as StudioEventMap[K]);
      const set = named.get(name) ?? new Set();
      named.set(name, set.add(listener));
      return () => void set.delete(listener);
    },
    onEvery(listener: Listener) {
      every.add(listener);
      return () => void every.delete(listener);
    },
  };
}

export type EventBus = ReturnType<typeof createBus>;
