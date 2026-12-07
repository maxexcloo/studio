import { Alert, Button, MultiSelect, Stack, TagsInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { TextBox } from "../../ui/TextBox";

import classes from "./TasteProfile.module.css";

/** One of Taste's editing dialogs, holding its form only while open. */
export function TasteDialog({
  title,
  opened,
  onClose,
  children,
}: {
  title: string;
  opened: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <PhoneModal
      opened={opened}
      onClose={onClose}
      title={title}
      classNames={{ content: classes.editDialog }}
    >
      {opened && children}
    </PhoneModal>
  );
}

/** A form's Save, its error and the footer; Save waits for a change. */
function SaveForm<T>({
  value,
  initial,
  save,
  onClose,
  children,
}: {
  value: T;
  initial: T;
  save: (value: T) => Promise<unknown>;
  onClose: () => void;
  children: ReactNode;
}) {
  const saving = useMutation({
    meta: { inlineError: true },
    mutationFn: () => save(value),
    onSuccess: onClose,
  });
  return (
    <Stack>
      {children}
      {saving.error && <Alert color="red">{saving.error.message}</Alert>}
      <DialogFooter pending={saving.isPending} onCancel={onClose}>
        <Button
          disabled={JSON.stringify(value) === JSON.stringify(initial) || saving.isPending}
          onClick={() => saving.mutate()}
        >
          Save
        </Button>
      </DialogFooter>
    </Stack>
  );
}

/** Guidance and Taste Notes: free text with Save. */
export function TextForm({
  label,
  description,
  initial,
  maxLength,
  save,
  onClose,
}: {
  label: string;
  description: string;
  initial: string;
  maxLength: number;
  save: (text: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <SaveForm value={text.trim()} initial={initial.trim()} save={save} onClose={onClose}>
      <TextBox
        aria-label={label}
        description={description}
        fill
        value={text}
        onChange={setText}
        autosize
        minRows={3}
        classNames={{ input: classes.editField }}
        maxLength={maxLength}
      />
    </SaveForm>
  );
}

/** Exclusions: phrases Studio always leaves out. */
export function ExclusionsForm({
  initial,
  save,
  onClose,
}: {
  initial: string[];
  save: (exclusions: string[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <SaveForm value={draft} initial={initial} save={save} onClose={onClose}>
      <TagsInput
        aria-label="Exclusions"
        description="Add a subject, prop or setting and press Enter. For example, smoking or laundry rooms."
        classNames={{ input: classes.editField }}
        value={draft}
        onChange={setDraft}
        maxTags={40}
        maxLength={80}
      />
    </SaveForm>
  );
}

/** Favourites or Prefer Less models, chosen from every model offered. */
export function ModelsForm({
  label,
  initial,
  options,
  save,
  onClose,
}: {
  label: string;
  initial: string[];
  options: { value: string; label: string }[];
  save: (models: string[]) => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <SaveForm value={draft} initial={initial} save={save} onClose={onClose}>
      <MultiSelect
        aria-label={label}
        description="Choose up to eight models."
        searchable
        data={options}
        value={draft}
        onChange={setDraft}
        maxValues={8}
      />
    </SaveForm>
  );
}
