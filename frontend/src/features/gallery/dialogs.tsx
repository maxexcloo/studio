// Item dialogs opened from menus: they live here, mounted once, so they outlive the menu that
// opened them.
import { createSignal, createUniqueId, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useRename } from "../../queries/media";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";
import { ReviewPrompt } from "./review-prompt";

// Kept mounted with the last item, so the dialog plays its exit.
const [rename, setRename] = createSignal<StoreMedia>();
const [renaming, setRenaming] = createSignal(false);
export const openRename = (item: StoreMedia) => {
  setRename(item);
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

export function ItemDialogs() {
  return (
    <>
      <ReviewPrompt />
      <Show when={rename()}>
        {(item) => (
          <RenameDialog item={item()} open={renaming()} onClose={() => setRenaming(false)} />
        )}
      </Show>
    </>
  );
}

function RenameDialog(props: { item: StoreMedia; open: boolean; onClose: () => void }) {
  const form = createUniqueId();
  const rename = useRename();
  const [title, setTitle] = createSignal(() => props.item.title);
  const [notes, setNotes] = createSignal(() => props.item.notes);
  const save = (e: Event) => {
    e.preventDefault();
    rename.mutate({ id: props.item.id, title: title(), notes: notes() });
    props.onClose();
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title="Title & Notes"
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={save} class="space-y-4">
        <TextField label="Title" value={title()} onChange={setTitle} />
        <TextArea label="Notes" value={notes()} onChange={setNotes} placeholder="Notes" rows={3} />
      </form>
    </Modal>
  );
}
