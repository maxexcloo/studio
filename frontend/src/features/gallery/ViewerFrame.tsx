import { Group, getDefaultZIndex } from "@mantine/core";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { usePhone } from "../../ui/usePhone";
import type { SwipeDirection } from "../../ui/useSwipe";
import { SurfaceDock, type ViewerActions, sideBySideAction } from "./MediaViewerActions";
import { ViewerChrome, type Heading } from "./ViewerChrome";
import { ViewerDetails, dismissViewer, useViewerDetails } from "./ViewerDetails";
import { useViewerKeys, type ViewerKeys } from "./ViewerKeys";
import { useStageRecenter, useStrip, useViewerWheel } from "./ViewerMediaStrip";
import { ViewerMoveButton, type PageRetry } from "./ViewerMoveButton";
import { ViewerOutside } from "./ViewerOutside";
import type { Picture } from "./ViewerPicture";
import { useSides } from "./ViewerSides";
import { ViewerStage } from "./ViewerStage";

import classes from "./MediaViewer.module.css";

export type ViewerChromeState = "standard" | "full" | "image";

/**
 * The full-screen viewer every surface shares: the media between its neighbours with navigation,
 * zoom, swipes and keys, the header, docked Details and the dock beneath. The gallery fills
 * Details and the dock with an item's own; other surfaces bring their `actions`, and a `bare`
 * preview shows only the media.
 */
