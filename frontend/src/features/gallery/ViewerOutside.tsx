import { Modal, VisuallyHidden, getDefaultZIndex } from "@mantine/core";
import { type ReactNode, type RefObject, useEffect, useRef } from "react";

import { layerAbove } from "../../ui/popupClicks";
import { useSharesMedia } from "../../ui/SharedMedia";
import type { Picture } from "./ViewerPicture";

import classes from "./MediaViewer.module.css";

// Clicks this close to a visible control are near-misses, not a request to close. The zoomable
// picture is not a control: a click just outside the image still closes.
const deadZone = 24;
function nearControl(event: React.MouseEvent<HTMLElement>) {
  return [
    ...event.currentTarget.querySelectorAll(
      `button, a[href], input, textarea, video, [role=slider], .${classes.dock} > *`,
    ),
  ].some((control) => {
    if (
      control.closest(".react-transform-wrapper, [inert]") ||
      !control.checkVisibility({ visibilityProperty: true })
    )
      return false;
    const box = control.getBoundingClientRect();
    return (
      event.clientX > box.left - deadZone &&
      event.clientX < box.right + deadZone &&
      event.clientY > box.top - deadZone &&
      event.clientY < box.bottom + deadZone
    );
  });
}

/**
 * The viewer's layout: a click away from every control closes it, a press outside the prompt
 * leaves it with its edit kept, and closing returns focus to the opener, or to the shown item's
 * tile through `onReturnFocus`.
 */
export function ViewerOutside<T extends Picture>({
  bare,
  item,
  onReturnFocus,
  close,
  gestureRef,
  restore,
  after,
  children,
}: {
  /** A preview, over the popover or dialog it opens from. */
  bare: boolean;
  item: T;
  onReturnFocus?: (item: T) => void;
  close: () => void;
  /** Set when a swipe ends, so the click a release can cause doesn't close the viewer. */
  gestureRef: RefObject<boolean>;
  /** False once an action has left for another surface, which takes focus itself. */
  restore?: RefObject<boolean>;
  /** Layers after the layout, such as the phone's Details sheet. */
  after?: ReactNode;
  children: ReactNode;
}) {
  const inPlace = useSharesMedia() && !bare;
  const returnTarget = useRef(document.activeElement as HTMLElement | null);
  const current = useRef({ item, onReturnFocus });
  current.current = { item, onReturnFocus };
  const restoring = useRef(restore);
  restoring.current = restore;
  useEffect(
    () => () => {
      const target = returnTarget.current;
      requestAnimationFrame(() => {
        if (restoring.current?.current === false) return;
        const { item, onReturnFocus } = current.current;
        if (onReturnFocus) onReturnFocus(item);
        else if (document.activeElement === document.body && target?.isConnected)
          target.focus({ preventScroll: true });
      });
    },
    [],
  );
  return (
    <Modal
      opened
      onClose={close}
      // The surface owns Escape so nested menus, popovers and sheets close only themselves.
      closeOnEscape={false}
      withCloseButton={false}
      title={<VisuallyHidden>{bare ? "Preview" : "Generation"}</VisuallyHidden>}
      zIndex={bare ? getDefaultZIndex("max") : undefined}
      returnFocus={false}
      withinPortal={!inPlace}
      removeScrollProps={{ allowPinchZoom: true }}
      fullScreen
      variant="viewer"
      classNames={{
        content: classes.content,
        inner: classes.inner,
        body: classes.body,
        header: classes.header,
        overlay: classes.overlay,
      }}
    >
      <div
        className={classes.layout}
        // A press anywhere but the prompt leaves it, keeping its edit: the zoom library cancels
        // mouse down to pan, and touch and WebKit presses on a button leave focus in the text.
        onPointerDownCapture={() => {
          gestureRef.current = false;
        }}
        onPointerDown={(event) => {
          const target = event.target as Element;
          if (
            event.button === 0 &&
            document.activeElement?.closest(`.${classes.promptRow}`) &&
            event.currentTarget.contains(target) &&
            !target.closest(`.${classes.promptRow}`) &&
            !layerAbove(event.currentTarget)
          )
            event.currentTarget.querySelector<HTMLElement>("[data-viewer-stage]")?.focus({
              preventScroll: true,
            });
        }}
        onClickCapture={(event) => {
          if (!gestureRef.current || event.detail === 0) return;
          event.preventDefault();
          event.stopPropagation();
          gestureRef.current = false;
        }}
        onClick={(event) => {
          if (!nearControl(event)) close();
        }}
      >
        {children}
      </div>
      {after}
    </Modal>
  );
}
