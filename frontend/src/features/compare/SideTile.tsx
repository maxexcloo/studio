import { Text } from "@mantine/core";
import type { MouseEvent } from "react";
import { useJob } from "studio-web";
import type { StoreMedia } from "studio-web/types";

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

/**
 * One side's tile: its media, with the gallery's Like, Dislike and ⋯ menu given `actions`, its
 * variant's run while it has no media yet (progress, or why it failed), or "Unavailable" once its
 * media is gone.
 */
export function SideTile({
  side,
  item,
  eager,
  label,
  pressed,
  actions,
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
  if (side.mediaId === undefined && side.variant.jobId !== undefined)
    return <SideRun jobId={side.variant.jobId} slot={slot} />;
  return (
    <Text size="sm" c="dimmed" className={classes.missing}>
      {side.variant.status === "failed" ? side.variant.error || "Failed" : "Unavailable"}
    </Text>
  );
}

/** A variant still running, or failed, kept current by its job's events. */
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
