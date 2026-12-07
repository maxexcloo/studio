import { Button, Chip, Group, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, queries } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import type { Action } from "../../ui/actions";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { useAccess } from "../generation/composer/access";
import { object } from "../generation/composer/models";

/** Dislike's preset issues: its menu's reasons and the dialog's chips. */
export const issues = ["Anatomy", "Artefacts", "Face", "Hands", "Text", "Wrong Subject"];

/** The first chat model that reads images, which inspects them. */
function useVisionModel() {
  const models = useQuery(queries.models()).data?.data ?? [];
  return models.find(({ card }) => {
    const capabilities = object(object(card).capabilities);
    return capabilities.chat === true && capabilities.image === true;
  })?.id;
}

/**
 * Dislike › Other Issue…: the issue as toggle chips and words. Inspect Image has a vision model
 * look for one and adds what it finds to the details, with Undo until they next change.
 */
export function IssueDialog({
  item,
  close,
  send,
}: {
  item: StoreMedia;
  close: () => void;
  send: (issue: string) => void;
}) {
  const id = useId();
  const access = useAccess();
  const vision = useVisionModel();
  const [picked, setPicked] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  const [found, setFound] = useState<{ before: string; after: string } | null>(null);
  const standing = found?.after === details ? found : null;
  const inspect = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/plugins/chat/assistant/inspect", {
        body: { mediaId: item.id, model: vision! },
      }),
    onSuccess: ({ issue, status }) => {
      if (status !== "issue" || !issue) return;
      const before = standing?.before ?? details;
      const after = [before.trim(), issue].filter(Boolean).join("\n");
      setFound({ before, after });
      setDetails(after);
    },
  });
  const note = standing
    ? "Inspect Image added the issue it found."
    : inspect.error?.message ||
      (inspect.data?.status === "clear"
        ? "Inspect Image found no clear issue."
        : inspect.data?.status === "unavailable"
          ? inspect.data.reason
          : undefined);
  const tools: Action[] =
    access.assistant && vision && item.kind === "image"
      ? [
          ...(standing
            ? [
                {
                  id: "undo",
                  label: "Undo",
                  icon: icons.undo,
                  onClick: () => {
                    setDetails(standing.before);
                    setFound(null);
                  },
                },
              ]
            : []),
          {
            id: "inspect",
            label: "Inspect Image",
            icon: icons.assistant,
            disabled: inspect.isPending,
            onClick: () => inspect.mutate(),
          },
        ]
      : [];
  const issue = [picked.join(", "), details.trim()].filter(Boolean).join(": ");
  return (
    <PhoneModal id={id} opened title="Other Issue" onClose={closeWhenTop(id, close)} size="sm">
      <Stack
        component="form"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!issue) return;
          close();
          send(issue);
        }}
      >
        <Chip.Group multiple value={picked} onChange={setPicked}>
          <Group gap="xs" role="group" aria-label="What’s Wrong">
            {issues.map((label) => (
              <Chip key={label} value={label} size="xs" variant="light">
                {label}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
        <TextBox
          label="Details"
          placeholder="What’s wrong, like “six fingers on the left hand”"
          autosize
          minRows={2}
          inline
          value={details}
          onChange={setDetails}
          readOnly={inspect.isPending}
          tools={tools}
          busy={inspect.isPending ? "Inspecting Image…" : undefined}
          below={
            note && (
              <Text size="xs" c="dimmed" role="status">
                {note}
              </Text>
            )
          }
        />
        <DialogFooter onCancel={close}>
          <Button type="submit" disabled={!issue}>
            Dislike
          </Button>
        </DialogFooter>
      </Stack>
    </PhoneModal>
  );
}
