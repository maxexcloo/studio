import {
  type MouseEvent,
  type ReactNode,
  type Ref,
  type TouchEvent,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";

import { snapTo } from "@/gesture/snapDismiss";
import type { MediaItem } from "@/media/catalogue";

import { BottomBar, TopBar } from "./Bars";
import { IconButton } from "./Button";
import { fade, flip } from "./flip";
import { usePresentedSnap } from "./presented";
import { SchemeContext } from "./scheme";
import { type SlideRenderer, Stage } from "./Stage";
import { ZoomView, type ZoomStart } from "./ZoomView";

import styles from "./Viewer.module.css";

const DOUBLE_TAP_MS = 280;
const ZOOM_SCALE = 2.5;

export type ViewerHandle = {
  /** Brings the panel into view: scrolls up to it on portrait phones; beside the media it already is. */
  showPanel: () => void;
};

type ViewerProps = {
  /** Trailing top bar actions over the media, e.g. ItemActions. */
  actions?: (item: MediaItem) => ReactNode;
  /** Bottom content over the media, e.g. the prompt or a ThumbnailStrip. */
  footer?: (item: MediaItem) => ReactNode;
  index: number;
  isOpen: boolean;
  items: MediaItem[];
  onIndexChange: (index: number) => void;
  onOpenChange: (open: boolean) => void;
  /** Where the item lives on screen (Grid's `reveal`), for opening from and closing into it. */
  origin?: (index: number) => DOMRect | undefined;
  /** Details: beside the media on desktop and phone landscape, a swipe up below it otherwise. */
  panel?: (item: MediaItem) => ReactNode;
  ref?: Ref<ViewerHandle>;
  renderSlide?: SlideRenderer;
  /** The top bar title; defaults to the position, e.g. "3 of 12". */
  title?: (item: MediaItem) => string;
};

/**
 * Full-screen media viewer: a horizontal Stage inside a vertical snap container. Swiping down
 * dismisses and, on portrait phones, swiping up shows the panel; tap hides the bars; pinch or double-tap
 * zooms images; Escape closes. With an `origin`, it grows from and shrinks back into its tile.
 */
export function Viewer(props: ViewerProps) {
  const { actions, footer, index, isOpen, items, onIndexChange, onOpenChange } = props;
  const { origin, panel, ref, renderSlide, title } = props;
  const item = items[index];
  const [chrome, setChrome] = useState(true);
  // Zoomed: from a double-tap (with a start point) or a pinch (which carries straight on).
  const [zoom, setZoom] = useState<{ start?: ZoomStart }>();
  const stage = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const tap = useRef({ time: 0, timer: 0 });

  const frame = () => content.current?.querySelector("[data-active] > *") ?? undefined;
  const { close, content, present, scroller } = usePresentedSnap({
    exit: () => {
      const rect = origin?.(index);
      const element = frame();
      if (!rect || !element || !backdrop.current) return undefined;
      return Promise.all([flip(element, rect, "out"), fade(backdrop.current, "out")]);
    },
    isOpen,
    onOpenChange: (open) => {
      setChrome(true);
      setZoom(undefined);
      onOpenChange(open);
    },
    onPresent: (element) => {
      snapTo(element, element.clientHeight, { animate: false });
      const rect = origin?.(index);
      const media = frame();
      if (rect && media && backdrop.current) {
        void flip(media, rect, "in");
        void fade(backdrop.current, "in");
      }
      return { animate: false, offset: element.clientHeight };
    },
  });

  useImperativeHandle(ref, () => ({
    showPanel: () => {
      const element = scroller.current;
      if (element) snapTo(element, element.scrollHeight - element.clientHeight);
    },
  }));

  // A single tap toggles the bars once it is clear it is not the first of a double tap.
  const onStageClick = (event: MouseEvent<HTMLDivElement>) => {
    const now = performance.now();
    clearTimeout(tap.current.timer);
    if (now - tap.current.time < DOUBLE_TAP_MS && item?.kind === "image") {
      const box = event.currentTarget.getBoundingClientRect();
      setZoom({
        start: { cx: event.clientX - box.left, cy: event.clientY - box.top, scale: ZOOM_SCALE },
      });
      tap.current.time = 0;
      return;
    }
    tap.current.time = now;
    tap.current.timer = window.setTimeout(() => setChrome((shown) => !shown), DOUBLE_TAP_MS);
  };
  // A second finger hands the gesture to the zoom, which keeps reading the same touches.
  const onStageTouch = (event: TouchEvent<HTMLDivElement>) => {
    if (event.touches.length >= 2 && !zoom && item?.kind === "image") setZoom({});
  };

  return (
    <ModalOverlay
      className={styles.overlay}
      isOpen={present}
      onOpenChange={(open) => !open && close()}
    >
      <Modal className={styles.modal}>
        <SchemeContext value="dark">
          <Dialog aria-label={item?.title ?? "Viewer"} className={styles.dialog} data-scheme="dark">
            <div className={styles.scroller} ref={scroller}>
              <div aria-hidden="true" className={styles.backdrop} ref={backdrop} />
              <div aria-hidden="true" className={styles.spacer} />
              <div
                className={styles.content}
                data-panel={Boolean(panel) || undefined}
                ref={content}
              >
                <div className={styles.main} data-chrome={chrome ? "shown" : "hidden"}>
                  <div
                    className={styles.stage}
                    data-zoomed={zoom ? true : undefined}
                    onClick={onStageClick}
                    onTouchStart={onStageTouch}
                    ref={stage}
                  >
                    <Stage
                      index={index}
                      items={items}
                      keyboard={present && !zoom}
                      label="Media"
                      onIndexChange={onIndexChange}
                      renderSlide={renderSlide}
                    />
                    {zoom && item && (
                      <div className={styles.zoom}>
                        <ZoomView
                          input={stage}
                          label={item.title}
                          onScale={(scale) => scale <= 1.001 && setZoom(undefined)}
                          src={item.src}
                          start={zoom.start}
                        />
                      </div>
                    )}
                  </div>
                  <TopBar
                    actions={item && actions?.(item)}
                    leading={<IconButton icon="close" label="Close" onPress={close} tone="media" />}
                    title={item && title ? title(item) : `${index + 1} of ${items.length}`}
                    tone="media"
                  />
                  {item && footer && <BottomBar tone="media">{footer(item)}</BottomBar>}
                </div>
                {item && panel && <aside className={styles.panel}>{panel(item)}</aside>}
              </div>
            </div>
          </Dialog>
        </SchemeContext>
      </Modal>
    </ModalOverlay>
  );
}
