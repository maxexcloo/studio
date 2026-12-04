import type { ReactNode } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";

import { snapTo } from "@/gesture/snapDismiss";
import type { MediaItem } from "@/media/catalogue";

import { BottomBar, TopBar } from "./Bars";
import { IconButton } from "./Button";
import { usePresentedSnap } from "./presented";
import { Stage } from "./Stage";

import styles from "./Viewer.module.css";

type ViewerProps = {
  /** Trailing top bar actions over the media, e.g. a Menu of item actions. */
  actions?: (item: MediaItem) => ReactNode;
  /** Bottom content over the media, e.g. the prompt or a toolbar. */
  footer?: (item: MediaItem) => ReactNode;
  index: number;
  isOpen: boolean;
  items: MediaItem[];
  onIndexChange: (index: number) => void;
  onOpenChange: (open: boolean) => void;
};

/**
 * Full-screen media viewer: a horizontal Stage inside a vertical snap container. Swiping down
 * scrolls the media away and dismisses; the backdrop fades with the scroll. Escape closes.
 */
export function Viewer({
  actions,
  footer,
  index,
  isOpen,
  items,
  onIndexChange,
  onOpenChange,
}: ViewerProps) {
  const item = items[index];
  // Opens already in place: the media is the thumbnail just tapped, so no entrance motion.
  const { close, content, present, scroller } = usePresentedSnap({
    isOpen,
    onOpenChange,
    onPresent: (element) => snapTo(element, element.clientHeight, { animate: false }),
  });

  return (
    <ModalOverlay
      className={styles.overlay}
      isOpen={present}
      onOpenChange={(open) => !open && close()}
    >
      <Modal className={styles.modal}>
        <Dialog aria-label={item?.title ?? "Viewer"} className={styles.dialog} data-scheme="dark">
          <div className={styles.scroller} ref={scroller}>
            <div aria-hidden="true" className={styles.backdrop} />
            <div aria-hidden="true" className={styles.spacer} />
            <div className={styles.content} ref={content}>
              <Stage
                index={index}
                items={items}
                keyboard={present}
                label="Media"
                onIndexChange={onIndexChange}
              />
              <TopBar
                actions={item && actions?.(item)}
                leading={<IconButton icon="close" label="Close" onPress={close} tone="media" />}
                title={`${index + 1} of ${items.length}`}
                tone="media"
              />
              {item && footer && <BottomBar tone="media">{footer(item)}</BottomBar>}
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
