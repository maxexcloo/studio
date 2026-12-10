import { Checkbox, Text, UnstyledButton } from "@mantine/core";
import { type MouseEvent, type ReactNode, memo, useState } from "react";
import type { StoreJob, StoreMedia } from "studio-web/types";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import { SharedMedia } from "../../ui/SharedMedia";
import { useTouch } from "../../ui/usePhone";
import { galleryReferenceType } from "../generation/composer/referenceInput";
import { mediaDisplay, mediaFile, mediaThumb } from "../generation/composer/referenceMedia";
import { lineHeight } from "./gridLayout";
import { durationLabel, itemTitle, timestamp } from "./itemLabels";
import { preloadViewer } from "./lazyMedia";
import type { TileSlot } from "./MediaGrid";
import { preloadMediaActions } from "./MediaTileActions";
import { originMarks } from "./origins";
import { TileUpscale } from "./TileUpscale";
import { useShownId } from "./upscale";
import { useTilePicture } from "./useTilePicture";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaTile.module.css";

export type CaptionMode = "hover" | "none" | "pinned";

/**
 * A pointer or focus on a tile loads the viewer and the item's menu, so either opens at once; the
 * gallery also loads them once idle, for touch, where nothing hovers first.
 */
export function preloadOpening() {
  preloadViewer();
  preloadMediaActions();
}

/** One finished item's tile: its picture, badges and caption, with actions or a selection box. */
export const GalleryTile = memo(function GalleryTile({
  item,
  slot,
  caption,
  detail,
  selecting,
  selected,
  actions,
  upscale,
  fit = false,
  label,
  pressed,
  onActivate,
  onMenu,
  onToggle,
}: {
  item: StoreMedia;
  slot: TileSlot;
  caption: CaptionMode;
  /** The caption's second line, such as the model's name. */
  detail: string;
  selecting: boolean;
  selected: boolean;
  /** The tile's controls, which take tooltips once a mouse has been over the tile. */
  actions: (hovered: boolean) => ReactNode;
  /** The image's upscale while it is queued or running, shown in place of the caption. */
  upscale?: StoreJob;
  /** Shows the whole picture in a cell of another shape, such as a comparison's. */
  fit?: boolean;
  /** Names what a click does where it isn't Open or Select ("Show Seed 42"). */
  label?: string;
  /** A click picks the tile, which shows as pressed. */
  pressed?: boolean;
  /** A click: the page selects or opens. */
  onActivate: (item: StoreMedia, event: MouseEvent) => void;
  /** Right-click, the Menu key or Shift+F10, at a point; true when a menu opened. */
  onMenu: (item: StoreMedia, x: number, y: number) => boolean;
  onToggle: (item: StoreMedia) => void;
}) {
  const touch = useTouch();
  const [hovered, setHovered] = useState(false);
  const video = item.kind === "video";
  const title = itemTitle(item);
  const shown = useShownId(item);
  const picture = useTilePicture({
    // Past what the thumbnail covers, an image shows its display copy.
    renditions:
      slot.large && !video ? [mediaDisplay(shown), mediaThumb(shown)] : [mediaThumb(shown)],
    width: item.width,
    height: item.height,
    eager: slot.eager,
    retryLabel: selecting ? undefined : `Retry Preview: ${title}`,
  });
  const time = timestamp(item.createdAt);
  // Where it came from is told to assistive tech; Details › Origin shows it to everyone.
  const marks = originMarks(item);
  const duration = durationLabel(item);
  return (
    <div
      className={classes.tile}
      style={slot.style}
      data-selected={selected || undefined}
      onFocus={preloadOpening}
      onPointerEnter={(event) => {
        preloadOpening();
        if (event.pointerType !== "mouse") return;
        setHovered(true);
        void event.currentTarget
          .querySelector("video")
          ?.play()
          .catch(() => {});
      }}
      onPointerLeave={(event) => {
        const preview = event.currentTarget.querySelector("video");
        if (!preview) return;
        preview.pause();
        delete preview.dataset.previewing;
      }}
      onContextMenu={(event) => {
        if (onMenu(item, event.clientX, event.clientY)) event.preventDefault();
      }}
    >
      <UnstyledButton
        className={classes.button}
        data-media-id={`m${item.id}`}
        data-fit={fit || undefined}
        aria-label={label ?? `${selecting ? "Select" : "Open"} ${item.kind}: ${title}`}
        aria-description={marks.map((mark) => mark.label).join(", ") || undefined}
        aria-pressed={selecting ? selected : pressed}
        draggable={!touch}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            const rect = event.currentTarget.getBoundingClientRect();
            if (onMenu(item, rect.left + 16, rect.top + 16)) event.preventDefault();
            return;
          }
          slot.onKeyDown(event);
        }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "copy";
          event.dataTransfer.setData(
            galleryReferenceType,
            JSON.stringify({ id: item.id, type: item.kind }),
          );
        }}
        onClick={(event) => onActivate(item, event)}
      >
        {video && (
          <video
            className={`${classes.media} ${classes.videoPreview}`}
            data-loaded
            // A mouse over the tile plays the clip; leaving returns to the still.
            src={mediaFile(item.id)}
            preload="none"
            muted
            loop
            playsInline
            aria-hidden
            onPlaying={(event) => {
              event.currentTarget.dataset.previewing = "";
            }}
          />
        )}
        {fit && (
          <img className={classes.backdrop} src={mediaThumb(shown)} alt="" draggable={false} />
        )}
        <SharedMedia id={String(item.id)}>{picture.pictures}</SharedMedia>
        {caption !== "none" && !upscale && (
          <div className={classes.caption} data-pinned={caption === "pinned" || undefined}>
            <Text size="sm" fw={500} lineClamp={caption === "pinned" && detail ? 1 : 2}>
              {title}
            </Text>
            {detail && (
              <Text size="xs" opacity={0.8} lineClamp={1}>
                {detail}
              </Text>
            )}
          </div>
        )}
        <span className={classes.metadata}>
          <VideoDurationBadge duration={duration} inline />
          {item.verdict === "star" && (
            <span className={classes.sourceBadge} title="Liked" aria-hidden>
              <icons.favourite size={iconSizes.xs} fill="currentColor" />
            </span>
          )}
          <time className={classes.timestamp} dateTime={time.value}>
            {time.time}
            <span className={classes.timestampDate}>, {time.day}</span>
          </time>
        </span>
      </UnstyledButton>
      {slot.line && (
        <Text
          className={classes.line}
          size="xs"
          c="dimmed"
          lh={`${lineHeight}px`}
          truncate
          title={slot.line}
        >
          {slot.line}
        </Text>
      )}
      {picture.retry}
      {/* A running upscale takes the actions' place; the tile's menu still opens by hold or right-click. */}
      {upscale && !selecting && <TileUpscale job={upscale} title={title} />}
      {selecting ? (
        <Checkbox
          className={classes.check}
          checked={selected}
          aria-label={`Select ${title}`}
          onChange={() => onToggle(item)}
        />
      ) : (
        !upscale && actions(hovered)
      )}
    </div>
  );
});
