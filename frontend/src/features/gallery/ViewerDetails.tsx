import { Button, FocusTrap, Modal, ScrollArea, Stack } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useRef } from "react";

import { fullScreenRise, motionTransition } from "../../theme";
import type { MediaItem } from "../../types";
import { useMotionDuration } from "../../ui/Appearance";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useSwipeClose } from "../../ui/useSwipeClose";
import { MediaDetails } from "./MediaDetails";
import { mediaTitle } from "./mediaLabels";
import { galleryItemQuery } from "./queries";
import { ResultMetadataDialog } from "./ResultMetadataDialog";
import { useItemState } from "./useItemState";
import { ViewerMetadata, ViewerTitle } from "./ViewerChrome";

import classes from "./MediaViewer.module.css";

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

export function ViewerDetails({
  item,
  related,
  follow,
  opened,
  hidden,
  phone,
  close,
  zIndex,
  editMetadata,
  children,
}: {
  item: MediaItem;
  related?: MediaItem[];
  follow?: (item: MediaItem) => void;
  opened: boolean;
  hidden?: boolean;
  phone: boolean;
  close: () => void;
  zIndex?: number;
  editMetadata?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const [editing, setEditing] = useItemState(item.id, false);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const closePanel = () => {
    editTrigger.current = null;
    setEditing(false);
    close();
  };
  const closeSheet = closeWhenTop(id, closePanel);
  const swipe = useSwipeClose(closeSheet, !editing);
  const motion = motionTransition(useMotionDuration());
  const saved = useQuery({
    ...galleryItemQuery(item.id),
    enabled: opened && item.status === "done" && Boolean(item.url),
  }).data?.item;
  const current =
    saved && saved.resultMetadata !== item.resultMetadata
      ? { ...item, resultMetadata: saved.resultMetadata }
      : item;
  const heading = mediaTitle(current);
  // The desktop panel stays mounted, so it loads an item's details only while it shows them.
  const shown = useLastWhileClosing(opened ? current : null);
  const details = (of: MediaItem) => (
    <>
      {children}
      <MediaDetails
        key={of.id}
        item={of}
        related={related}
        open={follow}
        editMetadata={
          editMetadata && of.status === "done" && of.url
            ? (event) => {
                if (phone) editTrigger.current = event.currentTarget;
                setEditing(true);
              }
            : undefined
        }
      />
      {opened && editing && (
        <ResultMetadataDialog item={of} close={() => setEditing(false)} zIndex={zIndex} />
      )}
    </>
  );
  if (phone)
    return (
      <Modal.Root
        id={id}
        opened={opened}
        onClose={closeSheet}
        fullScreen
        transitionProps={{ ...motion, transition: fullScreenRise }}
        zIndex={zIndex}
        trapFocus={!editing}
      >
        <Modal.Overlay />
        <Modal.Content {...swipe} aria-label={heading}>
          <FocusTrap.InitialFocus
            onFocus={() => {
              const trigger = editTrigger.current;
              editTrigger.current = null;
              trigger?.focus({ preventScroll: true });
            }}
          />
          <Modal.Header style={{ alignItems: "flex-start", touchAction: "none" }}>
            <Stack gap={4}>
              <ViewerTitle component="h2" item={item} title={heading} />
              <ViewerMetadata item={item} full />
            </Stack>
            <Modal.CloseButton aria-label="Close Details" />
          </Modal.Header>
          <Modal.Body>
            <Stack gap="lg" pt="md">
              {details(current)}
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
        <ScrollArea key={item.id} h="100%" overscrollBehavior="none">
          <Stack gap="lg" p="md" pt="lg">
            <Stack gap={4}>
              <ViewerTitle item={item} title={heading} />
              <ViewerMetadata item={item} full />
            </Stack>
            {shown && details(shown)}
          </Stack>
        </ScrollArea>
      </aside>
    </div>
  );
}
