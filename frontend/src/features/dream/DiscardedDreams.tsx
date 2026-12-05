import {
  Alert,
  AspectRatio,
  Button,
  Card,
  Center,
  Group,
  ScrollArea,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api, post } from "../../api";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { ViewerFrame } from "../gallery/lazyMedia";
import { videoDuration } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { galleryKey } from "../gallery/queries";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import {
  type DreamItem,
  type DreamMedia,
  discardedQuery,
  dreamItemPath,
  dreamQuery,
} from "./queries";

import classes from "./DreamPage.module.css";

export function Thumbnail({ item, compact }: { item: DreamItem; compact?: boolean }) {
  const source = mediaSource(item);
  const [failed, setFailed] = useState(false);
  return (
    <div className={classes.still}>
      {!failed && (
        <img
          src={source.thumbnailUrl || source.url}
          alt={item.prompt || "Dream Result"}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      )}
      <VideoDurationBadge duration={videoDuration(item)} compact={compact} />
    </div>
  );
}

/**
 * Disliked Dream results, newest first; Accept moves one into the gallery after all, on its card or
 * in the viewer. They stay, hidden, until Delete All deletes them.
 */
export function DiscardedDreams({ media }: { media: DreamMedia }) {
  const client = useQueryClient();
  const discarded = useInfiniteQuery(discardedQuery(media));
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const deleteAll = useMutation({
    mutationFn: () => api("/api/dream/discarded", { method: "DELETE" }),
    onSuccess: () => setConfirming(false),
    onSettled: () => client.invalidateQueries({ queryKey: ["dream", "discarded"] }),
  });
  const keep = useMutation({
    mutationFn: (item: DreamItem) => post(dreamItemPath(item, "keep")),
    onSettled: () =>
      Promise.all(
        [dreamQuery.queryKey, galleryKey, ["gallery-filters"]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  if (discarded.isPending) return <LoadingState fill label="Loading Discards" />;
  if (!discarded.data)
    return (
      <Alert color="red" title="Couldn't Load Discards">
        <Group justify="space-between">
          {discarded.error?.message}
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
  const items = discarded.data.pages.flatMap((page) => page.items);
  if (!items.length && !discarded.hasNextPage) return <EmptyState fill>No discards.</EmptyState>;
  const current = viewing ? items.find((item) => item.id === viewing) : undefined;
  if (viewing && !current) setViewing(null);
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
      <SimpleGrid cols={{ base: 2, sm: 3, md: 5, lg: 6 }} spacing="sm" pb="md">
        {items.map((item) => (
          <Card key={item.id} withBorder padding={0}>
            <UnstyledButton
              aria-label={`View ${item.prompt || "Result"}`}
              onClick={() => setViewing(item.id)}
            >
              <AspectRatio ratio={1}>
                <Thumbnail item={item} />
              </AspectRatio>
            </UnstyledButton>
            <Text size="xs" c="dimmed" lineClamp={2} px="sm" pt="xs" mih={42}>
              {item.prompt || item.dream?.prompt}
            </Text>
            <Button
              m="xs"
              size="compact-sm"
              variant="subtle"
              leftSection={<icons.keep size={14} />}
              loading={keep.isPending && keep.variables?.id === item.id}
              onClick={() => keep.mutate(item)}
              aria-label={`Accept ${item.prompt || "Result"}`}
            >
              Accept
            </Button>
          </Card>
        ))}
      </SimpleGrid>
      {discarded.hasNextPage && (
        <Stack gap="sm" pb="md">
          {discarded.isFetchNextPageError && (
            <Alert color="red" title="Couldn't Load More Discards">
              {discarded.error.message}
            </Alert>
          )}
          <Center>
            <Button
              variant="default"
              size="sm"
              disabled={discarded.isFetchingNextPage}
              onClick={() => void discarded.fetchNextPage()}
            >
              {discarded.isFetchNextPageError ? "Retry Loading" : "Load More"}
            </Button>
          </Center>
        </Stack>
      )}
      {current && (
        <ViewerFrame
          item={current}
          items={items}
          navigate={(item) => setViewing(item.id)}
          close={() => setViewing(null)}
          actions={{
            label: "Discard Actions",
            labelled: ["keep"],
            groups: [
              [
                {
                  id: "keep",
                  label: "Accept",
                  icon: icons.keep,
                  emphasis: "filled",
                  onClick: () => {
                    // Accepted, it leaves the discards, so the viewer moves on to the next.
                    const index = items.indexOf(current);
                    setViewing((items[index + 1] || items[index - 1])?.id ?? null);
                    keep.mutate(current);
                  },
                },
              ],
            ],
          }}
        />
      )}
    </ScrollArea>
  );
}
