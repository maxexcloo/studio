import { createSignal } from "solid-js";

import type { MenuItem } from "../../ui/menu";
import { perKind, type Kind } from "./state";

/** The selection: one per output, so switching pages keeps each. */
const selections = perKind(() => createSignal<ReadonlySet<number>>(new Set()));
const modes = perKind(() => createSignal(false));
export const selection = (kind: Kind) => selections[kind][0]();
export const setSelection = (kind: Kind, ids: Iterable<number>) =>
  selections[kind][1](new Set(ids));
export const selecting = (kind: Kind) => modes[kind][0]();
export function setSelecting(kind: Kind, on: boolean) {
  modes[kind][1](on);
  if (!on) setSelection(kind, []);
}
export function toggleSelected(kind: Kind, id: number) {
  const next = new Set(selection(kind));
  if (!next.delete(id)) next.add(id);
  setSelection(kind, next);
}

/** The selection bar's actions as a menu, which right-click offers while selecting; set while the bar shows. */
export const [selectionMenu, setSelectionMenu] = createSignal<() => MenuItem[]>();
