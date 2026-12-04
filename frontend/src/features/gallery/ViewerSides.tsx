import { Badge } from "@mantine/core";
import type { CSSProperties } from "react";

import type { MediaItem } from "../../../../shared/media";
import { videoDuration } from "./mediaLabels";
import { mediaSource } from "./mediaSource";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaViewer.module.css";

const aspect = (item: MediaItem) => {
  const { width, height } = mediaSource(item);
  return width && height ? width / height : 1;
};

/**
 * A comparison's sides at once on desktop, each sized to its media with its name on the corner.
 * A click (or Space) picks a side, which the viewer then shows Details and actions for; a double
 * click shows it alone.
 */
export function ViewerSides({
  items,
  current,
  label,
  pick,
  solo,
  onDisplayed,
}: {
  items: MediaItem[];
  current: MediaItem;
  label: (item: MediaItem) => string;
  pick: (item: MediaItem) => void;
  solo: (item: MediaItem) => void;
  onDisplayed?: (item: MediaItem) => void;
}) {
  const total = items.reduce((sum, item) => sum + aspect(item), 0);
  return (
    <div
      className={classes.together}
      role="group"
      aria-label="Sides"
      style={{ "--sides": items.length, "--total": total } as CSSProperties}
    >
      {items.map((item) => {
        const duration = videoDuration(item);
        return (
          <button
            key={item.id}
            type="button"
            className={classes.side}
            data-duration={!!duration || undefined}
            data-side
            aria-label={label(item)}
            aria-pressed={item.id === current.id}
            style={{ "--aspect": aspect(item) } as CSSProperties}
            onClick={(event) => {
              event.stopPropagation();
              if (item.id !== current.id) pick(item);
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
              solo(item);
            }}
          >
            <img
              src={
                item.type === "video"
                  ? mediaSource(item).thumbnailUrl
                  : mediaSource(item).displayUrl
              }
              alt={item.prompt || "Generated Image"}
              onLoad={() => onDisplayed?.(item)}
              draggable={false}
            />
            <VideoDurationBadge duration={duration} />
            <Badge className={classes.sideLabel} variant="default" size="lg" radius="sm">
              {label(item)}
            </Badge>
          </button>
        );
      })}
    </div>
  );
}
