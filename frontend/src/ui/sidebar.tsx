import type { JSX } from "@solidjs/web";
import { createSignal, untrack } from "solid-js";

import { documentScroller } from "../lib/document-scroll";
import { hostBar } from "../lib/host";
import { desktop, wide } from "../lib/viewport";
import { Page } from "./page";
import { PullIndicator, usePullToRefresh } from "./pull-to-refresh";
import { Controls, type ToolbarSlots } from "./toolbar";

/** A list beside its detail, as Chat's and Iterate's: its search and controls on one row, then the list scrolling under them. */
export function SidebarList(
  props: ToolbarSlots & {
    /** The list's accessible name. */
    label: string;
    search: JSX.Element;
    children: JSX.Element;
    /** Below the list, such as a selection bar. */
    footer?: JSX.Element;
    onRefresh?: () => unknown | Promise<unknown>;
  },
) {
  const bar = untrack(wide) ? undefined : "top";
  const [nav, setNav] = createSignal<HTMLElement>();
  const pull = usePullToRefresh(
    () => (desktop() ? nav() : documentScroller()),
    () => props.onRefresh?.(),
    () => !props.onRefresh,
  );
  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2">
      <div ref={hostBar(bar)} class="flex shrink-0 items-center gap-1">
        {props.search}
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
    ref={[props.ref, hostBar("top")]}
    class="sticky top-(--shell-top) z-(--layer-raised) shrink-0 bg-background md:frosted"
  >
    <Page width={props.width} class="flex h-12 items-center gap-1">
      <span data-host="back" class="contents">
        {props.back}
      </span>
      <h2 data-host="title" class="min-w-0 flex-1 truncate text-base font-medium">
        {props.title}
      </h2>
      {props.children}
    </Page>
  </div>
);
