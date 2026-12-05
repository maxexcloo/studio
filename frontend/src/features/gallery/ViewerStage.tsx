import { type ReactNode, type Ref, Suspense } from "react";

import { LoadingState } from "../../ui/LoadingState";
import { SharedMedia } from "../../ui/SharedMedia";
import { usePrefetchImages, usePrefetchVideos } from "../../ui/usePrefetch";
import { useSwipe } from "../../ui/useSwipe";
import { ZoomImage } from "./lazyMedia";
import { Neighbour, type useStrip } from "./ViewerMediaStrip";
import type { Picture } from "./ViewerPicture";
import { ViewerSides } from "./ViewerSides";
import { ViewerVideo } from "./ViewerVideo";

import classes from "./MediaViewer.module.css";

/** Decodes the pictures two either side of the current one and warms the next videos. */
function useNeighbourPrefetch(items: Picture[], index: number) {
  const neighbours =
    index < 0 || items.length < 2
      ? []
      : [1, -1, 2, -2].map((offset) => items[index + offset]).filter((item) => item?.url);
  usePrefetchImages(
    neighbours
      .map((item) => (item.type === "video" ? item.thumbnailUrl : item.url))
      .filter((url) => url !== undefined),
    4,
  );
  usePrefetchVideos(
    neighbours
      .slice(0, 2)
      .filter((item) => item.type === "video")
      .map((item) => item.url!),
    3,
  );
}

/**
 * The current media between its neighbours: work still running shows its status, a video its
 * player and a picture its zoomable image, its still showing until it loads.
 */
function ViewerMedia({
  item,
  touchSwipe,
  strip,
  status,
  phone,
  immersive,
  onTap,
  onDisplayed,
}: {
  item: Picture;
  touchSwipe: ReturnType<typeof useSwipe>["handlers"];
  strip: ReturnType<typeof useStrip>;
  status?: ReactNode;
  phone: boolean;
  immersive: boolean;
  onTap?: () => void;
  onDisplayed?: () => void;
}) {
  if (!item.url)
    return (
      <div className={classes.status} {...touchSwipe}>
        {status}
      </div>
    );
  if (item.type === "video")
    return (
      <ViewerVideo
        id={item.id}
        src={item.url}
        poster={item.thumbnailUrl}
        width={item.width}
        height={item.height}
        swipe={touchSwipe}
        onTap={onTap}
        hideControls={immersive}
        onDisplayed={onDisplayed}
      />
    );
  return (
    <Suspense
      fallback={
        item.thumbnailUrl ? (
          <img
            src={item.thumbnailUrl}
            alt=""
            aria-hidden
            className={classes.viewerPlaceholder}
            width={item.width}
            height={item.height}
            draggable={false}
            onClick={(event) => event.stopPropagation()}
          />
        ) : (
          <LoadingState label="Loading Image" fill />
        )
      }
    >
      <ZoomImage
        mediaId={item.id}
        src={item.url}
        original={item.url}
        alt={item.prompt || "Generated Image"}
        placeholder={item.thumbnailUrl}
        width={item.width}
        height={item.height}
        swipe={strip.gesture}
        onTap={onTap}
        doubleClickZoom={!phone}
        hideControls={immersive}
        onDisplayed={onDisplayed}
      />
    </Suspense>
  );
}

/**
 * The stage: a comparison's sides together, or the media strip with its navigation. Touches on
 * the stage itself, its placeholder, running work and videos swipe like a picture at Fit.
 */
export function ViewerStage<T extends Picture>({
  stage,
  item,
  items,
  together,
  navigation,
  previous,
  next,
  strip,
  status,
  phone,
  immersive,
  onTap,
  onDisplayed,
}: {
  stage: Ref<HTMLDivElement>;
  item: T;
  /** The items navigation steps through, whose neighbours load ahead. */
  items: T[];
  together?: {
    viewable: T[];
    itemLabel?: (item: T) => string;
    pick: (item: T) => void;
    solo: (item: T) => void;
  };
  navigation: ReactNode;
  previous?: T;
  next?: T;
  strip: ReturnType<typeof useStrip>;
  status?: ReactNode;
  phone: boolean;
  immersive: boolean;
  onTap?: () => void;
  onDisplayed?: (item: T) => void;
}) {
  const touchSwipe = useSwipe({ gesture: strip.gesture }).handlers;
  const stageSwipe = useSwipe({ gesture: strip.gesture }).handlers;
  useNeighbourPrefetch(items, items.indexOf(item));
  return (
    <div
      ref={stage}
      className={`${classes.stage} ${classes.viewerStage}`}
      data-viewer-stage
      tabIndex={-1}
      onPointerDown={(event) => {
        if (together) return;
        const target = event.target as HTMLElement;
        // When the strip moves away under a second touch, the stationary stage owns it.
        if (
          target === event.currentTarget ||
          target === strip.ref.current ||
          target.classList.contains(classes.viewerPlaceholder)
        )
          stageSwipe.onPointerDown(event);
      }}
      onPointerMove={stageSwipe.onPointerMove}
      onPointerUp={stageSwipe.onPointerUp}
      onPointerCancel={stageSwipe.onPointerCancel}
    >
      {together ? (
        <ViewerSides
          items={together.viewable}
          current={item}
          label={(side) => together.itemLabel?.(side) ?? ""}
          pick={together.pick}
          solo={together.solo}
          onDisplayed={onDisplayed}
        />
      ) : (
        <>
          {navigation}
          <div ref={strip.ref} className={classes.mediaStrip}>
            <Neighbour item={previous} side="previous" />
            <SharedMedia id={item.id} viewer>
              <ViewerMedia
                item={item}
                touchSwipe={touchSwipe}
                strip={strip}
                status={status}
                phone={phone}
                immersive={immersive}
                onTap={onTap}
                onDisplayed={onDisplayed && (() => onDisplayed(item))}
              />
            </SharedMedia>
            <Neighbour item={next} side="next" />
          </div>
        </>
      )}
    </div>
  );
}
