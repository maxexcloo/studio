import { createSignal } from "solid-js";

/** What is ticked in a list that outlives its rows, by ID, and whether it is being ticked. */
export function ticked() {
  const [selecting, setSelecting] = createSignal(false, { ownedWrite: true });
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set<string>(), {
    ownedWrite: true,
  });
  return {
    selecting,
    setSelecting,
    selected,
    setSelected,
    exitSelecting() {
      setSelecting(false);
      setSelected(new Set<string>());
    },
    toggleSelected(id: string) {
      const next = new Set(selected());
      if (!next.delete(id)) next.add(id);
      setSelected(next);
    },
  };
}
