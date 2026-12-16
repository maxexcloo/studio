import { createSignal } from "solid-js";

import type { MenuItem } from "../../ui/menu";
import type { Kind } from "./state";

/** The selection: one per output, so switching pages keeps each. */
const [imageSelection, setImageSelection] = createSignal<ReadonlySet<number>>(new Set());
const [videoSelection, setVideoSelection] = createSignal<ReadonlySet<number>>(new Set());
const [imageSelecting, setImageSelecting] = createSignal(false);
const [videoSelecting, setVideoSelecting] = createSignal(false);
const selections = {
  image: [imageSelection, setImageSelection],
  video: [videoSelection, setVideoSelection],
} as const;
const modes = {
  image: [imageSelecting, setImageSelecting],
  video: [videoSelecting, setVideoSelecting],
} as const;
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
