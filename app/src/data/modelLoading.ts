// Radiance loads a cold chat model on first use; Studio waits it out and, after about ten seconds,
// sends `model.loading`. A pending AI request that started before that event is waiting on it.
import { useStudioEvent } from "studio-web";

import { createStore } from "@/state/store";

/** When each chat model last reported loading. */
const loadingAt = createStore<Readonly<Record<string, number>>>({});

type Pending = { isPending: boolean; submittedAt: number };

/** "Loading model…" while any of these requests waits on a model Radiance is loading, else undefined. */
export function useModelLoading(...requests: Pending[]) {
  useStudioEvent("model.loading", ({ model }) =>
    loadingAt.set({ ...loadingAt.get(), [model]: Date.now() }),
  );
  const times = Object.values(loadingAt.useValue());
  const waiting = requests.some(
    (request) => request.isPending && times.some((time) => time >= request.submittedAt),
  );
  return waiting ? "Loading model…" : undefined;
}
