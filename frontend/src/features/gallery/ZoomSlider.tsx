import { ActionIcon, Group, Slider } from "@mantine/core";
import { useState } from "react";

import { plural } from "../../../../shared/plural";
import { icons } from "../../ui/icons";

import classes from "./GalleryFilters.module.css";

/** Tile size: right makes tiles larger (fewer columns), holding the centre of the view in place. */
export function ZoomSlider({
  columns,
  min,
  max,
  zoomTo,
  className,
}: {
  columns: number;
  min: number;
  max: number;
  zoomTo: (columns: number) => void;
  className?: string;
}) {
  // The thumb follows the drag; the gallery re-lays out once, on release, so the view doesn't jump.
  const [dragging, setDragging] = useState<number | null>(null);
  return (
    <Group className={className} gap={4} wrap="nowrap" c="dimmed">
      <ActionIcon
        variant="subtle"
        color="gray"
        size="sm"
        aria-label="Smaller Tiles"
        disabled={columns >= max}
        onClick={() => zoomTo(columns + 1)}
      >
        <icons.zoomOut size={15} />
      </ActionIcon>
      <Slider
        className={classes.slider}
        size="xs"
        min={min}
        max={max}
        step={1}
        value={dragging ?? max + min - columns}
        onChange={setDragging}
        onChangeEnd={(value) => {
          setDragging(null);
          zoomTo(max + min - value);
        }}
        label={null}
        thumbLabel="Tile Size"
        thumbValueText={(value) => plural(max + min - value, "Column")}
      />
      <ActionIcon
        variant="subtle"
        color="gray"
        size="sm"
        aria-label="Larger Tiles"
        disabled={columns <= min}
        onClick={() => zoomTo(columns - 1)}
      >
        <icons.zoomIn size={15} />
      </ActionIcon>
    </Group>
  );
}
