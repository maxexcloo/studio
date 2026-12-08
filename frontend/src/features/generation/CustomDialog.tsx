import { Button, Modal, Stack } from "@mantine/core";
import { useId, useState } from "react";

import type { Action } from "../../ui/actions";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { TextEntrySheet } from "../../ui/TextEntrySheet";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";

/** Custom…'s request, sent with `action` or Enter. */
export function CustomDialog({
  opened,
  onClose,
  title: currentTitle,
  action: current,
  label,
  placeholder = "What should change, like “make it night”",
  onSend,
  draft,
  tools,
  zIndex,
}: {
  opened: boolean;
  onClose: () => void;
  title: string;
  action: string;
  label?: string;
  placeholder?: string;
  onSend: (request: string) => void;
  draft?: { value: string; onChange: (value: string) => void };
  tools?: Action[];
  zIndex?: number;
}) {
  const phone = usePhone();
  const id = useId();
  useReturnFocus(opened);
  const [text, setText] = useState("");
  const request = draft?.value ?? text;
  // Callers clear the record their action reads as they close.
  const action = useLastWhileClosing(opened ? current : null) ?? current;
  const title = useLastWhileClosing(opened ? currentTitle : null) ?? currentTitle;
  const trimmed = request.trim();
  const submit = () => {
    if (!trimmed) return;
    onClose();
    onSend(trimmed);
  };
  const content = (
    <Stack
      component="form"
      flex={phone ? 1 : undefined}
      mih={phone ? 0 : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        // A submit from the portal would also reach the composer's form.
        event.stopPropagation();
        submit();
      }}
    >
      <TextBox
        aria-label={label || "Change"}
        placeholder={placeholder}
        autosize
        fill
        minRows={3}
        inline
        primary={{ label: action, disabled: !trimmed, onClick: submit }}
        data-autofocus={!phone || undefined}
        value={request}
        onChange={draft?.onChange ?? setText}
        tools={tools}
        // Enter sends; Shift+Enter adds a line.
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          submit();
        }}
      />
      <DialogFooter onCancel={onClose}>
        <Button type="submit" disabled={!trimmed}>
          {action}
        </Button>
      </DialogFooter>
    </Stack>
  );
  return phone ? (
    <TextEntrySheet
      opened={opened}
      id={id}
      onClose={onClose}
      title={title}
      zIndex={zIndex}
      returnFocus={false}
    >
      {content}
    </TextEntrySheet>
  ) : (
    <Modal
      opened={opened}
      id={id}
      onClose={closeWhenTop(id, onClose)}
      title={title}
      size="sm"
      zIndex={zIndex}
      returnFocus={false}
    >
      {content}
    </Modal>
  );
}
