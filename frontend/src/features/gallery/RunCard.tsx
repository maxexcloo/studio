import {
  ActionIcon,
  Anchor,
  AspectRatio,
  Center,
  Group,
  Image,
  Text,
  Title,
  Tooltip,
} from "@mantine/core";
import type { Ref } from "react";
import type { StoreGallerySet } from "studio-web/types";

import { iconSizes } from "../../theme";
import { formatDateTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { plural } from "../../ui/plural";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { CollectionCard } from "./CollectionCard";
import { OriginChip, ThreadAnchor } from "./OriginChip";
import { useOriginThread } from "./useOriginThread";

export const runTitle = (run: StoreGallerySet) => run.title || run.name || "Untitled Run";

/** A thread's heading over its runs: its origin and name, Open Chat or the like, and its count. */
export function ThreadHeading({ run, count }: { run: StoreGallerySet; count: number }) {
  const thread = useOriginThread(run);
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" mt="xs">
      <Title order={2} size="h5" miw={0}>
        <Group component="span" gap="xs" wrap="nowrap">
          <thread.icon size={iconSizes.md} style={{ flexShrink: 0 }} aria-hidden />
          <Text component="span" inherit truncate>
            {thread.label}
          </Text>
        </Group>
      </Title>
      <Group gap="sm" wrap="nowrap" style={{ flexShrink: 0 }}>
        {thread.link && (
          <ThreadAnchor link={thread.link} size="sm">
            {thread.link.label}
          </ThreadAnchor>
        )}
        <Text size="sm" c="dimmed">
          {plural(count, "Run")}
        </Text>
      </Group>
    </Group>
  );
}

/**
 * One run's card: its cover, title and Rename, then its origin (outside a thread's heading) and
 * model, and its size and time.
 */
export function RunCard({
  run,
  model,
  inThread,
  coverRef,
  open,
  rename,
}: {
  run: StoreGallerySet;
  model: string;
  /** Under its thread's heading, which already names the origin. */
  inThread: boolean;
  coverRef?: Ref<HTMLButtonElement>;
  open: () => void;
  rename: () => void;
}) {
  const title = runTitle(run);
  const origin = !inThread && run.origin !== "composer";
  return (
    <CollectionCard
      title={title}
      trailing={
        <Tooltip label="Rename Run…">
          <ActionIcon
            aria-label={`Rename ${title}`}
            variant="subtle"
            color="gray"
            size="sm"
            onClick={rename}
          >
            <icons.rename size={iconSizes.sm} />
          </ActionIcon>
        </Tooltip>
      }
      details={[
        <>
          {origin && <OriginChip item={run} />}
          {origin && model && " · "}
          {model}
        </>,
        <>
          {plural(run.members, "Item")} ·{" "}
          <time dateTime={new Date(run.latest).toISOString()}>{formatDateTime(run.latest)}</time>
        </>,
      ]}
      cover={
        <Anchor
          ref={coverRef}
          component="button"
          aria-label={title}
          display="block"
          w="100%"
          onClick={open}
        >
          <AspectRatio
            ratio={16 / 10}
            bg="var(--mantine-color-default-hover)"
            style={{ borderRadius: "var(--mantine-radius-lg)", overflow: "hidden" }}
          >
            {run.cover ? (
              <Image src={mediaThumb(run.cover)} alt="" loading="lazy" />
            ) : (
              <Center c="dimmed">
                {run.hasVideo ? (
                  <icons.video size={iconSizes.xl} />
                ) : (
                  <icons.image size={iconSizes.xl} />
                )}
              </Center>
            )}
          </AspectRatio>
        </Anchor>
      }
    />
  );
}
