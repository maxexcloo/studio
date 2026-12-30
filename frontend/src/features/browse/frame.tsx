import type { JSX } from "@solidjs/web";
import { ArrowLeft, Layers, LayoutGrid, SquareCheck } from "lucide";
import { createEffect, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";

import { StudioError } from "../../api/client";
import { browsing } from "../../app/browse/browsing";
import { Bar } from "../../app/pages/slots";
import { pinch } from "../../lib/gestures/pinch";
import { tapToTop } from "../../lib/gestures/taps";
import { useBack } from "../../lib/history/back";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { scrollsOnStatusTap } from "../../lib/scroll/status-tap";
import { SelectionBar } from "../../ui/bars/selection-bar";
import { Toolbar } from "../../ui/bars/toolbar";
import { Zoom } from "../../ui/bars/zoom";
import { Button, CountBadge } from "../../ui/buttons/button";
import { NAV_TAB, NavPill } from "../../ui/buttons/tab-indicator";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { PullIndicator, usePullToRefresh } from "../../ui/pages/pull-to-refresh";
import { DeckUndo } from "../gallery/review/deck-undo";
import { browseSwipe } from "./browse-swipe";

/** What scrolls a browser's content, given anything in it: the window on a phone, else its pane. */
export const scrollerOf = (el: Element | undefined) =>
  desktop()
    ? (el?.closest<HTMLElement>("[data-browse-scroller]") ?? undefined)
    : documentScroller();

/** Floats the selection bar over the foot of the content, in a thumb's reach. */
const Floating = (props: { children: JSX.Element }) => (
  <div
    data-browse-bar
    class="pointer-events-none @container absolute inset-x-0 bottom-(--dock-bottom) z-(--layer-raised) flex justify-center px-(--dock-inset) max-md:fixed [&>[role=toolbar]]:pointer-events-auto [&>[role=toolbar]]:max-w-full [&>[role=toolbar]]:flex-nowrap [&>[role=toolbar]]:bg-overlay! [&>[role=toolbar]]:shadow-raised!"
  >
    {props.children}
  </div>
);

/**
 * A browser's page under Studio's own top bar, with its own pages there, and the gallery's toolbar: Back, what it shows, where it
 * is looking (`start`), Filters and search, then Zoom, Sort, View,
 * Refresh and Select.
 * Phones scroll it with the window, desktop in its own pane.
 */
export function Frame(props: {
  /** Back through the browser's own trail, leading the row. */
  back?: JSX.Element;
  /** Its own pages, in the top bar as Studio's. */
  pages?: Parameters<typeof BarTabs>[0];
  /** Where it is looking. */
  start?: JSX.Element;
  /** The search field, wide or opened over a phone's row; `onClear` empties it as Cancel leaves. */
  field?: (phone: boolean, done: () => void) => JSX.Element;
  /** The active search query, so phones keep the search row open and highlight Search while a query is applied. */
  q?: string;
  onClear?: () => void;
  noun?: string;
  filters?: JSX.Element;
  /** What Filters has chosen, as chips after search on desktop and under the toolbar on phones. */
  chips?: JSX.Element;
  sort?: JSX.Element;
  /** The tiles' columns, which Zoom sets on desktop and a pinch steps; a feed has none. */
  columns?: number;
  onColumns?: (columns: number) => void;
  /** How it shows: View's rows, and a count of what they hide. */
  display?: () => MenuItem[];
  hiding?: number;
  selecting?: boolean;
  onSelecting?: () => void;
  /** Review swipe deck toggle, offered on media listings. */
  reviewing?: boolean;
  onReview?: () => void;
  /** Undo for the active Review deck, placed beside Places as in Gallery Review. */
  onUndo?: () => void;
  onRefresh?: () => void;
  /** Whether a refresh is under way, which its button shows. */
  refreshing?: boolean;
  /** The selection bar, shown while selecting. */
  selection?: JSX.Element;
  children: JSX.Element;
}) {
  const [pane, setPane] = createSignal<HTMLDivElement>();
  let indicator: HTMLElement | undefined;
  let swipe: ReturnType<typeof browseSwipe> | undefined;
  let fingers = 0;
  let pinching = false;
  const scroller = () => (desktop() ? pane() : documentScroller());
  const pull = usePullToRefresh(
    scroller,
    () => props.onRefresh?.(),
    () => !props.onRefresh || !!props.reviewing,
  );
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
  onCleanup(() => {
    release?.();
    swipe?.destroy();
  });
  // Two fingers, or Ctrl or Cmd with the wheel, step the tiles' size, as in the gallery.
  // oxlint-disable-next-line solid/reactivity
  const zoom = pinch((bigger) => {
    if (props.columns) props.onColumns?.(props.columns + (bigger ? -1 : 1));
  });
  const down = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") {
      if (e.isPrimary) {
        fingers = 1;
        pinching = false;
      } else {
        fingers++;
      }
    }
    if (zoom.down(e)) {
      pinching = true;
      swipe?.cancel();
    }
  };
  const lift = (e: PointerEvent) => {
    zoom.lift(e);
    if (e.pointerType !== "mouse") {
      fingers = Math.max(0, fingers - 1);
      if (fingers === 0) pinching = false;
    }
  };
  const view = (): MenuItem[] => {
    const items = props.display?.() ?? [];
    // On phones, Review sits in View's Layout section so the toolbar keeps its 6-button budget.
    if (desktop() || !props.onReview) return items;
    const toggle = props.onReview;
    const row: MenuItem = { label: "Review", checked: false, onSelect: () => toggle() };
    const next = items.findIndex((item, i) => i > 0 && item.section);
    return next >= 0 ? [...items.slice(0, next), row, ...items.slice(next)] : [...items, row];
  };
  return (
    <>
      {/* Its ground reaches a little past the screen's top, which an iPhone's scroll by parts of a pixel would show. */}
      <header
        ref={tapToTop(scroller)}
        // Clips sideways, as the page stack does, so a button's touch target past the screen's edge adds no scroll.
        class="sticky top-0 z-(--layer-dock) shrink-0 overflow-x-clip before:absolute before:inset-x-0 before:-top-1 before:bottom-0 before:-z-1 before:border-b before:border-separator before:bg-background max-md:pt-[env(safe-area-inset-top)]"
      >
        <Bar>
          <Show when={props.pages}>
            {(pages) => <BarTabs {...pages()} indicatorRef={(el) => (indicator = el)} />}
          </Show>
        </Bar>
        <Show when={props.onRefresh}>
          <div class="px-(--page-inset)">
            <Toolbar
              placed
              noun={props.noun ?? ""}
              q={props.q}
              field={props.field}
              onQ={props.field && (() => props.onClear?.())}
              start={
                <>
                  {props.back}
                  {props.start}
                  <Show when={props.reviewing}>
                    <DeckUndo run={props.onUndo} />
                  </Show>
                </>
              }
              filters={props.filters}
              after={<Show when={desktop() && !props.reviewing}>{props.chips}</Show>}
              zoom={
                <Show when={desktop() && !props.reviewing && props.columns}>
                  {(columns) => (
                    <Zoom class="mx-2" columns={columns()} onChange={(n) => props.onColumns?.(n)} />
                  )}
                </Show>
              }
              sort={props.sort}
              tools={
                <>
                  <Show when={!props.reviewing && view().length}>
                    <Menu
                      label="View"
                      items={view}
                      trigger={(p) => (
                        <Button {...p} variant="ghost" label="View" class="relative">
                          <Icon of={LayoutGrid} />
                          <Show when={props.hiding}>{(n) => <CountBadge count={n()} />}</Show>
                        </Button>
                      )}
                    />
                  </Show>
                  <Show
                    when={
                      props.onReview && (desktop() || props.reviewing) ? props.onReview : undefined
                    }
                  >
                    {(toggle) => (
                      <Button
                        variant="ghost"
                        label="Review"
                        aria-pressed={props.reviewing ? "true" : "false"}
                        onClick={() => toggle()()}
                      >
                        <Icon of={Layers} />
                      </Button>
                    )}
                  </Show>
                </>
              }
              select={
                <Show when={!props.reviewing}>
                  <Button
                    variant="ghost"
                    label="Select"
                    aria-pressed={props.selecting ? "true" : "false"}
                    onClick={() => props.onSelecting?.()}
                  >
                    <Icon of={SquareCheck} />
                  </Button>
                </Show>
              }
            />
            <Show when={!desktop() && !props.reviewing}>{props.chips}</Show>
          </div>
        </Show>
      </header>
      <div class="flex min-h-0 flex-1 overflow-x-clip">
        <div
          ref={(el) => {
            setPane(el);
            swipe = browseSwipe(el, () => props.pages, {
              indicator: () => indicator,
              disabled: () => pinching || !!props.reviewing,
            });
          }}
          data-browse-scroller
          onPointerDown={(e) => {
            if (!props.reviewing) down(e);
          }}
          onPointerMove={(e) => {
            if (!props.reviewing) zoom.move(e);
          }}
          onPointerUp={(e) => {
            if (!props.reviewing) lift(e);
          }}
          onPointerCancel={(e) => {
            if (!props.reviewing) lift(e);
          }}
          onWheel={(e) => {
            if (!props.reviewing) zoom.wheel(e);
          }}
          class={
            props.reviewing
              ? "flex min-h-96 flex-1 flex-col overflow-clip"
              : [
                  "pane isolate flex flex-1 flex-col px-(--media-inset) pt-1 pb-[calc(var(--dock-clear)+2rem)]",
                  { "touch-pan-y": (props.pages?.options.length ?? 0) > 1 },
                ]
          }
        >
          <PullIndicator
            distance={pull.distance()}
            ready={pull.ready()}
            refreshing={pull.refreshing() || !!props.refreshing}
          />
          {props.children}
        </div>
      </div>
      <Show when={props.selecting}>{props.selection}</Show>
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
      {/* As tall as the bar's actions, so choosing the first item never changes its height. */}
      <span class="ml-auto h-12 @max-xs:h-11" />
      <Show when={props.count}>{props.children}</Show>
    </SelectionBar>
  </Floating>
);

