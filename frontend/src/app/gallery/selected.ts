import { createSignal } from "solid-js";

import type { HttpapiCollectionMediaFormInput } from "../../api/types.gen";
import { unfinished } from "../../lib/lists/pick";
import { onAccountReset } from "../../lib/saved/account-reset";
import { onEvent } from "../../queries/account/events";
import type { MenuItem } from "../../ui/menus/menu";
import { perKind, type Scope } from "./gallery-state";

/** The selection: one per output, so switching pages keeps each. */
const selections = perKind(() =>
  createSignal<ReadonlySet<number>>(new Set(), { ownedWrite: true }),
);
const modes = perKind(() => createSignal(false, { ownedWrite: true }));
/** What Select All chose: its gallery query, the IDs it matched and the highest ID among them. */
const everything = perKind(() =>
  createSignal<{ query: string; ids: Set<number>; upTo: number } | undefined>(undefined, {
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
 * The selection as a bulk action takes it: its IDs, or, when Select All chose more than a request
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
/** An action on `asked` has ended, but for what `failed`: the rest of them leave the selection. */
export const finished = (kind: Scope, asked: number[], failed: number[] = []) =>
  setSelection(kind, unfinished(selection(kind), asked, failed) ?? []);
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

/** Takes items deleted anywhere out of every selection, so the rest can still be acted on. */
function forget(ids: number[]) {
  for (const kind of Object.keys(selections) as Scope[]) {
    // From the latest write, as several deletes may land before the page updates.
    selections[kind][1]((cur) =>
      ids.some((id) => cur.has(id)) ? new Set([...cur].filter((id) => !ids.includes(id))) : cur,
    );
    for (const id of ids) everything[kind][0]()?.ids.delete(id);
  }
}
onEvent("media.deleted", ({ id }) => forget([id]));
onEvent("gallery.purged", ({ ids }) => forget(ids ?? []));

/** The selection bar's actions as a menu, which right-click offers while selecting; set while the bar shows. */
export const [selectionMenu, setSelectionMenu] = createSignal<(() => MenuItem[]) | undefined>(
  undefined,
  { ownedWrite: true },
);
onAccountReset(() => {
  for (const kind of Object.keys(selections) as Scope[]) {
    selections[kind][1](new Set<number>());
    modes[kind][1](false);
    everything[kind][1](undefined);
  }
  setSelectionMenu(undefined);
});
