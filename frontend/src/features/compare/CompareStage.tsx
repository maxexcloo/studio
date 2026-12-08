import { ActionIcon, Group, Stack, Text, Tooltip, UnstyledButton } from "@mantine/core";
import { type CSSProperties, type MouseEvent, type RefObject, useState } from "react";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";
import { durationLabel } from "../gallery/itemLabels";
import { useItemDialogs } from "../gallery/MediaActionsDialogs";
import { useRate } from "../gallery/rate";
import { useHoldToSelect } from "../gallery/useHoldToSelect";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { mediaThumb } from "../generation/composer/referenceMedia";
import { SideHeading } from "./SideHeading";
import { SideTile } from "./SideTile";
import type { Sides } from "./useComparisonSides";

import classes from "./ComparePage.module.css";

/**
 * Side by Side's grid (a click selects a side) or Scroll's one side per screen with its filmstrip
 * (a click opens the viewer). With `tileActions` each tile keeps the gallery's Like, Dislike and
 * ⋯ menu, and with `retry` a variant that stopped can run again.
 */
export function CompareStage({
  sides,
  winnerId,
  track,
  choose,
  onOpen,
  tileActions,
  retry,
}: {
  sides: Sides;
  winnerId?: number;
  /** Scroll's row, which the page scrolls to the selected side. */
  track: RefObject<HTMLDivElement | null>;
  /** Selects a side, scrolling to it. */
  choose: (index: number) => void;
  onOpen: (item: StoreMedia) => void;
  tileActions: boolean;
  retry?: { pending: boolean; run: (position: number) => void };
}) {
  const { layout, active } = sides;
  const scroll = layout === "scroll";
  const [menu, setMenu] = useState<string | null>(null);
  const [menuItem, setMenuItem] = useState<StoreMedia>();
  const dialogs = useItemDialogs(menuItem);
  const rate = useRate();
  const showMenu = (key: string | null) => {
    setMenu(key);
    const item = sides.sides.find((side) => side.key === key)?.item;
    if (item) setMenuItem(item);
  };
  const hold = useHoldToSelect(showMenu);
  const cells = sides.sides.map((side) => {
    const activate = (event: MouseEvent) => {
      if (hold.consumeHold(side.key)) return event.preventDefault();
      if (!scroll) sides.select(side.index);
      else if (side.item) onOpen(side.item);
    };
    return (
      <div
        key={side.key}
        className={classes.variant}
        data-active={active === side.index || undefined}
        inert={scroll && active !== side.index}
      >
        <SideTile
          side={side}
          item={side.item}
          eager={active === side.index}
          label={`${scroll ? "Open" : "Show"} ${side.label}`}
          pressed={scroll ? undefined : active === side.index}
          actions={
            tileActions
              ? {
                  opened: menu === side.key,
                  onOpenedChange: (opened) => {
                    if (opened && !scroll) sides.select(side.index);
                    showMenu(opened ? side.key : null);
                  },
                  dialogs,
                  rate,
                }
              : undefined
          }
          retry={retry && { pending: retry.pending, run: () => retry.run(side.variant.position) }}
          onActivate={activate}
        />
        {!scroll && (
          <div className={classes.caption}>
            <SideHeading side={side} winner={side.mediaId === winnerId} />
          </div>
        )}
      </div>
    );
  });
  const current = sides.sides[active];
  return (
    <>
      {scroll ? (
        <div
          ref={track}
          className={classes.track}
          role="region"
          aria-label="Comparison Variants"
          {...hold.handlers}
          onScroll={({ currentTarget: row }) => {
            const index = Math.round(row.scrollLeft / (row.clientWidth || 1));
            sides.setSelected(Math.max(0, Math.min(sides.sides.length - 1, index)));
          }}
        >
          {cells}
        </div>
      ) : (
        <div
          className={classes.grid}
          style={{ "--columns": Math.min(sides.sides.length || 1, 3) } as CSSProperties}
          {...hold.handlers}
        >
          {cells}
        </div>
      )}
      {scroll && current && (
        <div className={classes.captionBar}>
          <Group wrap="nowrap" gap="2xs">
            <Tooltip label="Previous Variant">
              <ActionIcon
                aria-label="Previous Variant"
                variant="subtle"
                color="gray"
                disabled={active === 0}
                onClick={() => choose(active - 1)}
              >
                <icons.previous />
              </ActionIcon>
            </Tooltip>
            <Text size="xs" c="dimmed" aria-live="polite" className={classes.count}>
              {sides.shown.length > 0 && sides.shown.every((item) => item.kind === "video")
                ? "Video"
                : "Image"}{" "}
              {active + 1} of {sides.sides.length}
            </Text>
            <Tooltip label="Next Variant">
              <ActionIcon
                aria-label="Next Variant"
                variant="subtle"
                color="gray"
                disabled={active >= sides.sides.length - 1}
                onClick={() => choose(active + 1)}
              >
                <icons.next />
              </ActionIcon>
            </Tooltip>
          </Group>
          <Stack gap={0} className={classes.activeLabel} aria-live="polite">
            <SideHeading side={current} winner={current.mediaId === winnerId} />
          </Stack>
        </div>
      )}
      {dialogs.dialogs}
    </>
  );
}

/** Scroll's thumbnails, one per side. */
export function CompareFilmstrip({
  sides,
  choose,
}: {
  sides: Sides;
  choose: (index: number) => void;
}) {
  return (
    <div className={classes.filmstrip} role="group" aria-label="Choose Variant">
      {sides.sides.map((side) => (
        <UnstyledButton
          key={side.key}
          className={classes.filmstripItem}
          pos="relative"
          aria-label={`Show ${side.label}`}
          aria-pressed={side.index === sides.active}
          title={side.label}
          onClick={() => choose(side.index)}
        >
          {side.mediaId !== undefined ? (
            <img
              src={mediaThumb(side.mediaId)}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : (
            side.index + 1
          )}
          <VideoDurationBadge duration={side.item ? durationLabel(side.item) : ""} compact />
        </UnstyledButton>
      ))}
    </div>
  );
}
