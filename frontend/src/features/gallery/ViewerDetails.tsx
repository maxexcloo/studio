import { Button, Modal, ScrollArea, Stack } from "@mantine/core";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";

import { fullScreenRise, motionTransition } from "../../theme";
import { useMotionDuration } from "../../ui/Appearance";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useSwipeClose } from "../../ui/useSwipeClose";
import { useRemembered } from "../auth/useRemembered";
import { type Heading, ViewerMetadata, ViewerTitle } from "./ViewerChrome";

import classes from "./MediaViewer.module.css";

/**
 * Whether Details shows: docked beside the media on desktop, remembered unless `local`, and a
 * sheet on phones that closes as the viewer steps to another item.
 */
export function useViewerDetails(offered: boolean, item: string, phone: boolean, local: boolean) {
  const [localDocked, setLocalDocked] = useState(false);
  const [remembered, setRemembered] = useRemembered("viewer-details", true);
  const [docked, setDocked] = local ? [localDocked, setLocalDocked] : [remembered, setRemembered];
  const [sheet, setSheet] = useState(false);
  const shown = useRef(item);
  useLayoutEffect(() => {
    if (shown.current !== item) setSheet(false);
    shown.current = item;
  }, [item]);
  return {
    opened: offered && (phone ? sheet : docked),
    sheet,
    show: () => offered && (phone ? setSheet(true) : setDocked(true)),
    toggle: () => (phone ? setSheet(true) : setDocked((open) => !open)),
    undock: () => setDocked(false),
    closeSheet: () => setSheet(false),
  };
}

/** Escape closes docked Details first, returning focus to the media, then the viewer. */
export function dismissViewer(
  docked: boolean,
  stage: HTMLElement | null,
  closeDetails: () => void,
  closeViewer: () => void,
) {
  if (!docked) return closeViewer();
  closeDetails();
  stage?.focus({ preventScroll: true });
}

/**
 * An item's Details: a panel docked beside the media on desktop, a full-screen sheet on phones
 * that a downward swipe closes. `layered` releases the sheet's focus while a dialog opened from it
 * (Title & Notes) is above.
 */
export function ViewerDetails({
  heading,
  opened,
  hidden,
  phone,
  close,
  zIndex,
  layered,
  children,
}: {
  heading: Heading;
  opened: boolean;
  hidden?: boolean;
  phone: boolean;
  close: () => void;
  zIndex?: number;
  layered?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const closeSheet = closeWhenTop(id, close);
  const swipe = useSwipeClose(closeSheet, !layered);
  const motion = motionTransition(useMotionDuration());
  // The desktop panel stays mounted, so it renders its content only while it shows, or slides out.
  const shown = useLastWhileClosing(opened && !phone ? { children } : null);
  if (phone)
    return (
      <Modal.Root
        id={id}
        opened={opened}
        onClose={closeSheet}
        fullScreen
        transitionProps={{ ...motion, transition: fullScreenRise }}
        zIndex={zIndex}
        trapFocus={!layered}
      >
        <Modal.Overlay />
        <Modal.Content {...swipe} aria-label={heading.title}>
          <Modal.Header style={{ alignItems: "flex-start", touchAction: "none" }}>
            <Stack gap={4}>
              <ViewerTitle component="h2" heading={heading} />
              <ViewerMetadata heading={heading} full />
            </Stack>
            <Modal.CloseButton aria-label="Close Details" />
          </Modal.Header>
          <Modal.Body>
            <Stack gap="lg" pt="md">
              {children}
            </Stack>
          </Modal.Body>
          <DialogFooter>
            <Button onClick={closeSheet}>Close</Button>
          </DialogFooter>
        </Modal.Content>
      </Modal.Root>
    );
  return (
    <div
      className={classes.asideTrack}
      data-open={(opened && !hidden) || undefined}
      inert={hidden}
      style={hidden ? { visibility: "hidden" } : undefined}
    >
      <aside
        className={classes.aside}
        data-chrome
        aria-label="Generation Details"
        onClick={(event) => event.stopPropagation()}
      >
        <ScrollArea h="100%" overscrollBehavior="none">
          <Stack gap="lg" p="md" pt="lg">
            <Stack gap={4}>
              <ViewerTitle heading={heading} />
              <ViewerMetadata heading={heading} full />
            </Stack>
            {shown?.children}
          </Stack>
        </ScrollArea>
      </aside>
    </div>
  );
}
