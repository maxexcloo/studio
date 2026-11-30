import { Alert, Button, Chip, Group, Modal, Stack, Text } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { type ImageInspection, reportPromptRequest } from "../../../../shared/suggestions";
import { failure } from "../../api";
import type { MediaItem } from "../../types";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { closeWhenTop } from "../../ui/popupClicks";
import { TextBox } from "../../ui/TextBox";
import { usePhone } from "../../ui/usePhone";
import { useReturnFocus } from "../../ui/useReturnFocus";
import { proposalUndo } from "../generation/AskChange";
import { changeSummary } from "../generation/changeSummary";
import { assistantQuery } from "../generation/PromptAssistant";
import { inspectImage } from "../taste/suggestions";
import { itemAction } from "./itemActions";
import { mediaSource } from "./mediaSource";
import { askItemChange } from "./useItemChange";
import { useItemMutation } from "./useItemMutation";
import { useIterate } from "./useMediaAction";
import { showDisliked, useRatings } from "./useMediaRating";

/** Report's preset issues: its menu's choices and the dialog's chips. */
const issues = ["Anatomy", "Artefacts", "Face", "Hands", "Text", "Wrong Subject"];

/**
 * Reports what is wrong with a finished item. Studio rewrites its prompt and runs it again on
 * its original seed. The gallery rates the source after queuing, while a deck keeps its verdict.
 */
function useReportIssue(
  item: MediaItem,
  {
    onQueued,
    inlineError = false,
    rateSource = true,
  }: { onQueued?: (jobId: string) => void; inlineError?: boolean; rateSource?: boolean } = {},
) {
  const iterate = useIterate();
  const client = useQueryClient();
  const ratings = useRatings(true);
  const replacementKey = ["reported-item-replacement", item.id] as const;
  return useItemMutation(item.id, "report", {
    meta: { inlineError },
    mutationFn: async (issue: string) => {
      const queued = rateSource
        ? client.getQueryData<{ issue: string; jobId: string }>(replacementKey)
        : undefined;
      if (queued?.issue !== issue) {
        const { answer } = await askItemChange(client, item, reportPromptRequest(issue), [
          "recreate",
        ]);
        const [change] = answer.suggestions;
        if (!change) throw new Error(answer.reason || "The assistant couldn't suggest a fix.");
        const jobId = await iterate(item, {
          kind: "prompt",
          prompt: change.prompt,
          operation: "image",
          sameSeed: true,
        });
        if (rateSource) client.setQueryData(replacementKey, { issue, jobId });
        onQueued?.(jobId);
      }
      if (!rateSource) return;
      const was = item.rating ?? null;
      await ratings.mutateAsync({ ids: [item.id], rating: "disliked", issue });
      client.removeQueries({ queryKey: replacementKey, exact: true });
      showDisliked(1, () => ratings.mutate({ ids: [item.id], rating: was }, { onError: failure }));
    },
  });
}

export function useReportAction(
  item: MediaItem,
  {
    onCustom,
    onQueued,
    rateSource,
  }: {
    onCustom: () => void;
    onQueued?: (jobId: string) => void;
    rateSource?: boolean;
  },
) {
  const assistant = useQuery(assistantQuery).data;
  const report = useReportIssue(item, { onQueued, rateSource });
  if (item.status !== "done" || !item.url || !assistant?.available) return null;
  return itemAction("report", {
    loading: report.isPending,
    menu: [
      issues.map((issue) => ({
        id: `report:${issue}`,
        label: issue,
        icon: icons.assistant,
        disabled: report.isPending,
        onClick: () => report.mutate(issue),
      })),
      [{ id: "report-custom", label: "Other Issue…", icon: icons.custom, onClick: onCustom }],
    ],
  });
}

/** Report's Other Issue…: the issue as toggle chips and words. */
export function ReportIssueDialog({
  item,
  onQueued,
  onClose,
  rateSource,
}: {
  item: MediaItem;
  onQueued?: (jobId: string) => void;
  rateSource?: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const phone = usePhone();
  useReturnFocus();
  const fix = useReportIssue(item, { onQueued, inlineError: true, rateSource });
  const [picked, setPicked] = useState<string[]>([]);
  const [details, setDetails] = useState("");
  // An inspection's issue joins the details in place, with Undo until they next change.
  const [proposal, setProposal] = useState<{ before: string; after: string } | null>(null);
  const current = proposal?.after === details ? proposal : null;
  const [finding, setFinding] = useState<ImageInspection>();
  const upscaled = mediaSource(item).upscaled;
  const inspect = useItemMutation(item.id, `inspect:${upscaled}`, {
    meta: { inlineError: true },
    mutationFn: () => inspectImage(item, upscaled),
  });
  const inspectImageIssue = () =>
    inspect.mutate(undefined, {
      onSuccess: (found) => {
        setFinding(found);
        if (found.status !== "issue") return;
        const before = current?.before ?? details;
        const after = [before.trim(), found.issue].filter(Boolean).join("\n");
        setProposal({ before, after });
        setDetails(after);
      },
    });
  const note =
    !inspect.isPending &&
    (inspect.error?.message ||
      (finding?.status === "clear"
        ? "The model found no clear visual issue."
        : finding?.status === "unavailable"
          ? finding.reason
          : undefined));
  const canInspect = item.type === "image";
  const issue = [picked.join(", "), details.trim()].filter(Boolean).join(": ");
  return (
    <Modal
      id={id}
      opened
      onClose={closeWhenTop(id, onClose)}
      title="Report Issue"
      size="sm"
      fullScreen={phone}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (issue) fix.mutate(issue, { onSuccess: onClose });
        }}
      >
        <Stack>
          <Chip.Group multiple value={picked} onChange={setPicked}>
            <Group gap="xs" role="group" aria-label="What's Wrong">
              {issues.map((label) => (
                <Chip key={label} value={label} size="xs" variant="light">
                  {label}
                </Chip>
              ))}
            </Group>
          </Chip.Group>
          <TextBox
            label="Details"
            placeholder="What's wrong, like “six fingers on the left hand”"
            autosize
            minRows={2}
            inline
            autoFocusEditor
            value={details}
            onChange={setDetails}
            tools={
              canInspect
                ? [
                    {
                      id: "assistant",
                      label: "Inspect Image",
                      icon: icons.assistant,
                      heading: false,
                      menu: [
                        ...proposalUndo(
                          current &&
                            (() => {
                              setDetails(current.before);
                              setProposal(null);
                            }),
                        ),
                        [
                          {
                            id: "inspect",
                            label: "Inspect Image",
                            icon: icons.assistant,
                            disabled: inspect.isPending || fix.isPending,
                            onClick: inspectImageIssue,
                          },
                        ],
                      ],
                    },
                  ]
                : []
            }
            busy={inspect.isPending ? "Inspecting Image…" : undefined}
            below={
              current ? (
                <Text size="xs" c="dimmed">
                  {changeSummary(current.before, current.after, 160) || current.after}
                </Text>
              ) : (
                note && (
                  <Text size="xs" c="dimmed" role="status">
                    {note}
                  </Text>
                )
              )
            }
          />
          {fix.error && (
            <Alert color="red" title="Couldn't Fix">
              {fix.error.message}
            </Alert>
          )}
          <DialogFooter onCancel={onClose} pending={fix.isPending}>
            <Button type="submit" disabled={!issue} loading={fix.isPending}>
              Fix & Recreate
            </Button>
          </DialogFooter>
        </Stack>
      </form>
    </Modal>
  );
}
