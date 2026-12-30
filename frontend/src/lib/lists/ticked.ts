import { createSignal } from "solid-js";

import { unfinished } from "./pick";

/** What is ticked in a list that outlives its rows, by ID, and whether it is being ticked. */
export function ticked() {
  const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>(), {
    ownedWrite: true,
  });
  const exitSelecting = () => {
    setSelecting(false);
    setSelected(new Set<string>());
  };
  return {
    selecting,
    setSelecting,
    selected,
    setSelected,
    exitSelecting,
    /** An action on `asked` has ended, but for what `failed`. */
    finished(asked: string[], failed: string[]) {
      const left = unfinished(selected(), asked, failed);
      if (left) setSelected(left);
      else exitSelecting();
    },
    toggleSelected(id: string) {
      const next = new Set(selected());
      if (!next.delete(id)) next.add(id);
      setSelected(next);
    },
  };
}