export function ViewerFrame<T extends Picture>({
  item,
  items = [item],
  total,
  navigate,
  pageRetry,
  close,
  onReturnFocus,
  restoreFocus,
  itemLabel,
  sideBySide = false,
  bare = false,
  quiet = false,
  heading,
  details,
  detailsLayered,
  actions,
  dock,
  status,
  keys,
  onDisplayed,
  blocked = false,
}: {
  item: T;
  items?: T[];
  /** How many items match, where `items` are only those loaded so far. */
  total?: number;
  navigate?: (item: T) => void;
  pageRetry?: PageRetry;
  close: () => void;
  onReturnFocus?: (item: T) => void;
  /** False once an action has left for another surface, which takes focus itself. */
  restoreFocus?: RefObject<boolean>;
  /** Names each item: the shown one's name takes the position's place. */
  itemLabel?: (item: T) => string;
  /** A comparison: on desktop its sides show together behind Side by Side. */
  sideBySide?: boolean;
  /** Only the media and its navigation, over any dialog. */
  bare?: boolean;
  /** On phones the gallery cycles its chrome; on desktop C shows the media alone. */
  quiet?: boolean;
  heading?: Heading;
  /** The item's Details, with a header toggle; absent means none. */
  details?: ReactNode;
  detailsLayered?: boolean;
  /** The opening surface's own actions. */
  actions?: ViewerActions;
  /** The gallery's dock: strips and the item's actions, told whether thumbnails show. */
  dock?: (thumbnails: boolean) => ReactNode;
  /** What unfinished work shows in place of its media. */
  status?: ReactNode;
  /** The item's own keys, beyond navigation. */
  keys?: ViewerKeys;
  onDisplayed?: (item: T) => void;
  /** A dialog over the viewer holds navigation. */
  blocked?: boolean;
}) {
  const phone = usePhone();
  const stage = useRef<HTMLDivElement>(null);
  const noun = bare ? "Image" : "Generation";
  const viewable = items.filter((candidate) => candidate.url || candidate.id === item.id);
  const currentIndex = viewable.findIndex((candidate) => candidate.id === item.id);
  const canNavigate = !!navigate && currentIndex >= 0 && viewable.length > 1;
  const sides = sideBySide && canNavigate && !phone;
  const pair = useSides(sides, stage, (side: T) => side.id !== item.id && navigate!(side));
  const showTogether = pair.together && sides;
  const gestureClick = useRef(false);
  const panel = useViewerDetails(Boolean(details), item.id, phone, quiet || bare);
  const [chrome, setChrome] = useState<ViewerChromeState>("standard");
  // Phones cycle actions, thumbnails and media alone; desktop C shows the media alone or not.
  const cycling = phone && quiet;
  const immersive = quiet && chrome === "image";
  // The dialog mounts its content after the viewer, so effects on the stage wait for it.
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const containStage = useCallback((view: HTMLDivElement | null) => {
    stage.current = view;
    setStageNode(view);
  }, []);
  function cycleChrome() {
    stage.current?.focus({ preventScroll: true });
    setChrome((shown) => (shown === "standard" ? "full" : shown === "full" ? "image" : "standard"));
  }
  const previous = canNavigate ? viewable[currentIndex - 1] : undefined;
  const next = canNavigate ? viewable[currentIndex + 1] : undefined;
  function move(direction: -1 | 1) {
    if (blocked) return;
    // Navigation stops at either end rather than wrapping round.
    const target = direction === -1 ? previous : next;
    if (!target) {
      if (!pageRetry?.loading) pageRetry?.[direction === -1 ? "previous" : "next"]?.();
      return;
    }
    navigate!(target);
    return target;
  }
  // Escape closes docked Details first, then returns a side shown alone to the sides, then closes.
  function dismiss() {
    if (immersive && !phone) return setChrome("standard");
    dismissViewer(!phone && panel.opened, stage.current, panel.undock, () =>
      pair.solo ? pair.showSides(true) : close(),
    );
  }
  function swipe(direction: SwipeDirection) {
    if (blocked) return false;
    if (direction === "down") close();
    else if (direction === "up") panel.show();
    else return Boolean(move(direction === "left" ? 1 : -1));
    return false;
  }
  const strip = useStrip({ previous: Boolean(previous), next: Boolean(next) }, swipe, () => {
    // Safari can click on release even when the finger dragged or the picture changed.
    gestureClick.current = true;
  });
  const retryPrevious = !previous && Boolean(pageRetry?.previous);
  const retryNext = !next && Boolean(pageRetry?.next);
  const showNavigation = canNavigate || retryPrevious || retryNext;
  useViewerWheel(stageNode, showNavigation && !panel.sheet && !blocked, move);
  const arrived = useEffectEvent(() => strip.arrived());
  useLayoutEffect(() => arrived(), [item.id, showTogether]);
  useStageRecenter(stageNode, strip.ref);
  const position =
    canNavigate && itemLabel
      ? itemLabel(item)
      : canNavigate
        ? `${currentIndex + 1} / ${Math.max(total ?? 0, viewable.length)}`
        : undefined;
  const moveButton = (direction: -1 | 1) => (
    <ViewerMoveButton
      direction={direction}
      noun={noun}
      phone={phone}
      available={Boolean(direction === -1 ? previous : next)}
      pageRetry={pageRetry}
      stage={stage}
      move={move}
    />
  );
  const shortcuts = useViewerKeys({
    stage,
    keys,
    enabled: !blocked,
    bare,
    phone,
    immersive,
    quiet,
    sides: sides
      ? {
          viewable,
          currentIndex,
          together: showTogether,
          showSide: pair.showSide,
          showSides: pair.showSides,
        }
      : null,
    navigate: (target) => navigate!(target as T),
    showNavigation,
    move,
    dismiss,
    showDetails: panel.show,
    cycle: () => (cycling ? cycleChrome() : setChrome(immersive ? "standard" : "image")),
    standard: () => setChrome("standard"),
  });
  const detailsSurface = details && heading && (
    <ViewerDetails
      heading={heading}
      opened={panel.opened}
      hidden={immersive}
      phone={phone}
      layered={detailsLayered}
      zIndex={bare ? getDefaultZIndex("max") : undefined}
      close={panel.closeSheet}
    >
      {details}
    </ViewerDetails>
  );
  return (
    <ViewerOutside
      bare={bare}
      item={item}
      onReturnFocus={onReturnFocus}
      close={close}
      gestureRef={gestureClick}
      restore={restoreFocus}
      after={phone && detailsSurface}
    >
      <div
        className={classes.main}
        data-docked={!bare || undefined}
        data-viewer-chrome={quiet ? (cycling || immersive ? chrome : "full") : undefined}
      >
        <ViewerChrome
          heading={heading}
          actions={
            phone
              ? (retryPrevious || retryNext) &&
                !showTogether && (
                  <Group gap={2} wrap="nowrap">
                    {retryPrevious && moveButton(-1)}
                    {retryNext && moveButton(1)}
                  </Group>
                )
              : shortcuts
          }
          position={position}
          hidden={immersive}
          details={details ? { opened: panel.opened, phone, toggle: panel.toggle } : undefined}
          focusClose={bare || !details}
          closeLabel={bare ? "Close Preview" : "Close Generation"}
          close={close}
        />
        <ViewerStage
          stage={containStage}
          item={item}
          items={viewable}
          together={
            showTogether ? { viewable, itemLabel, pick: navigate!, solo: pair.showSide } : undefined
          }
          navigation={
            showNavigation &&
            !phone &&
            !immersive && (
              <Group
                className={classes.navigation}
                data-chrome
                justify="space-between"
                wrap="nowrap"
              >
                {moveButton(-1)}
                {moveButton(1)}
              </Group>
            )
          }
          previous={previous}
          next={next}
          strip={strip}
          status={status}
          phone={phone}
          immersive={immersive}
          onTap={cycling ? cycleChrome : undefined}
          onDisplayed={onDisplayed}
        />
        {!bare && (
          <div
            className={classes.dockedControls}
            hidden={immersive}
            data-actions-hidden={panel.sheet || undefined}
            inert={immersive || panel.sheet}
            onClick={(event) => event.stopPropagation()}
          >
            {actions ? (
              <SurfaceDock
                actions={actions}
                lead={sides ? sideBySideAction(pair.together, pair.showSides) : undefined}
              />
            ) : (
              dock?.(!cycling || chrome === "full")
            )}
          </div>
        )}
      </div>
      {!phone && detailsSurface}
    </ViewerOutside>
  );
}
