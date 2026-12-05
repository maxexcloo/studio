// The composer's last undoable change: what an applied preset or an asked-for change did, and the
// composer as it was before. Undo puts it back; the next such change replaces it.
import { type Compose, restoreCompose, snapshotCompose } from "./compose";
import { createStore } from "./store";

export type LastChange = { before: Compose; summary: string };

const store = createStore<LastChange | null>(null);

export const useLastChange = store.useValue;

/** Runs a change and remembers how to undo it, with a line saying what it did. */
export function changeWithUndo(summary: string, apply: () => void) {
  const before = snapshotCompose();
  apply();
  store.set({ before, summary });
}

export function undoLastChange() {
  const last = store.get();
  if (!last) return;
  restoreCompose(last.before);
  store.set(null);
}

export const dismissLastChange = () => store.set(null);
