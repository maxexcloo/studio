import { Alert, Button, Group, ScrollArea, Text } from "@mantine/core";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import { dreamViews } from "studio-web/dream";

import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import type { DreamKind } from "./cards";
import { ResultGrid } from "./ResultGrid";
import { resultsOf } from "./results";

/**
 * Passed Dream results, newest first; Accept moves one into the gallery after all, on its card or
 * in the viewer. They stay, hidden, until Delete All deletes them.
 */
export function DiscardedDreams({ kind }: { kind: DreamKind }) {
  const discarded = useInfiniteQuery(dreamViews.view("discarded", kind));
  const [confirming, setConfirming] = useState(false);
  const [accepted, setAccepted] = useState<Set<number>>(() => new Set());
  const deleteAll = useMutation({
    mutationFn: () => api.request("DELETE /api/plugins/dream/discarded"),
    onSuccess: () => setConfirming(false),
  });
  const accept = useMutation({
    mutationFn: (media: number) =>
      api.request("POST /api/plugins/dream/discarded/{id}/accept", {
        params: { id: String(media) },
      }),
    onMutate: (media) => setAccepted((previous) => new Set(previous).add(media)),
    onError: (_error, media) =>
      setAccepted((previous) => {
        const next = new Set(previous);
        next.delete(media);
        return next;
      }),
  });
  if (discarded.isPending) return <LoadingState fill label="Loading Discards" />;
  if (discarded.isError && !discarded.data)
    return (
      <Alert color="red" title="Couldn't Load Discards">
        <Group justify="space-between">
          {discarded.error.message}
          <Button
            variant="default"
            disabled={discarded.isFetching}
            onClick={() => void discarded.refetch()}
          >
            Retry
          </Button>
        </Group>
      </Alert>
    );
  const results = resultsOf(
    discarded.data.pages.flatMap((page) => page.cards ?? []),
    "pass",
  ).filter((result) => !accepted.has(result.media));
  if (!results.length && !discarded.hasNextPage) return <EmptyState fill>No discards.</EmptyState>;
  return (
    <ScrollArea flex={1} mih={0}>
      <Group justify="space-between" gap="sm" pb="sm">
        <Text size="sm" c="dimmed">
          Disliked results stay hidden until you delete them.
        </Text>
        <Button
          variant="subtle"
          color="red"
          size="sm"
          leftSection={<icons.delete size={16} />}
          onClick={() => setConfirming(true)}
        >
          Delete All
        </Button>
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
      <ResultGrid
        results={results}
        label="Discards"
        paging={discarded}
        action={(result) => ({
          id: "keep",
          label: "Accept",
          icon: icons.keep,
          disabled: accept.isPending && accept.variables === result.media,
          onClick: () => accept.mutate(result.media),
        })}
      />
    </ScrollArea>
  );
}
