import { Badge } from "@mantine/core";
import { type CSSProperties, type RefObject, useState } from "react";

import { VideoDurationBadge } from "./VideoDurationBadge";
import type { Picture } from "./ViewerPicture";

import classes from "./MediaViewer.module.css";

const aspect = ({ width, height }: Picture) => (width && height ? width / height : 1);

/**
 * Whether a comparison's sides show together, and whether the side shown alone came from them,
 * so Escape steps back to them.
 */
export function useSides<T extends Picture>(
  offered: boolean,
  stage: RefObject<HTMLElement | null>,
  pick: (side: T) => void,
) {
  const [together, setTogether] = useState(false);
  const [solo, setSolo] = useState(false);
  const showSides = (shown: boolean) => {
    setTogether(shown);
    setSolo(false);
  };
  return {
    together,
    solo: offered && solo,
    showSides,
    /** Shows one side alone, from the sides. */
    showSide: (side: T) => {
      setTogether(false);
      setSolo(true);
      pick(side);
      stage.current?.focus({ preventScroll: true });
    },
  };
}

/**
 * A comparison's sides at once on desktop, each sized to its media with its name on the corner.
 * A click (or Space) picks a side, which the viewer then shows Details and actions for; a double
 * click shows it alone.
 */
export function ViewerSides<T extends Picture>({
  items,
  current,
  label,
  pick,
  solo,
  onDisplayed,
}: {
  items: T[];
  current: T;
  label: (item: T) => string;
  pick: (item: T) => void;
  solo: (item: T) => void;
  onDisplayed?: (item: T) => void;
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
        const duration = item.duration ?? "";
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
              src={item.type === "video" ? item.thumbnailUrl : item.url}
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
