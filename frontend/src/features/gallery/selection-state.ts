import { createSignal } from "solid-js";

import type { HttpapiCollectionMediaFormInput } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menu";
import { perKind, type Scope } from "./state";

/** The selection: one per output, so switching pages keeps each. */
const selections = perKind(() =>
  createSignal<ReadonlySet<number>>(new Set(), { ownedWrite: true }),
);
const modes = perKind(() => createSignal(false, { ownedWrite: true }));
/** What Select All chose: its gallery query, the IDs it matched and the highest ID among them. */
const everything = perKind(() =>
  createSignal<{ query: string; ids: ReadonlySet<number>; upTo: number } | undefined>(undefined, {
    ownedWrite: true,
  }),
);
/** Notes what Select All chose, as it selects it. */
export function setEverything(kind: Scope, query: string, ids: number[]) {
  everything[kind][1]({
    query,
    ids: new Set(ids),
    upTo: ids.reduce((m, id) => Math.max(m, id), 0),
  });
  setSelection(kind, ids);
}
/**
 * The selection as a bulk request takes it: its IDs, or, when Select All chose more than a request
 * may name, Select All's query up to its highest ID, less what was unselected since.
 */
export function chosen(kind: Scope): HttpapiCollectionMediaFormInput {
  const ids = [...selection(kind)],
    all = everything[kind][0]();
  if (!all || ids.length <= 100 || !ids.every((id) => all.ids.has(id))) return { ids };
  const kept = selection(kind);
  return {
    query: all.query,
    upTo: all.upTo || undefined,
    except: [...all.ids].filter((id) => !kept.has(id)),
  };
}
export const selection = (kind: Scope) => selections[kind][0]();
export const setSelection = (kind: Scope, ids: Iterable<number>) =>
  selections[kind][1](new Set(ids));
export const selecting = (kind: Scope) => modes[kind][0]();
/** Selects nothing, staying in selection mode. */
export function clearSelection(kind: Scope) {
  setSelection(kind, []);
  everything[kind][1](undefined);
}
export function setSelecting(kind: Scope, on: boolean) {
  modes[kind][1](on);
  if (!on) clearSelection(kind);
}
export function toggleSelected(kind: Scope, id: number) {
  const next = new Set(selection(kind));
  if (!next.delete(id)) next.add(id);
  setSelection(kind, next);
}

/** The selection bar's actions as a menu, which right-click offers while selecting; set while the bar shows. */
export const [selectionMenu, setSelectionMenu] = createSignal<(() => MenuItem[]) | undefined>(
  undefined,
  { ownedWrite: true },
);
