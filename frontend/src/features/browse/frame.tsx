import type { JSX } from "@solidjs/web";
import { RefreshCw, SquareCheck, X } from "lucide";
import { createEffect, onCleanup, onSettled, Show, untrack } from "solid-js";

import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/document-scroll";
import { pinch } from "../../lib/pinch";
import { scrollsOnStatusTap } from "../../lib/status-tap";
import { tapToTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { ActionBar } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { NoticeSlot } from "../../ui/notice-slot";
import { closeScreen } from "../../ui/screen";
import { SelectionBar } from "../../ui/selection-bar";
import { Zoom } from "../../ui/zoom";
import { Wordmark } from "../shell/top-bar";
import { browsing, setBrowsing } from "./open";

/** What scrolls a browser's content, given anything in it: the window on a phone, else its pane. */
export const scrollerOf = (el: Element | undefined) =>
  desktop()
    ? (el?.closest<HTMLElement>("[data-browse-scroller]") ?? undefined)
    : documentScroller();

/** Floats a bar over the foot of the content, in a thumb's reach, drawn as the page's own translucent bars. */
const Floating = (props: { children: JSX.Element }) => (
  <div
    data-browse-bar
    class="pointer-events-none @container absolute inset-x-0 bottom-(--dock-bottom) z-(--layer-raised) flex justify-center px-(--dock-inset) max-md:fixed [&>[role=toolbar]]:pointer-events-auto [&>[role=toolbar]]:max-w-full [&>[role=toolbar]]:flex-nowrap [&>[role=toolbar]]:frosted! [&>[role=toolbar]]:shadow-overlay!"
  >
    {props.children}
  </div>
);

/**
 * A browser's page under a header of two lines at most: Studio's mark, the search, a phone's sort and Close, then where it is (`strip`), which on desktop holds Filters. Its controls (Zoom, the sort
 * as text, Save, View, Refresh, then Select last) end the second line on desktop;
 * phones float the rest, after Filters, over the foot of the content, where the selection bar takes
 * their place. Phones scroll it with the window, desktop in its own pane.
 */
export function Frame(props: {
  search?: JSX.Element;
  strip?: JSX.Element;
  sort?: JSX.Element;
  /** Filters, which lead a phone's bar; on desktop the strip holds them. */
  filters?: JSX.Element;
  /** The tiles' columns, which the gallery's Zoom sets on desktop and a pinch steps; a feed has none. */
  columns?: number;
  onColumns?: (columns: number) => void;
  view?: JSX.Element;
  tools?: JSX.Element;
  selecting?: boolean;
  onSelecting?: () => void;
  onRefresh?: () => void;
  /** Whether a refresh is under way, which its button shows. */
  refreshing?: boolean;
  /** The selection bar, shown while selecting. */
  selection?: JSX.Element;
  children: JSX.Element;
}) {
  let pane: HTMLDivElement | undefined;
  const scroller = () => (desktop() ? pane : documentScroller());
  onSettled(() => scrollsOnStatusTap(scroller));
  // A page or layer beneath may take the window as it loads, so Browse takes it back while it shows.
  const key = `browse:${untrack(browsing)}`;
  let release: (() => void) | undefined;
  createEffect(
    () => [desktop(), ownsWindow(key)] as const,
    ([wide, owns]) => {
      if (!wide && owns) return;
      release?.();
      release = wide ? undefined : scrollWithWindow("layer", key);
    },
  );
  onCleanup(() => release?.());
  // Two fingers, or Ctrl or Cmd with the wheel, step the tiles' size, as in the gallery.
  // oxlint-disable-next-line solid/reactivity
  const zoom = pinch((bigger) => {
    if (props.columns) props.onColumns?.(props.columns + (bigger ? -1 : 1));
  });
  const select = () => (
    <Button
      variant="ghost"
      label="Select"
      aria-pressed={props.selecting ? "true" : "false"}
      onClick={() => props.onSelecting?.()}
    >
      <Icon of={SquareCheck} />
    </Button>
  );
  const refresh = () => (
    <Button
      variant="ghost"
      label="Refresh"
      disabled={props.refreshing}
      onClick={() => props.onRefresh?.()}
    >
      <Show when={props.refreshing} fallback={<Icon of={RefreshCw} />}>
        <Spinner />
      </Show>
    </Button>
  );
  // Browse's own order: Zoom, what is listed as text, saving it, how it shows, Refresh, and Select last.
  const controls = () => (
    <>
      <Show when={desktop() && props.columns}>
        {(columns) => (
          <Zoom class="mx-2" columns={columns()} onChange={(n) => props.onColumns?.(n)} />
        )}
      </Show>
      <Show when={desktop()}>{props.sort}</Show>
      {props.tools}
      {props.view}
      {refresh()}
      {select()}
    </>
  );
  return (
    <>
      {/* The blur sits behind the header rather than on it, so a list the search opens blurs the page too. */}
      <header
        ref={tapToTop(scroller)}
        // Clips sideways, as the page stack does, so a button's touch target past the screen's edge adds no scroll.
        class="sticky top-0 z-(--layer-dock) shrink-0 overflow-x-clip before:absolute before:inset-0 before:-z-1 before:frosted max-md:pt-[env(safe-area-inset-top)]"
      >
        {/* As tall and inset as Studio's top bar, so the mark keeps its place switching between them. */}
        <div data-line class="flex h-[3.75rem] items-center gap-2 px-3 md:px-4">
          <Wordmark />
          <div class="flex min-w-0 flex-1 items-center">
            <NoticeSlot class="flex-1">{props.search}</NoticeSlot>
          </div>
          {/* A phone's sort sits beside its search, in reach of the place it sorts. */}
          <Show when={!desktop()}>
            <div class="flex max-w-[45%] min-w-0 shrink-0">{props.sort}</div>
          </Show>
          <Button
            variant="ghost"
            label="Close"
            class="-mr-2 shrink-0"
            onClick={() => closeScreen(() => setBrowsing(undefined))}
          >
            <Icon of={X} />
          </Button>
        </div>
        <div data-line class="@container flex min-h-12 items-center gap-2 px-(--page-inset) pb-1">
          <div class="flex min-w-0 flex-1 items-center gap-2 md:overflow-x-auto md:py-0.5 md:no-scrollbar">
            {props.strip}
          </div>
          <Show when={desktop() && props.onRefresh}>
            <div class="flex shrink-0 items-center gap-1">{controls()}</div>
          </Show>
        </div>
      </header>
      <div class="flex min-h-0 flex-1 overflow-x-clip">
        <div
          ref={pane}
          data-browse-scroller
          onPointerDown={zoom.down}
          onPointerMove={zoom.move}
          onPointerUp={zoom.lift}
          onPointerCancel={zoom.lift}
          onWheel={zoom.wheel}
          class="pane isolate flex flex-1 flex-col px-(--media-inset) pt-1 pb-[calc(var(--dock-clear)+2rem)]"
        >
          {props.children}
        </div>
      </div>
      <Show
        when={props.selecting}
        fallback={
          <Show when={!desktop() && props.onRefresh}>
            <Floating>
              <ActionBar page>
                {props.filters}
                {controls()}
              </ActionBar>
            </Floating>
          </Show>
        }
      >
        {props.selection}
      </Show>
    </>
  );
}

/** The selection bar, with All before what can be done with them, as the gallery's. */
export const SelectingBar = (props: {
  count: number;
  total: number;
  onAll: () => void;
  onDone: () => void;
  children?: JSX.Element;
}) => (
  <Floating>
    <SelectionBar
      inline
      count={props.count}
      total={props.total}
      onAll={() => props.onAll()}
      onExit={() => props.onDone()}
    >
      <Show when={props.count}>{props.children}</Show>
    </SelectionBar>
  </Floating>
);
