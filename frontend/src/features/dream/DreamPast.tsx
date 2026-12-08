import { Alert, Button, Group, ScrollArea, SegmentedControl, Text } from "@mantine/core";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { type DreamPastChoice, dreamViews } from "studio-web/dream";

import { iconSizes } from "../../theme";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { type DreamKind, dislikeReasonLabels } from "./cards";
import { ResultGrid } from "./ResultGrid";
import { pastResult } from "./results";

const choices: { value: DreamPastChoice; label: string }[] = [
  { value: "", label: "All" },
  { value: "kept", label: "Kept" },
  { value: "discarded", label: "Discarded" },
];
const empty: Record<DreamPastChoice, string> = {
  "": "No decisions yet.",
  kept: "Nothing kept yet.",
  discarded: "No discards.",
};

/** Why the week's results were disliked or discarded; a plain Dislike gives no reason. */
const reasonLabels: Record<string, string> = { ...dislikeReasonLabels, skip: "No Reason" };

/**
 * Dream › Past: decided results of one kind, newest first, under the week's counts. A discarded
 * result stays hidden until Accept brings it into the gallery or Delete All Discards deletes it.
 */
export function DreamPast({ kind }: { kind: DreamKind }) {
  const phone = usePhone();
  const [choice, setChoice] = useRemembered<DreamPastChoice>("dream-past", "");
  const past = useInfiniteQuery(dreamViews.past(kind, choice));
  const [confirming, setConfirming] = useState(false);
  const deleteAll = useMutation({
    mutationFn: () => api.request("DELETE /api/plugins/dream/discarded"),
    onSuccess: () => setConfirming(false),
  });
  const keep = useMutation({
    mutationFn: (media: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(media) },
      }),
  });
  const pages = past.data?.pages ?? [];
  const week = pages[0]?.week;
  const results = pages.flatMap((page) => page.results ?? []);
  const hidden = new Set(results.flatMap((result) => (result.hidden ? [result.mediaId] : [])));
  return (
    <ScrollArea flex={1} mih={0}>
      {week && (
        <Text size="sm" c="dimmed" pb="xs">
          This week: {week.made} made · {week.decided} decided · {week.kept} kept
          {(week.reasons ?? []).length > 0 &&
            ` · Disliked for ${(week.reasons ?? [])
              .map(({ reason, count }) => `${reasonLabels[reason] ?? reason} (${count})`)
              .join(", ")}`}
        </Text>
      )}
      <Group gap="sm" pb="sm" wrap="nowrap">
        <SegmentedControl
          aria-label="Past Verdicts"
          size={phone ? "xs" : "sm"}
          value={choice}
          onChange={(value) => setChoice(value as DreamPastChoice)}
          data={choices}
        />
        {choice === "discarded" && results.length > 0 && (
          <Button
            variant="subtle"
            color="red"
            size="compact-sm"
            ml="auto"
            leftSection={<icons.delete size={iconSizes.md} />}
            onClick={() => setConfirming(true)}
          >
            Delete All
          </Button>
        )}
      </Group>
      <ConfirmDialog
        opened={confirming}
        title="Delete All Discards"
        action="Delete All"
        pending={deleteAll.isPending}
        onConfirm={() => deleteAll.mutate()}
        onClose={() => setConfirming(false)}
      >
        Delete all discarded Dream images, videos and their files? This can't be undone.
      </ConfirmDialog>
      {past.isPending ? (
        <LoadingState fill label="Loading Past" />
      ) : past.isError && !past.data ? (
        <Alert color="red" title="Couldn't Load Past">
          <Group justify="space-between">
            {past.error.message}
            <Button
              variant="default"
              disabled={past.isFetching}
              onClick={() => void past.refetch()}
            >
              Retry
            </Button>
          </Group>
        </Alert>
      ) : results.length === 0 && !past.hasNextPage ? (
        <EmptyState fill>{empty[choice]}</EmptyState>
      ) : (
        <ResultGrid
          results={results.map(pastResult)}
          label="Past"
          dated
          paging={past}
          action={(result) =>
            hidden.has(result.media)
              ? {
                  id: "keep",
                  label: "Accept",
                  icon: icons.keep,
                  disabled: keep.isPending && keep.variables === result.media,
                  onClick: () => keep.mutate(result.media),
                }
              : undefined
          }
        />
      )}
    </ScrollArea>
  );
}
