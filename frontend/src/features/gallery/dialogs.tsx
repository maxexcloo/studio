// Item dialogs opened from menus. Their views (`item-dialogs.tsx`) load after the shell.
import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { confirmAction } from "../../ui/dialogs";

// Kept mounted with the last item, so the dialog plays its exit.
const [rename, setRename] = createSignal<{ item: StoreMedia; run: boolean }>();
const [renaming, setRenaming] = createSignal(false);
export { rename, renaming, setRenaming };
/** Title & Notes for an item, or with `run` for the run it belongs to. */
export const openRename = (item: StoreMedia, run = false) => {
  setRename({ item, run });
  setRenaming(true);
};
/** Delete, confirmed with the count: it removes the items and their files for good. */
export const confirmDelete = (count: number, run: () => void) =>
  confirmAction({
    title: count === 1 ? "Delete Item" : `Delete ${count} Items`,
    action: "Delete",
    body: "This can't be undone.",
    danger: true,
    run,
  });
