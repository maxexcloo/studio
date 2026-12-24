import type { JSX } from "@solidjs/web";
import { LayoutGrid, ListFilter, RefreshCw, SquareCheck } from "lucide";
import { createEffect, For, onCleanup, onSettled, Show, untrack } from "solid-js";

import { documentScroller, ownsWindow, scrollWithWindow } from "../../lib/document-scroll";
import { pinch } from "../../lib/pinch";
import { scrollsOnStatusTap } from "../../lib/status-tap";
import { tapToTop } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { CountBadge } from "../../ui/count-badge";
import { Icon } from "../../ui/icon";
import { ItemButtons, Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { SelectionBar } from "../../ui/selection-bar";
import { ShowMenu } from "../../ui/show-menu";
import { Toolbar } from "../../ui/toolbar";
import { Zoom } from "../../ui/zoom";
import { Bar, PILL, TAB } from "../shell/top-bar";
import { browsing } from "./open";

/** What scrolls a browser's content, given anything in it: the window on a phone, else its pane. */
export const scrollerOf = (el: Element | undefined) =>
  desktop()
    ? (el?.closest<HTMLElement>("[data-browse-scroller]") ?? undefined)
    : documentScroller();

/** Floats the selection bar over the foot of the content, in a thumb's reach. */
const Floating = (props: { children: JSX.Element }) => (
  <div
    data-browse-bar
    class="pointer-events-none @container absolute inset-x-0 bottom-(--dock-bottom) z-(--layer-raised) flex justify-center px-(--dock-inset) max-md:fixed [&>[role=toolbar]]:pointer-events-auto [&>[role=toolbar]]:max-w-full [&>[role=toolbar]]:flex-nowrap [&>[role=toolbar]]:frosted! [&>[role=toolbar]]:shadow-overlay!"
  >
    {props.children}
  </div>
);

/**
 * A browser's page under Studio's own top bar, with its own pages there, and the gallery's toolbar: Back, what it shows, where it
 * is looking (`start`) and that place's own actions, search and Filters, then Zoom, Sort, View,
 * Refresh and Select.
 * Phones scroll it with the window, desktop in its own pane.
 */
export function Frame(props: {
  /** Back through the browser's own trail, leading the row. */
  back?: JSX.Element;
  /** What it lists, a menu after Back, or atop View on a phone short of room. */
  show?: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
  /** Its own pages, in the top bar as Studio's. */
  pages?: Parameters<typeof BarTabs>[0];
  /** Where it is looking. */
  start?: JSX.Element;
  /** The search field, wide or opened over a phone's row; `onClear` empties it as Cancel leaves. */
  field?: (phone: boolean, done: () => void) => JSX.Element;
  onClear?: () => void;
  noun?: string;
  filters?: JSX.Element;
  /** What Filters has chosen, as chips after it on desktop. */
  chips?: JSX.Element;
  sort?: JSX.Element;
  /** The tiles' columns, which Zoom sets on desktop and a pinch steps; a feed has none. */
  columns?: number;
  onColumns?: (columns: number) => void;
  /** How it shows: View's rows, and a count of what they hide. */
  display?: () => MenuItem[];
  hiding?: number;
  /** The place's own actions, beside it: one as its icon, more in More. */
  place?: () => MenuItem[];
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
  // A phone, short of room, keeps Show atop View.
  const view = (): MenuItem[] => [
    ...(!desktop() && props.show
      ? [
          {
            label: "Show",
            icon: <Icon of={ListFilter} />,
            items: props.show.options.map((o) => ({
              label: o.label,
              checked: o.value === props.show!.value,
              onSelect: () => props.show!.onChange(o.value),
            })),
          },
        ]
      : []),
    ...(props.display?.() ?? []),
  ];
  const actions = () => props.place?.() ?? [];
  return (
    <>
      {/* The blur sits behind the header rather than on it, so a list the search opens blurs the page too. */}
      <header
        ref={tapToTop(scroller)}
        // Clips sideways, as the page stack does, so a button's touch target past the screen's edge adds no scroll.
        class="sticky top-0 z-(--layer-dock) shrink-0 overflow-x-clip before:absolute before:inset-0 before:-z-1 before:frosted max-md:pt-[env(safe-area-inset-top)]"
      >
        <Bar>
          <Show when={props.pages}>{(pages) => <BarTabs {...pages()} />}</Show>
        </Bar>
        <Show when={props.onRefresh}>
          <div class="px-(--page-inset)">
            <Toolbar
              placed
              noun={props.noun ?? ""}
              field={props.field}
              onQ={props.field && (() => props.onClear?.())}
              start={
                <>
                  {props.back}
                  <Show when={desktop() && props.show}>{(show) => <ShowMenu {...show()} />}</Show>
                  {props.start}
                  {/* The place's own actions sit beside it: one as its icon, more in More. */}
                  <Show
                    when={actions().length > 1}
                    fallback={
                      <For each={actions()} keyed={(a) => a.label}>
                        {(a) => <Action item={a()} />}
                      </For>
                    }
                  >
                    <Menu label="More" items={actions} trigger={(p) => <MoreButton {...p} />} />
                  </Show>
                </>
              }
              filters={props.filters}
              after={<Show when={desktop()}>{props.chips}</Show>}
              zoom={
                <Show when={desktop() && props.columns}>
                  {(columns) => (
                    <Zoom class="mx-2" columns={columns()} onChange={(n) => props.onColumns?.(n)} />
                  )}
                </Show>
              }
              sort={props.sort}
              tools={
                <>
                  <Show when={view().length}>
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
                  {/* Refresh and Select always end the row. */}
                  <Button
                    variant="ghost"
                    label="Refresh"
                    pending={props.refreshing}
                    onClick={() => props.onRefresh?.()}
                  >
                    <Icon of={RefreshCw} />
                  </Button>
                </>
              }
              select={
                <Button
                  variant="ghost"
                  label="Select"
                  aria-pressed={props.selecting ? "true" : "false"}
                  onClick={() => props.onSelecting?.()}
                >
                  <Icon of={SquareCheck} />
                </Button>
              }
            />
          </div>
        </Show>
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
}) {
  const at = () => props.options.findIndex((o) => o.value === props.value);
  return (
    <nav aria-label={props.label} class="justify-self-center">
      <div class={`tabs__list-container ${PILL}`}>
        <div class="tabs__list" data-orientation="horizontal">
          <span
            class={`tabs__indicator transition-transform duration-(--duration-settle) ease-(--ease-spring) top-(--nest-inset) start-(--nest-inset) ${TAB}`}
            style={{ transform: `translateX(${at() * 100}%)` }}
          />
          <For each={props.options}>
            {(o) => (
              <button
                type="button"
                onClick={() => props.onChange(o.value)}
                aria-label={o.label}
                title={o.label}
                aria-current={o.value === props.value ? "page" : undefined}
                data-selected={o.value === props.value ? "" : undefined}
                class={`tabs__tab relative shrink-0 px-0 ${TAB}`}
              >
                <Icon of={o.icon} class="size-5" />
              </button>
            )}
          </For>
        </div>
      </div>
    </nav>
  );
}

/** One action as its icon, opening its choices where it has them, such as Add to Feed. */
const Action = (props: { item: MenuItem }) => (
  <Show when={props.item.items} fallback={<ItemButtons items={[props.item]} />}>
    {(items) => (
      <Menu
        label={props.item.label}
        items={items()}
        trigger={(p) => (
          <Button {...p} variant="ghost" label={props.item.label}>
            {props.item.icon}
          </Button>
        )}
      />
    )}
  </Show>
);
