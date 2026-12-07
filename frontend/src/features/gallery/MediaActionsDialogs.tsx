import { Alert, Button, FocusTrap, Stack, TextInput } from "@mantine/core";
import { type ReactNode, useId, useState } from "react";
import { useRestore, useTrash } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { CustomDialog } from "../generation/CustomDialog";
import { SavePersonDialog } from "../library/SavePersonDialog";
import { useItemWrites } from "./MediaActionsWrites";
import { NameDialog } from "./NameDialog";
import { ReportDialog } from "./ReportDialog";
import { mediaTitle } from "./ViewerPicture";

/** A dialog asking for one piece of text, such as Custom Motion, or a name (Save as Preset). */
export type TextRequest = {
  title: string;
  action: string;
  label: string;
  placeholder?: string;
  value?: string;
  send: (text: string) => void;
};

export type ItemDialog =
  | { kind: "text" | "name"; request: TextRequest }
  | { kind: "report"; send: (issue: string) => void }
  | { kind: "delete" | "notes" | "person" };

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

/**
 * The dialogs an item's actions open, kept by the surface that shows its actions so they outlive
 * a closing menu: `open` shows one and `dialogs` renders it.
 */
export function useItemDialogs(item: StoreMedia | undefined, onDeleted?: () => void) {
  const [shown, setShown] = useState<{ id: number; dialog: ItemDialog } | null>(null);
  const restore = useRestore();
  const close = () => setShown(null);
  const dialog = item && shown?.id === item.id ? shown.dialog : null;
  let dialogs: ReactNode = null;
  if (item && dialog?.kind === "text")
    dialogs = (
      <TextRequestDialog key={dialog.request.title} request={dialog.request} close={close} />
    );
  else if (item && dialog?.kind === "name")
    dialogs = (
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
  else if (item && dialog?.kind === "report")
    dialogs = <ReportDialog item={item} close={close} send={dialog.send} />;
  else if (item && dialog?.kind === "notes") dialogs = <NotesDialog item={item} close={close} />;
  else if (item && dialog?.kind === "person")
    dialogs = <SavePersonDialog images={[item.id]} onClose={close} />;
  else if (item && dialog?.kind === "delete")
    dialogs = <DeleteDialog item={item} close={close} onDeleted={onDeleted} />;
  return {
    open: (next: ItemDialog) => item && setShown({ id: item.id, dialog: next }),
    restore: () => item && restore.mutate(item.id),
    opened: Boolean(dialog),
    dialogs,
  };
}

export type ItemDialogs = ReturnType<typeof useItemDialogs>;
