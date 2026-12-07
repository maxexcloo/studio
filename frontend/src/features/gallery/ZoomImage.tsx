import { Button, Loader, Stack, Text, VisuallyHidden } from "@mantine/core";
import { type ImgHTMLAttributes, useEffect, useId, useRef } from "react";
import { TransformComponent, TransformWrapper } from "react-zoom-pan-pinch";

import { closingPopup } from "../../ui/popupClicks";
import { type SwipeGesture, useSwipe } from "../../ui/useSwipe";
import { MediaZoomControls, useMediaZoom } from "./MediaZoom";
import { useZoomSource } from "./ZoomImageSource";

import classes from "./ZoomImage.module.css";

// A second tap this soon (ms, from the first's release to its press) makes a double tap, so a
// single tap waits as long before it acts.
const doubleTap = 250;

export function ZoomImage({
  mediaId,
  src,
  original,
  alt,
  width,
  height,
  placeholder,
  swipe,
  onTap,
  onDisplayed,
  doubleClickZoom = false,
  hideControls,
  fill = false,
  fitAtTop,
  referrerPolicy,
}: {
  mediaId?: string;
  src: string;
  /** The full picture `src` may be a smaller copy of, loaded once zoom passes the copy's pixels. */
  original?: string;
  alt: string;
  /** The gallery's already-loaded thumbnail, shown at full size until the image itself loads. */
  placeholder?: string;
  width?: number;
  height?: number;
  /** Touch drags at Fit, which the viewer follows: sideways navigates, down closes, up shows details. */
  swipe?: SwipeGesture;
  /** A single click or tap on the picture, once it is plainly not part of a double gesture. */
  onTap?: () => void;
  /** Fires when this result has replaced the previous frame. */
  onDisplayed?: () => void;
  doubleClickZoom?: boolean;
  hideControls?: boolean;
  /** Rests filling the viewport, cropped, rather than whole; it doesn't pan there. */
  fill?: boolean;
  fitAtTop?: boolean;
  referrerPolicy?: ImgHTMLAttributes<HTMLImageElement>["referrerPolicy"];
}) {
  const instructions = useId();
  const source = useZoomSource({
    mediaId,
    src,
    original,
    alt,
    width,
    height,
    placeholder,
    referrerPolicy,
    onDisplayed,
  });
  const { image, size, loading, failed, displayed, switching } = source;
  const zoom = useMediaZoom({
    ...size,
    disabled: loading || failed,
    resetKey: displayed.mediaId,
    rest: fill ? "Fill" : "Fit",
    fitAtTop,
  });
  const touched = useRef(false);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const pendingTap = useRef(0);
  useEffect(() => () => clearTimeout(pendingTap.current), []);
  useEffect(() => {
    clearTimeout(pendingTap.current);
    lastTap.current = null;
  }, [mediaId]);
  // The library owns all transforms; Studio only recognises clicks and Fit-only navigation, which
  // the viewer's strip follows.
  const input = useSwipe({
    gesture: swipe,
    mouse: true,
    canNavigate: () => zoom.modeRef.current === "Fit",
    canStart(event) {
      clearTimeout(pendingTap.current);
      touched.current = event.pointerType === "touch";
      return !(event.target as Element).closest("[data-zoom-controls]");
    },
    onRelease(press, event) {
      // A double tap zooms at that point, or back to Fit. A slow second press can still count.
      if (
        event.pointerType !== "touch" ||
        !zoom.picture.current?.contains(press.target as Node) ||
        press.moved ||
        input.dragged.current
      )
        return;
      const previous = lastTap.current;
      lastTap.current = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      if (
        previous &&
        press.at - previous.at < doubleTap &&
        Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 32
      ) {
        lastTap.current = null;
        const { clientX, clientY } = event;
        // Let the zoom library finish its native touchend pan before starting the tap zoom.
        pendingTap.current = window.setTimeout(() => zoom.toggleAt(clientX, clientY), 0);
      } else if (onTap && event.timeStamp - press.at < 500 && !closingPopup())
        pendingTap.current = window.setTimeout(onTap, doubleTap);
    },
  });
  const draggedRef = input.dragged;
  return (
    <div
      ref={zoom.viewport}
      className={classes.zoom}
      data-zoom-mode={zoom.mode}
      data-zoomed={!zoom.resting(zoom.mode) || undefined}
      onPointerDownCapture={input.handlers.onPointerDown}
      onPointerMoveCapture={input.handlers.onPointerMove}
      onPointerUpCapture={input.handlers.onPointerUp}
      onPointerCancelCapture={input.handlers.onPointerCancel}
      onPointerLeave={(event) => {
        if (event.pointerType !== "touch") input.reset();
      }}
      // The mousedown a browser emulates after a tap would start the library's mouse pan, which
      // cancels the zoom a double tap has just started.
      onMouseDownCapture={(event) => {
        if (touched.current) event.stopPropagation();
      }}
      onClickCapture={input.handlers.onClickCapture}
    >
      <VisuallyHidden id={instructions}>
        {onTap
          ? "Click, tap or press C to cycle the viewer controls. Double-click or double-tap to zoom."
          : doubleClickZoom
            ? "Double-click or double-tap to zoom."
            : "Click to cycle Fit, Fill and Actual Size, or double-tap to zoom."}
        {" Drag to pan. Use the mouse wheel or pinch to zoom."}
        {swipe &&
          " At Fit, swipe left or right to move between generations, up for details and down to close."}
      </VisuallyHidden>
      <TransformWrapper
        ref={zoom.transform}
        minScale={0.0001}
        maxScale={1000}
        limitToBounds
        centerZoomedOut
        disablePadding
        disabled={zoom.disabled}
        doubleClick={{ disabled: true }}
        panning={{
          velocityDisabled: true,
          disabled: (zoom.resting(zoom.mode) && fill) || (zoom.mode === "Fit" && Boolean(swipe)),
        }}
        zoomAnimation={{ disabled: zoom.duration === 0, animationTime: zoom.duration }}
        autoAlignment={{ animationTime: zoom.duration, velocityAlignmentTime: zoom.duration }}
        onWheelStart={zoom.manualZoom}
        onWheel={zoom.revealControls}
        onPinchStart={() => {
          draggedRef.current = true;
          zoom.manualZoom();
        }}
        onPinch={zoom.revealControls}
        onPinchStop={zoom.settle}
        onTransform={(ref, state) => {
          zoom.onTransform(ref, state);
          source.sharpen(state.scale);
        }}
      >
        <TransformComponent
          // Native focus scrolling must not shift the library's transformed viewport.
          wrapperStyle={{ width: "100%", height: "100%", overflow: "clip" }}
          contentStyle={{ width: size.width, height: size.height }}
        >
          <button
            ref={zoom.picture}
            type="button"
            className={classes.picture}
            aria-label="Change Image Zoom"
            aria-describedby={instructions}
            hidden={failed}
            style={{
              width: size.width,
              height: size.height,
              visibility: loading && !placeholder ? "hidden" : "visible",
              backgroundImage:
                loading && placeholder ? `url(${JSON.stringify(placeholder)})` : undefined,
            }}
            onClick={(event) => {
              event.stopPropagation();
              if (event.detail === 0 || (!touched.current && !onTap && !doubleClickZoom))
                zoom.cycle();
              else if (!touched.current && onTap && event.detail === 1 && !closingPopup())
                pendingTap.current = window.setTimeout(onTap, doubleTap);
            }}
            onDoubleClick={(event) => {
              if ((!onTap && !doubleClickZoom) || touched.current || closingPopup()) return;
              clearTimeout(pendingTap.current);
              zoom.toggleAt(event.clientX, event.clientY);
            }}
          >
            <img
              ref={image}
              src={displayed.src}
              alt={displayed.alt}
              referrerPolicy={referrerPolicy}
              draggable={false}
              decoding="sync"
              width={size.width}
              height={size.height}
              style={{ visibility: loading ? "hidden" : undefined }}
              onLoad={(event) => source.loaded(event.currentTarget)}
              onError={source.fail}
            />
          </button>
        </TransformComponent>
      </TransformWrapper>
      {((loading && !placeholder) || source.waitingForVersion) && (
        <Loader
          className={classes.loading}
          aria-label={switching ? "Loading Selected Version" : "Loading Image"}
        />
      )}
      {failed && !switching && (
        <Text className={classes.loading} c="dimmed" role="alert">
          This image is unavailable.
        </Text>
      )}
      {source.versionFailed && !switching && !source.sharpening && (
        <Stack
          className={classes.loading}
          gap="xs"
          align="center"
          onClick={(event) => event.stopPropagation()}
        >
          <Text size="sm" role="alert">
            This version couldn't be loaded.
          </Text>
          <Button size="compact-sm" variant="default" onClick={source.retry}>
            Retry Selected Version
          </Button>
        </Stack>
      )}
      {!hideControls && <MediaZoomControls zoom={zoom} />}
    </div>
  );
}
