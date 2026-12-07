import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "studio-web";
import type { DreamProposal } from "studio-web/types";

import { DialogFooter } from "../../ui/ConfirmDialog";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { type DreamProjectInput, maxReason, projectParams } from "./ProjectFields";

/** A timed banner saying what happened to a proposal, with Undo, which puts it back. */
function useUndoBanner() {
  const undo = useMutation({
    mutationFn: (proposal: DreamProposal) =>
      api.request("DELETE /api/plugins/dream/inbox/{id}/decision", {
        params: projectParams(proposal.id),
      }),
  });
  return (message: string, proposal: DreamProposal) => {
    const notification = notifications.show({
      autoClose: 10000,
      position: "top-right",
      role: "status",
      withCloseButton: false,
      message: (
        <Group gap="xs" wrap="nowrap">
          <Text size="sm">{message}</Text>
          <Button
            size="compact-sm"
            variant="subtle"
            style={{ flexShrink: 0 }}
            onClick={() => {
              notifications.hide(notification);
              undo.mutate(proposal);
            }}
          >
            Undo
          </Button>
        </Group>
      ),
    });
  };
}

export type Decision = {
  proposal: DreamProposal;
  action: "accept" | "dismiss";
  /** The proposal as the person edited it before accepting. */
  draft?: DreamProjectInput;
  reason?: string;
};

/** Accepting a proposal, as proposed or edited, or declining it, then offering Undo. */
export function useDecide() {
  const banner = useUndoBanner();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: ({ proposal, action, draft, reason }: Decision) =>
      api.request("PUT /api/plugins/dream/inbox/{id}/decision", {
        params: projectParams(proposal.id),
        body: { action, ...(draft && { draft }), ...(reason && { reason }) },
      }),
    onSuccess: (_answer, { proposal, action }) =>
      banner(`${action === "accept" ? "Accepted" : "Declined"} ${proposal.title}`, proposal),
  });
}

/** Declining one proposal, or clearing the Inbox, with an optional reason that teaches Dream. */
export function ReasonDialog({
  title,
  action,
  opened,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  action: string;
  opened: boolean;
  pending: boolean;
  error?: string;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  return (
    <PhoneModal
      id={id}
      opened={opened}
      onClose={closeWhenTop(id, () => !pending && onClose())}
      onExitTransitionEnd={() => setReason("")}
      title={title}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm(reason.trim());
        }}
      >
        <Stack>
          <TextBox
            aria-label="Reason"
            fill
            description="Optional: what Dream should learn from it."
            value={reason}
            onChange={setReason}
            autosize
            minRows={2}
            maxLength={maxReason}
          />
          {error && <Alert color="red">{error}</Alert>}
          <DialogFooter pending={pending} onCancel={onClose}>
            <Button type="submit" loading={pending}>
              {action}
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </PhoneModal>
  );
}
