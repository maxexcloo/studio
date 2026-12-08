import { Button, Stack, Text } from "@mantine/core";
import type { MouseEvent } from "react";
import { useJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { GalleryTile } from "../gallery/GalleryTile";
import type { ItemDialogs } from "../gallery/MediaActionsDialogs";
import type { TileSlot } from "../gallery/MediaGrid";
import { MediaTileActions } from "../gallery/MediaTileActions";
import type { Rating } from "../gallery/rate";
import { useVersionPending } from "../gallery/versionPending";
import { WorkTile } from "../gallery/WorkTile";
import { useModelName } from "../generation/composer/models";
import type { Side } from "./comparisons";

import classes from "./ComparePage.module.css";

const noKeys = () => {};

const stopped = ["cancelled", "cleared", "failed"];

/**
 * One side's tile: its media, with the gallery's Like, Dislike and ⋯ menu given `actions`, its
 * variant's run while it has no media yet, why it stopped (with Retry given `retry`), or
 * "Unavailable" once its media is gone.
 */
export function SideTile({
  side,
  item,
  eager,
  label,
  pressed,
  actions,
  retry,
  onActivate,
}: {
  side: Side;
  item: StoreMedia | undefined;
  eager: boolean;
  /** What a click does: "Show <side>" where it selects, else "Open <side>". */
  label: string;
  pressed?: boolean;
  actions?: {
    opened: boolean;
    onOpenedChange: (opened: boolean) => void;
    dialogs: ItemDialogs;
    rate: (item: StoreMedia, rating: Rating) => void;
  };
  retry?: { pending: boolean; run: () => void };
  onActivate: (event: MouseEvent) => void;
}) {
  const modelName = useModelName();
  const held = useVersionPending(item?.id);
  const slot: TileSlot = { style: {}, eager, large: true, onKeyDown: noKeys };
  if (item)
    return (
      <GalleryTile
        item={item}
        slot={slot}
        caption="none"
        detail={modelName(item.model)}
        fit
        label={label}
        pressed={pressed}
        selecting={false}
        selected={false}
        onActivate={(_item, event) => onActivate(event)}
        onMenu={() => {
          actions?.onOpenedChange(true);
          return Boolean(actions);
        }}
        onToggle={noKeys}
        actions={(hovered) =>
          actions && (
            <MediaTileActions
              item={item}
              opened={actions.opened}
              onOpenedChange={actions.onOpenedChange}
              dialogs={actions.dialogs}
              rate={actions.rate}
              hideMore={false}
              held={held}
              tips={hovered}
              name={side.label}
            />
          )
        }
      />
    );
  const { status, error } = side.variant;
  const unfinished = side.mediaId === undefined && stopped.includes(status);
  if (side.mediaId === undefined && side.variant.jobId !== undefined && !unfinished)
    return <SideRun jobId={side.variant.jobId} slot={slot} />;
  return (
    <div className={classes.missing}>
      <Stack gap="xs" align="center">
        <Text size="sm" c="dimmed">
          {status === "failed"
            ? error || "Failed"
            : status === "cancelled" && unfinished
              ? "Cancelled"
              : "Unavailable"}
        </Text>
        {retry && unfinished && (
          <Button
            size="compact-sm"
            variant="default"
            radius="xl"
            leftSection={<icons.retry size={iconSizes.sm} />}
            aria-label={`Retry ${side.label}`}
            disabled={retry.pending}
            onClick={retry.run}
          >
            Retry
          </Button>
        )}
      </Stack>
    </div>
  );
}

/** A variant still waiting or running, kept current by its job's events. */
function SideRun({ jobId, slot }: { jobId: number; slot: TileSlot }) {
  const { data: job, entry } = useJob(jobId);
  if (!job) return null;
  return (
    <WorkTile
      entryKey={`j${jobId}`}
      job={job}
      output={0}
      preview={entry?.previews[0]}
      slot={slot}
      selecting={false}
      selected={false}
      retrying={false}
      onActivate={noKeys}
      onRetry={noKeys}
      onToggle={noKeys}
    />
  );
}
