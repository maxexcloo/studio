import type { CSSProperties, ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import { snapTo } from "@/gesture/snapDismiss";

import { IconButton } from "./Button";
import { usePresentedSnap } from "./presented";
import { useScheme } from "./scheme";

import styles from "./Sheet.module.css";

type SheetProps = {
  /** Up to two header actions beside Close, e.g. Save. */
  actions?: ReactNode;
  children: ReactNode;
  /** Fractions of the full sheet height to rest at, smallest first; "fit" sizes to content. */
  detents?: "fit" | number[];
  isOpen: boolean;
  /** Navigation inside the sheet: shows Back and centres the title of the current page. */
  onBack?: () => void;
  onOpenChange: (open: boolean) => void;
  /** "wide" for tables and side-by-side content on larger screens. */
  size?: "regular" | "wide";
  title: string;
};

/**
 * A bottom sheet on a native scroll-snap container: a transparent spacer above the sheet, snap
 * points at each detent and at the sheet's end. Scrolling to the top dismisses; the backdrop
 * fades with a scroll-driven animation. Content scrolls once the sheet is fully expanded.
 * It keeps the scheme of the surface that opened it.
 */
export function Sheet({
  actions,
  children,
  detents = [1],
  isOpen,
  onBack,
  onOpenChange,
  size = "regular",
  title,
}: SheetProps) {
  const scheme = useScheme();
  const fit = detents === "fit";
  // Present: start closed, then scroll up to the first detent.
  const {
    close,
    content: sheet,
    present,
    scroller,
  } = usePresentedSnap({
    isOpen,
    onOpenChange,
    onPresent: (element, body) => {
      element.scrollTop = 0;
      const marker = body.querySelector<HTMLElement>("[data-detent]");
      const end = body.offsetTop + body.offsetHeight - element.clientHeight;
      const first = marker ? body.offsetTop + marker.offsetTop - element.clientHeight : end;
      element.style.setProperty("--first-detent", `${Math.max(1, first)}px`);
      // Next frame, so the scroll animates from the closed position the browser has just laid out.
      requestAnimationFrame(() => snapTo(element, first));
    },
  });

  // Inner content scrolls only at the largest detent, so a swipe anywhere moves the sheet first.
  const onScroll = () => {
    const element = scroller.current;
    if (!element || !sheet.current) return;
    sheet.current.toggleAttribute(
      "data-expanded",
      element.scrollTop >= element.scrollHeight - element.clientHeight - 1,
    );
  };

  return (
    <ModalOverlay
      className={styles.overlay}
      data-scheme={scheme}
      isKeyboardDismissDisabled={false}
      isOpen={present}
      onOpenChange={(open) => !open && close()}
    >
      <div className={styles.scroller} onScroll={onScroll} ref={scroller}>
        <div aria-hidden="true" className={styles.backdrop} />
        <div aria-hidden="true" className={styles.spacer} onClick={close} />
        <Modal className={styles.sheet} data-fit={fit || undefined} data-size={size} ref={sheet}>
          {!fit &&
            // The sheet's own end is the full detent.
            detents
              .filter((detent) => detent < 1)
              .map((detent) => (
                <div
                  aria-hidden="true"
                  className={styles.detent}
                  data-detent
                  key={detent}
                  style={{ "--detent": detent } as CSSProperties}
                />
              ))}
          <Dialog aria-label={title} className={styles.dialog}>
            <div aria-hidden="true" className={styles.grabber} />
            <header className={styles.header} data-nested={onBack ? true : undefined}>
              <div className={styles.leading}>
                {onBack && <IconButton icon="back" label="Back" onPress={onBack} />}
              </div>
              <Heading className={styles.title} slot="title">
                {title}
              </Heading>
              <div className={styles.trailing}>
                {actions}
                <IconButton icon="close" label="Close" onPress={close} tone="glass" />
              </div>
            </header>
            <div className={styles.body}>{children}</div>
          </Dialog>
        </Modal>
      </div>
    </ModalOverlay>
  );
}