/**
 * A browser's own pages in the top bar's pill, as Studio's are there: each its icon, named by its
 * tooltip, the one shown circled.
 */
export function BarTabs<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: string; icon: typeof LayoutGrid }[];
  onChange: (value: T) => void;
  indicatorRef?: (el: HTMLElement) => void;
}) {
  const at = () => props.options.findIndex((o) => o.value === props.value);
  return (
    <NavPill label={props.label} index={at()} indicatorRef={props.indicatorRef}>
      <For each={props.options}>
        {(o) => (
          <button
            type="button"
            onClick={() => props.onChange(o.value)}
            aria-label={o.label}
            title={o.label}
            aria-current={o.value === props.value ? "page" : undefined}
            data-selected={o.value === props.value ? "" : undefined}
            class={`tabs__tab relative shrink-0 px-0 ${NAV_TAB}`}
          >
            <Icon of={o.icon} class="size-5" />
          </button>
        )}
      </For>
    </NavPill>
  );
}

/** One address gone through, whose history entry Back takes before leaving Browse. */
export function Step(props: { back: () => void }) {
  useBack(
    () => true,
    () => props.back(),
  );
  return null;
}

/**
 * Back along a browser's own trail: always there on desktop, so nothing moves once there is somewhere
 * to go back to; a phone's narrow toolbar shows it only then.
 */
export const BackButton = (props: { steps: number; onBack: () => void }) => (
  <Show when={desktop() || props.steps}>
    <Button
      variant="ghost"
      label="Back"
      class="shrink-0"
      disabled={!props.steps}
      onClick={() => props.onBack()}
    >
      <Icon of={ArrowLeft} />
    </Button>
  </Show>
);

/** A source still loading, or its error message and Try Again once it failed, such as Civitai rate-limiting or Redlib answering 502. */
export function Pending(props: {
  what: string;
  query: { isError: boolean; error?: unknown; refetch: () => unknown };
}) {
  const message = () => {
    const err = props.query.error;
    if (err instanceof StudioError && err.message) {
      const text = err.message.trim();
      return /[.!?]$/.test(text) ? text : `${text}.`;
    }
    return `Couldn't load ${props.what}.`;
  };
  return (
    <Show when={props.query.isError} fallback={<LoadingState label={`Loading ${props.what}`} />}>
      <Empty
        action={
          <Button variant="secondary" onClick={() => void props.query.refetch()}>
            Try Again
          </Button>
        }
      >
        {message()}
      </Empty>
    </Show>
  );
}
