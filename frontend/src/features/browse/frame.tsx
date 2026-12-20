import type { JSX } from "@solidjs/web";
import { ArrowDownUp, RefreshCw, Search, SquareCheck, X } from "lucide";
import { createEffect, onCleanup, onSettled, Show, untrack } from "solid-js";

import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/document-scroll";
import { scrollsOnStatusTap } from "../../lib/status-tap";
import { scrollTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { ActionBar } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { NoticeSlot } from "../../ui/notice-slot";
import { SelectionBar } from "../../ui/selection-bar";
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
    class="pointer-events-none @container absolute inset-x-0 bottom-(--dock-bottom) z-(--layer-raised) flex justify-center px-(--dock-inset) max-md:fixed [&>[role=toolbar]]:pointer-events-auto [&>[role=toolbar]]:bg-(--surface-translucent)! [&>[role=toolbar]]:shadow-overlay! [&>[role=toolbar]]:backdrop-blur-(--blur-surface)"
  >
    {props.children}
  </div>
);

/**
 * A browser's page under a header of two lines at most: Studio's mark, the search and Back to
 * Studio, then where it is (`strip`). The controls (`tools`, then Select and Refresh) end the second
 * line on desktop; phones float them over the foot of the content, where the selection bar takes
 * their place. Phones scroll it with the window, desktop in its own pane.
 */
export function Frame(props: {
  search?: JSX.Element;
  strip?: JSX.Element;
  tools?: JSX.Element;
  /** A column beside the content on desktop, scrolling on its own. */
  rail?: JSX.Element;
  selecting?: boolean;
  onSelecting?: () => void;
  onRefresh?: () => void;
  /** The selection bar, shown while selecting. */
  selection?: JSX.Element;
  children: JSX.Element;
}) {
  let pane: HTMLDivElement | undefined, field: HTMLDivElement | undefined;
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
  // Native, as iOS sends no delegated click to a non-interactive element.
  const tapToTop = (el: HTMLElement) =>
    el.addEventListener("click", (e) => {
      if (!(e.target as Element).closest("button, a, input, form, [role=radiogroup]"))
        scrollTop(scroller());
    });
  const select = () => (
    <Button
      variant={props.selecting ? "secondary" : "ghost"}
      label="Select"
      aria-pressed={props.selecting ? "true" : "false"}
      onClick={() => props.onSelecting?.()}
    >
      <Icon of={SquareCheck} />
    </Button>
  );
  const refresh = () => (
    <Button variant="ghost" label="Refresh" onClick={() => props.onRefresh?.()}>
      <Icon of={RefreshCw} />
    </Button>
  );
  return (
    <>
      {/* The blur sits behind the header rather than on it, so a list the search opens blurs the page too. */}
      <header
        ref={tapToTop}
        class="sticky top-0 z-(--layer-dock) shrink-0 px-(--page-inset) before:absolute before:inset-0 before:-z-1 before:bg-(--surface-translucent) before:backdrop-blur-(--blur-surface) before:backdrop-saturate-150 max-md:pt-[env(safe-area-inset-top)]"
      >
        <div data-line class="flex min-h-14 items-center gap-2">
          <Wordmark />
          <div ref={field} class="flex min-w-0 flex-1 items-center">
            <NoticeSlot class="flex-1">{props.search}</NoticeSlot>
          </div>
          <Button
            variant="ghost"
            label="Back to Studio"
            class="-mr-2"
            onClick={() => setBrowsing(undefined)}
          >
            <Icon of={X} />
          </Button>
        </div>
        <div data-line class="@container flex min-h-12 items-center gap-2 pb-1">
          <div class="flex min-w-0 flex-1 items-center gap-2 md:overflow-x-auto md:py-0.5 md:[scrollbar-width:none]">
            {props.strip}
          </div>
          <Show when={desktop() && props.onRefresh}>
            <div class="flex shrink-0 items-center gap-1">
              {props.tools}
              {select()}
              {refresh()}
            </div>
          </Show>
        </div>
      </header>
      <div class="flex min-h-0 flex-1">
        <Show when={desktop() && props.rail}>
          <aside class="w-60 shrink-0 overflow-y-auto overscroll-contain px-2 pb-6">
            {props.rail}
          </aside>
        </Show>
        <div
          ref={pane}
          data-browse-scroller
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
                {props.tools}
                {select()}
                <Button
                  variant="ghost"
                  label="Search"
                  onClick={() => field?.querySelector("input")?.focus({ preventScroll: true })}
                >
                  <Icon of={Search} />
                </Button>
                {refresh()}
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

/** Every sort in one menu behind an icon, for a phone's bar. */
export const SortButton = (props: { items: MenuItem[] }) => (
  <Menu
    label="Sort"
    placement="top-end"
    items={props.items}
    trigger={(p) => (
      <Button {...p} variant="ghost" label="Sort">
        <Icon of={ArrowDownUp} />
      </Button>
    )}
  />
);

/** The selection bar, with All, or None once all are chosen, before what can be done with them. */
export const SelectingBar = (props: {
  count: number;
  total: number;
  onAll: () => void;
  onNone: () => void;
  onDone: () => void;
  children?: JSX.Element;
}) => (
  <Floating>
    <SelectionBar inline count={props.count} onExit={() => props.onDone()}>
      <Button
        variant="ghost"
        size="sm"
        class="shrink-0"
        onClick={() => (props.count < props.total ? props.onAll() : props.onNone())}
      >
        {props.count < props.total ? "All" : "None"}
      </Button>
      <Show when={props.count}>{props.children}</Show>
    </SelectionBar>
  </Floating>
);
