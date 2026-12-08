import { Alert, Button, FocusTrap, Stack, TextInput } from "@mantine/core";
import { useId, useState } from "react";
import { useTrash } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { CustomDialog } from "../generation/CustomDialog";
import { SavePersonDialog } from "../library/SavePersonDialog";
import { IssueDialog } from "./IssueDialog";
import type { ItemDialog, TextRequest } from "./MediaActionsDialogs";
import { useItemWrites } from "./MediaActionsWrites";
import { NameDialog } from "./NameDialog";
import { mediaTitle } from "./ViewerPicture";

/** "Image", "Video" */
const noun = (item: StoreMedia) => (item.kind === "video" ? "Video" : "Image");

function TextRequestDialog({ request, close }: { request: TextRequest; close: () => void }) {
  const [value, setValue] = useState(request.value ?? "");
  return (
    <CustomDialog
      opened
      onClose={close}
      title={request.title}
      action={request.action}
      label={request.label}
      placeholder={request.placeholder}
      draft={{ value, onChange: setValue }}
      onSend={request.send}
    />
  );
}

/** Title & Notes: a name in place of the prompt's first words, and the person's own notes. */
function NotesDialog({ item, close }: { item: StoreMedia; close: () => void }) {
  const id = useId();
  const phone = usePhone();
  const { describe } = useItemWrites();
  const [title, setTitle] = useState(item.title);
  const [notes, setNotes] = useState(item.notes);
  const edited = title.trim() !== item.title || notes.trim() !== item.notes;
  return (
    <PhoneModal
      id={id}
      opened
      title="Edit Title & Notes"
      onClose={closeWhenTop(id, () => !describe.isPending && close())}
      closeButtonProps={{ "aria-label": "Close", disabled: describe.isPending }}
    >
      {phone && <FocusTrap.InitialFocus />}
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          if (edited && !describe.isPending)
            describe.mutate(
              { item, notes: notes.trim(), title: title.trim() },
              { onSuccess: close },
            );
        }}
      >
        <TextInput
          label="Title"
          placeholder={mediaTitle({ ...item, title: "" })}
          value={title}
          disabled={describe.isPending}
          onChange={(event) => setTitle(event.currentTarget.value)}
        />
        <TextBox
          label="Notes"
          fill
          value={notes}
          minRows={4}
          disabled={describe.isPending}
          onChange={setNotes}
        />
        {describe.error && (
          <Alert role="alert" color="red">
            {describe.error.message}
          </Alert>
        )}
        <DialogFooter onCancel={close} pending={describe.isPending}>
          <Button type="submit" disabled={!edited || describe.isPending}>
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}

/** Delete moves an item to Trash; in Trash, Delete removes it for good. */
function DeleteDialog({
  item,
  close,
  onDeleted,
}: {
  item: StoreMedia;
  close: () => void;
  onDeleted?: () => void;
}) {
  const trash = useTrash();
  const { purge } = useItemWrites();
  const permanent = item.deletedAt !== undefined;
  const pending = purge.isPending || trash.isPending;
  const error = purge.error ?? trash.error;
  return (
    <ConfirmDialog
      opened
      title={`Delete ${noun(item)}${permanent ? " Permanently" : ""}`}
      action="Delete"
      pending={pending}
      error={error instanceof Error ? error.message : undefined}
      onClose={close}
      onConfirm={() => {
        const done = {
          onSuccess: () => {
            close();
            onDeleted?.();
          },
        };
        if (permanent) purge.mutate(item, done);
        else trash.mutate(item.id, done);
      }}
    >
      {permanent ? "You can’t undo this." : "You can restore it from Trash."}
    </ConfirmDialog>
  );
}

/** The dialog an item's action opened (`useItemDialogs`). */
export function ItemDialogView({
  item,
  dialog,
  close,
  onDeleted,
}: {
  item: StoreMedia;
  dialog: ItemDialog;
  close: () => void;
  onDeleted?: () => void;
}) {
  if (dialog.kind === "text")
    return <TextRequestDialog key={dialog.request.title} request={dialog.request} close={close} />;
  if (dialog.kind === "name")
    return (
      <NameDialog
        key={dialog.request.title}
        opened
        title={dialog.request.title}
        noun={dialog.request.label.toLowerCase()}
        action={dialog.request.action}
        initial={dialog.request.value ?? ""}
        pending={false}
        taken={() => false}
        onSave={(name) => {
          close();
          dialog.request.send(name);
        }}
        onClose={close}
      />
    );
  if (dialog.kind === "dislike")
    return <IssueDialog item={item} close={close} send={dialog.send} />;
  if (dialog.kind === "notes") return <NotesDialog item={item} close={close} />;
  if (dialog.kind === "person") return <SavePersonDialog images={[item.id]} onClose={close} />;
  return <DeleteDialog item={item} close={close} onDeleted={onDeleted} />;
}
