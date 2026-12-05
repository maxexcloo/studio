import { Button, Loader, Stack, Text, VisuallyHidden } from "@mantine/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ImgHTMLAttributes } from "react";
import { TransformComponent, TransformWrapper } from "react-zoom-pan-pinch";

import { closingPopup } from "../../ui/popupClicks";
import { type SwipeGesture, useSwipe } from "../../ui/useSwipe";
import { MediaZoomControls, useMediaZoom } from "./MediaZoom";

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
  const [size, setSize] = useState({ width: width || 1, height: height || 1 });
  const [loading, setLoading] = useState(true);
  const [displayed, setDisplayed] = useState({ src, mediaId, alt });
  const displayedSrc = displayed.src;
  const [switching, setSwitching] = useState(false);
  const [versionFailed, setVersionFailed] = useState(false);
  const [versionRetry, setVersionRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  // The original zoom has needed: it stays once loaded, and a version change starts from its copy.
  const [sharpened, setSharpened] = useState<string>();
  const wanted = original && sharpened === original ? original : src;
  const zoom = useMediaZoom({
    ...size,
    disabled: loading || failed,
    resetKey: displayed.mediaId,
    rest: fill ? "Fill" : "Fit",
    fitAtTop,
  });
  const image = useRef<HTMLImageElement>(null);
  const touched = useRef(false);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const pendingTap = useRef(0);
  useEffect(() => () => clearTimeout(pendingTap.current), []);
  useEffect(() => {
    clearTimeout(pendingTap.current);
    lastTap.current = null;
    setSharpened(undefined);
  }, [mediaId]);

  function dimensions(node: HTMLImageElement) {
    const { naturalWidth: w, naturalHeight: h } = node;
    // A copy stands in at its original's recorded size, so Actual Size and the percentage hold.
    const scale =
      original &&
      node.getAttribute("src") !== original &&
      width &&
      height &&
      Math.abs(width / height - w / h) < 0.01
        ? Math.max(1, width / w)
        : 1;
    return { width: Math.round(w * scale), height: Math.round(h * scale) };
  }
  function show(node: HTMLImageElement, src: string) {
    setSize(dimensions(node));
    setDisplayed({ src, mediaId, alt });
    setFailed(false);
    setLoading(false);
  }

  useEffect(() => {
    if (wanted === displayedSrc) {
      if (displayed.mediaId !== mediaId) setDisplayed({ src: wanted, mediaId, alt });
      setSwitching(false);
      setVersionFailed(false);
      if (zoom.picture.current?.querySelector("img")?.naturalWidth) setFailed(false);
      return;
    }
    let current = true;
    const replacement = new window.Image();
    setSwitching(true);
    setVersionFailed(false);
    if (referrerPolicy) replacement.referrerPolicy = referrerPolicy;
    replacement.src = wanted;
    void replacement
      .decode()
      .then(() => {
        if (current) show(replacement, wanted);
      })
      .catch(() => {
        if (current) setVersionFailed(true);
      })
      .finally(() => {
        if (current) setSwitching(false);
      });
    return () => {
      current = false;
    };
  }, [wanted, displayedSrc, versionRetry, mediaId, referrerPolicy]);
  // A picture already decoded (the viewer keeps its neighbours so) shows in the first frame.
  useLayoutEffect(() => {
    if (wanted === displayedSrc) return;
    const ready = new window.Image();
    if (referrerPolicy) ready.referrerPolicy = referrerPolicy;
    ready.src = wanted;
    if (ready.complete && ready.naturalWidth) show(ready, wanted);
  }, [wanted, mediaId, referrerPolicy]);
  useEffect(() => {
    if (!loading && !failed && mediaId && displayed.mediaId === mediaId) onDisplayed?.();
  }, [loading, failed, mediaId, displayed.mediaId, onDisplayed]);
  // Sharpening is quiet: the copy stays in view until the original has decoded, and stays if it fails.
  const sharpening = wanted !== src;
  const waitingForVersion =
    switching && !sharpening && (failed || loading || displayed.mediaId === mediaId);

  function loaded(node: HTMLImageElement) {
    setFailed(false);
    if (loading) setSize(dimensions(node));
    setLoading(false);
  }
  // A cached image shows in the first frame rather than after its load event.
  useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth) loaded(image.current);
  }, [displayedSrc]);
  // The placeholder takes its own shape (the gallery has it decoded already), so a recorded size
  // that differs from the picture never stretches it before the image loads.
  useLayoutEffect(() => {
    if (!loading || !placeholder) return;
    const thumbnail = new window.Image();
    const adopt = () => {
      const { naturalWidth: w, naturalHeight: h } = thumbnail;
      if (!w || !h || image.current?.naturalWidth) return;
      if (width && height && Math.abs(width / height - w / h) < 0.01) return;
      const scale = Math.max(width || 0, height || 0) / Math.max(w, h) || 1;
      setSize({ width: Math.round(w * scale), height: Math.round(h * scale) });
    };
    thumbnail.onload = adopt;
    thumbnail.src = placeholder;
    if (thumbnail.complete) adopt();
    return () => {
      thumbnail.onload = null;
    };
  }, [loading, placeholder]);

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
          input.dragged.current = true;
          zoom.manualZoom();
        }}
        onPinch={zoom.revealControls}
        onPinchStop={zoom.settle}
        onTransform={(ref, state) => {
          zoom.onTransform(ref, state);
          const shown = image.current?.naturalWidth;
          if (original && shown && state.scale * size.width > shown) setSharpened(original);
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
              src={displayedSrc}
              alt={displayed.alt}
              referrerPolicy={referrerPolicy}
              draggable={false}
              decoding="sync"
              width={size.width}
              height={size.height}
              style={{ visibility: loading ? "hidden" : undefined }}
              onLoad={(event) => loaded(event.currentTarget)}
              onError={() => {
                setFailed(true);
                setLoading(false);
              }}
            />
          </button>
        </TransformComponent>
      </TransformWrapper>
      {((loading && !placeholder) || waitingForVersion) && (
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
      {versionFailed && !switching && !sharpening && (
        <Stack
          className={classes.loading}
          gap="xs"
          align="center"
          onClick={(event) => event.stopPropagation()}
        >
          <Text size="sm" role="alert">
            This version couldn't be loaded.
          </Text>
          <Button
            size="compact-sm"
            variant="default"
            onClick={() => setVersionRetry((value) => value + 1)}
          >
            Retry Selected Version
          </Button>
        </Stack>
      )}
      {!hideControls && <MediaZoomControls zoom={zoom} />}
    </div>
  );
}
