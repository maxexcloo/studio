import { ActionIcon, Stack, Tooltip } from "@mantine/core";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, Suspense, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { iconSizes } from "../../theme";
import { BrowserFrame } from "../../ui/BrowserFrame";
import { ShortcutsPopover } from "../../ui/Shortcuts";
import { usePhone } from "../../ui/usePhone";
import { useSurfaceKeys } from "../../ui/useSurfaceKeys";
import { type SwipeDirection, useSwipe } from "../../ui/useSwipe";
import { ZoomImage } from "./lazyMedia";
import { NeighbourFrame, useStageRecenter, useStrip, useViewerWheel } from "./ViewerMediaStrip";

import classes from "./Browser.module.css";
import viewerClasses from "./MediaViewer.module.css";

/** A picture or video from another site, as an embedded browser's viewer shows it. */
export interface BrowserMedia {
  key: number | string;
  kind: "image" | "video";
  /** The image, or the video file to play. */
  url: string;
  /** A video's HLS playlist, which plays with sound where the browser can. */
  stream?: string;
  /** A small still, shown at once while the media loads and as a video's poster. */
  thumbnail: string;
  width?: number;
  height?: number;
}

/**
 * The embedded browsers' viewer (Civitai, Reddit): the media with swipe, zoom, arrow keys and the
 * neighbours either side, Details beside or below it, and the caller's actions in the bottom bar.
 * Swiping down or Close returns to the listing, which stays where it was.
 */
export function BrowserViewer({
  title,
  media,
  previous,
  next,
  moving = true,
  onMove,
  onClose,
  headerActions,
  actions,
  busy = false,
  details,
  children,
}: {
  title: string;
  media: BrowserMedia;
  previous?: BrowserMedia;
  next?: BrowserMedia;
  /** Whether the viewer may step to a neighbour; work in progress holds it. */
  moving?: boolean;
  onMove: (to: BrowserMedia) => void;
  onClose: () => void;
  headerActions?: ReactNode;
  actions: ReactNode;
  busy?: boolean;
  details: ReactNode;
  children?: ReactNode;
}) {
  const phone = usePhone();
  const viewer = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const move = (direction: SwipeDirection) => {
    if (!moving) return false;
    if (direction === "down") {
      onClose();
      return true;
    }
    const neighbour = direction === "left" ? next : direction === "right" ? previous : undefined;
    if (!neighbour) return false;
    onMove(neighbour);
    return true;
  };
  const strip = useStrip({ previous: moving && !!previous, next: moving && !!next }, move);
  const arrived = useEffectEvent(() => strip.arrived());
  useLayoutEffect(() => arrived(), [media.key]);
  useStageRecenter(stage, strip.ref);
  useViewerWheel(stage, moving, (direction) => move(direction > 0 ? "left" : "right"));
  const videoSwipe = useSwipe({ gesture: strip.gesture }).handlers;
  const shortcutsId = useSurfaceKeys(viewer, {
    shortcuts: phone ? undefined : { opened: shortcuts, setOpened: setShortcuts },
    onKey: (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? "right" : "left");
      }
    },
  });
  return (
    <BrowserFrame
      title={title}
      onClose={onClose}
      headerActions={
        <>
          {(
            [
              [ChevronLeft, "Previous", "right", previous],
              [ChevronRight, "Next", "left", next],
            ] as const
          ).map(([Icon, label, direction, neighbour]) => (
            <Tooltip key={label} label={label}>
              <ActionIcon
                aria-label={label}
                variant="subtle"
                color="gray"
                disabled={!neighbour || !moving}
                onClick={() => move(direction)}
              >
                <Icon size={iconSizes.lg} />
              </ActionIcon>
            </Tooltip>
          ))}
          {headerActions}
          {!phone && (
            <ShortcutsPopover
              id={shortcutsId}
              shortcuts={[{ keys: [["←"], ["→"]], action: "Previous or Next" }]}
              opened={shortcuts}
              setOpened={setShortcuts}
              position="bottom-end"
            />
          )}
        </>
      }
      actions={actions}
      busy={busy}
    >
      <div className={classes.viewer} ref={viewer}>
        <div className={classes.stage} ref={setStage}>
          <div ref={strip.ref} className={viewerClasses.mediaStrip}>
            {(
              [
                ["previous", previous],
                ["next", next],
              ] as const
            ).map(
              ([side, neighbour]) =>
                neighbour && (
                  <NeighbourFrame
                    key={side}
                    side={side}
                    src={neighbour.kind === "video" ? neighbour.thumbnail : neighbour.url}
                    width={neighbour.width}
                    height={neighbour.height}
                    referrerPolicy="no-referrer"
                  />
                ),
            )}
            {media.kind === "video" ? (
              <video
                key={media.key}
                className={classes.media}
                poster={media.thumbnail}
                controls
                autoPlay
                loop
                playsInline
                {...videoSwipe}
              >
                {media.stream && <source src={media.stream} type="application/vnd.apple.mpegurl" />}
                <source src={media.url} />
              </video>
            ) : (
              <Suspense fallback={null}>
                <ZoomImage
                  mediaId={String(media.key)}
                  src={media.url}
                  placeholder={media.thumbnail}
                  width={media.width}
                  height={media.height}
                  alt=""
                  swipe={strip.gesture}
                  doubleClickZoom
                  referrerPolicy="no-referrer"
                />
              </Suspense>
            )}
          </div>
        </div>
        <Stack component="aside" aria-label="Details" className={classes.viewerDetails}>
          <Stack className={classes.metadata}>{details}</Stack>
        </Stack>
      </div>
      {children}
    </BrowserFrame>
  );
}
