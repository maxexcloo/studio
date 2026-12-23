import { createEffect, createSignal, createUniqueId, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
// The views of the item dialogs: mounted once, so they outlive the menu that opened them.
import { noop } from "../../queries/client";
import { useRename } from "../../queries/media";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { DialogFooter, Modal } from "../../ui/modal";
import { TextArea, TextField } from "../../ui/text-field";
import { rename, renaming, setRenaming } from "./dialogs";
import { ReviewPrompt } from "./review-prompt";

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
    // Closes once saved; a failure stays open with what was typed.
    void rename
      .mutate({ id: props.item.id, title: title(), notes: notes() })
      .then(() => props.onClose(), noop);
  };
  // An earlier failure doesn't show on the next opening.
  createEffect(
    () => props.open,
    (o) => void (o && rename.reset()),
  );
  const unchanged = () => title() === props.item.title && notes() === props.item.notes;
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
          <Button type="submit" form={form} disabled={unchanged() || rename.isPending}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={save} class="space-y-4">
        <TextField label="Title" value={title()} onChange={setTitle} />
        <TextArea label="Notes" value={notes()} onChange={setNotes} placeholder="Notes" rows={3} />
        <Show when={rename.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </form>
    </Modal>
  );
}
