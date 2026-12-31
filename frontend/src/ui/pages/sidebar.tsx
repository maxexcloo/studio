import type { JSX } from "@solidjs/web";
import { createEffect, createSignal } from "solid-js";

import { leftAt, onLeave } from "../../lib/history/left";
import { desktop } from "../../lib/screen/viewport";
import { documentScroller, ownsWindow } from "../../lib/scroll/document-scroll";
import { Controls, type ToolbarSlots } from "../bars/toolbar";
import { Page } from "./page";
import { PullIndicator, usePullToRefresh } from "./pull-to-refresh";

/**
 * Keeps how far `el` is scrolled over a reload. It goes back as its content arrives, for three
 * seconds at most or until the reader takes over. Returns the undo.
 */
function keepScroll(key: string, el: HTMLElement) {
  const top = leftAt<number>(key);
  const forget = onLeave(key, () => el.scrollTop || undefined);
  if (!top) return forget;
  const until = performance.now() + 3000;
  let frame = 0;
  const settle = () => {
    el.scrollTo({ top, behavior: "instant" });
    if (Math.abs(el.scrollTop - top) > 1 && performance.now() < until)
      frame = requestAnimationFrame(settle);
  };
  frame = requestAnimationFrame(settle);
  const stop = () => cancelAnimationFrame(frame);
  const taken = ["touchstart", "wheel", "keydown", "pointerdown"];
  for (const type of taken) addEventListener(type, stop, { passive: true });
  return () => {
    stop();
    forget();
    for (const type of taken) removeEventListener(type, stop);
  };
}

/** A list beside its detail, as Chat's: its search and controls on one row, then the list scrolling under them. */
export function SidebarList(
  props: ToolbarSlots & {
    /** The list's accessible name. */
    label: string;
    /** What its scroll is kept under, which owns the window while it shows on a phone. */
    place: string;
    /** What it lists, as a toolbar's start. */
    start?: JSX.Element;
    search: JSX.Element;
    children: JSX.Element;
    /** Below the list, such as a selection bar. */
    footer?: JSX.Element;
    onRefresh?: () => unknown | Promise<unknown>;
  },
) {
  const [nav, setNav] = createSignal<HTMLElement>();
  const pull = usePullToRefresh(
    () => (desktop() ? nav() : documentScroller()),
    () => props.onRefresh?.(),
    () => !props.onRefresh,
  );
  createEffect(
    () => (desktop() ? nav() : ownsWindow(props.place) ? documentScroller() : undefined),
    (el) => (el ? keepScroll(props.place, el) : undefined),
  );
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div class="page-bar flex shrink-0 items-center gap-1">
        {props.start}
        <Controls {...props} />
      </div>
      <nav
        ref={setNav}
        aria-label={props.label}
        class="pane -mx-2 flex min-h-0 flex-1 flex-col px-2"
      >
        <PullIndicator
          distance={pull.distance()}
          ready={pull.ready()}
          refreshing={pull.refreshing()}
        />
        {props.children}
      </nav>
      {props.footer}
    </div>
  );
}

/** The detail's frosted header, held under the top bar: any Back, its title, then its actions. */
export const DetailHeader = (props: {
  title: JSX.Element;
  /** Before the title, such as a phone's Back. */
  back?: JSX.Element;
  children?: JSX.Element;
  width?: "full" | "reading";
  ref?: (el: HTMLDivElement) => void;
}) => (
  <div
    ref={props.ref}
    class="page-bar sticky top-(--shell-top) z-(--layer-raised) shrink-0 bg-background md:frosted"
  >
    <Page width={props.width} class="flex h-12 items-center gap-1">
      {props.back}
      <h2 class="min-w-0 flex-1 truncate text-base font-medium">{props.title}</h2>
      {props.children}
    </Page>
  </div>
);
