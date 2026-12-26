import type { JSX } from "@solidjs/web";

import { Page } from "./page";
import { Controls, type ToolbarSlots } from "./toolbar";

/** A list beside its detail, as Chat's and Iterate's: its search and controls on one row, then the list scrolling under them. */
export const SidebarList = (
  props: ToolbarSlots & {
    /** The list's accessible name. */
    label: string;
    search: JSX.Element;
    children: JSX.Element;
    /** Below the list, such as a selection bar. */
    footer?: JSX.Element;
  },
) => (
  <div class="flex min-h-0 flex-1 flex-col gap-2">
    <div class="flex shrink-0 items-center gap-1">
      {props.search}
      <Controls {...props} />
    </div>
    <nav aria-label={props.label} class="pane -mx-2 flex min-h-0 flex-1 flex-col px-2">
      {props.children}
    </nav>
    {props.footer}
  </div>
);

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
    class="sticky top-(--shell-top) z-(--layer-raised) shrink-0 bg-background md:frosted"
  >
    <Page width={props.width} class="flex h-12 items-center gap-1">
      {props.back}
      <h2 class="min-w-0 flex-1 truncate text-base font-medium">{props.title}</h2>
      {props.children}
    </Page>
  </div>
);
