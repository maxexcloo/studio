import { Alert, Button, Group, Stack } from "@mantine/core";
import { Check } from "lucide-react";
import { useState } from "react";

import { ActionBarGroups, ActionBarRow } from "../../ui/ActionBar";
import type { Action } from "../../ui/actions";
import { useCopy } from "../../ui/clipboard";
import { icons } from "../../ui/icons";
import { TextBox } from "../../ui/TextBox";
import { maxMessage } from "./data";

import classes from "./ChatMessageActions.module.css";

/** A message's quiet row: Copy, and where they apply Edit for the person's and Regenerate for a reply. */
export function ChatMessageActions({
  label,
  text,
  mine,
  onEdit,
  onRegenerate,
}: {
  label: string;
  text: string;
  mine?: boolean;
  onEdit?: () => void;
  onRegenerate?: () => void;
}) {
  const { copied, copy } = useCopy();
  const actions: Action[] = [
    {
      id: "copy",
      label: copied ? "Copied" : "Copy",
      icon: copied ? Check : icons.copy,
      disabled: !text,
      onClick: () => copy(text),
    },
  ];
  if (onEdit) actions.push({ id: "edit", label: "Edit", icon: icons.edit, onClick: onEdit });
  if (onRegenerate)
    actions.push({
      id: "regenerate",
      label: "Regenerate",
      icon: icons.retry,
      onClick: onRegenerate,
    });
  return (
    <ActionBarRow aria-label={label} className={classes.row} data-mine={mine || undefined}>
      <ActionBarGroups groups={[actions]} menuPosition="bottom" />
    </ActionBarRow>
  );
}

/** Editing the person's message in place: Send replaces it and everything after, Cancel keeps it. */
export function ChatMessageEditor({
  initial,
  pending,
  error,
  onSend,
  onCancel,
}: {
  initial: string;
  pending: boolean;
  error?: string;
  onSend: (content: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const content = draft.trim();
  const send = {
    label: "Send",
    disabled: !content || content === initial.trim() || pending,
    onClick: () => onSend(content),
  };
  return (
    <Stack gap="xs" className={classes.editor}>
      <TextBox
        aria-label="Edit Message"
        autosize
        minRows={1}
        maxRows={12}
        maxLength={maxMessage}
        value={draft}
        onChange={setDraft}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
        primary={send}
        data-autofocus
        autoFocus
      />
      {error && (
        <Alert color="red" variant="light">
          {error}
        </Alert>
      )}
      <Group gap="xs" justify="flex-end">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={send.disabled} onClick={send.onClick}>
          {send.label}
        </Button>
      </Group>
    </Stack>
  );
}
