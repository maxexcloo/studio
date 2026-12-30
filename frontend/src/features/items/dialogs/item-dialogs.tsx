// The views of the item dialogs: mounted once, so they outlive the menu that opened them.
import { createEffect, createSignal, createUniqueId, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { noop } from "../../../queries/client/client";
import { useRenameRun } from "../../../queries/jobs/runs";
import { useRename } from "../../../queries/media/media";
import { Button } from "../../../ui/buttons/button";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { board, fixing, joining, rename, renaming, setRenaming } from "./dialogs";
import { FixThis } from "./fix-this";
import { JoinClips } from "./join-clips";
import { Moodboard } from "./moodboard";
import { ReviewPrompt } from "./review-prompt";

export function ItemDialogs() {
  return (
    <>
      <ReviewPrompt />
      <Show when={board().length}>
        <Moodboard />
      </Show>
      <Show when={fixing()}>
        {(of) => <FixThis item={of().item} run={(fix) => of().run(fix)} />}
      </Show>
      <Show when={joining()}>{(of) => <JoinClips clips={of().clips} done={of().done} />}</Show>
      <Show when={rename()}>
        {(of) => (
          <RenameDialog
            item={of().item}
            run={of().run}
            open={renaming()}
            onClose={() => setRenaming(false)}
          />
        )}
      </Show>
    </>
  );
}

/** An item's title and notes, or with `run` its run's. */
function RenameDialog(props: {
  item: StoreMedia;
  run: boolean;
  open: boolean;
  onClose: () => void;
}) {
  const form = createUniqueId();
  const renameItem = useRename(),
    renameRun = useRenameRun();
  const rename = () => (props.run ? renameRun : renameItem);
  const was = () =>
    props.run
      ? { title: props.item.setTitle ?? "", notes: props.item.setNotes ?? "" }
      : { title: props.item.title, notes: props.item.notes };
  const [title, setTitle] = createSignal(() => was().title);
  const [notes, setNotes] = createSignal(() => was().notes);
  const save = (e: Event) => {
    e.preventDefault();
    // Closes once saved; a failure stays open with what was typed.
    void rename()
      .mutate({
        id: props.run ? props.item.setId! : props.item.id,
        title: title(),
        notes: notes(),
      })
      .then(() => props.onClose(), noop);
  };
  // An earlier failure doesn't show on the next opening.
  createEffect(
    () => props.open,
    (o) => void (o && rename().reset()),
  );
  const unchanged = () => title() === was().title && notes() === was().notes;
  return (
    <Modal
      open={props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title={props.run ? "Run Title & Notes" : "Title & Notes"}
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onClose()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={unchanged() || rename().isPending}>
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} onSubmit={save} class="space-y-4">
        <TextField label="Title" value={title()} onChange={setTitle} />
        <TextArea
          hideLabel
          label="Notes"
          value={notes()}
          onChange={setNotes}
          placeholder="Notes"
          rows={3}
        />
        <Show when={rename().error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Show>
      </form>
    </Modal>
  );
}
