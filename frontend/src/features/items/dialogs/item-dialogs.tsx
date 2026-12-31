// The views of the item dialogs: mounted once, so they outlive the menu that opened them.
import { createSignal, createUniqueId, Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { useRenameRun } from "../../../queries/jobs/runs";
import { Button } from "../../../ui/buttons/button";
import { TextArea, TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { EachOpening } from "../../../ui/layers/opening";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { toast } from "../../../ui/notices/toast";
import { VoiceForm } from "../../composer/voices/voice-form";
import {
  boarding,
  fixing,
  joining,
  renaming,
  setBoarding,
  setFixing,
  setJoining,
  setRenaming,
} from "./dialogs";
import { FixThis } from "./fix-this";
import { JoinClips } from "./join-clips";
import { Moodboard } from "./moodboard";
import { useRename } from "./queries";
import { ReviewPrompt } from "./review-prompt";

export function ItemDialogs() {
  return (
    <>
      <ReviewPrompt />
      <VoiceForm />
      <EachOpening of={boarding()} onClose={() => setBoarding(undefined)}>
        {(items, opening) => <Moodboard {...opening} items={items} />}
      </EachOpening>
      <EachOpening of={fixing()} onClose={() => setFixing(undefined)}>
        {(of, opening) => <FixThis {...opening} {...of} />}
      </EachOpening>
      <EachOpening of={joining()} onClose={() => setJoining(undefined)}>
        {(of, opening) => <JoinClips {...opening} {...of} />}
      </EachOpening>
      <EachOpening of={renaming()} onClose={() => setRenaming(undefined)}>
        {(of, opening) => <RenameDialog {...opening} {...of} />}
      </EachOpening>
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
      .then(
        () => props.onClose(),
        (e: Error) => props.open || toast.error(`The title and notes weren't saved. ${e.message}`),
      );
  };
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
