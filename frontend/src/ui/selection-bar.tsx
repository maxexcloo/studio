import { Portal } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import { ChevronDown, X } from "lucide";
import { Show } from "solid-js";

import { Button } from "./button";
import { Icon } from "./icon";
import { Menu, type MenuItem } from "./menu";

/**
 * The selection bar's frame: Exit, the count, the Select menu and the bulk actions after them.
 * It floats over the page, or with `inline` sits in the panel that holds the list.
 */
export function SelectionBar(props: {
  count: number;
  onExit: () => void;
  select: MenuItem[];
  inline?: boolean;
  children?: JSX.Element;
}) {
  const bar = (
    <div
      role="toolbar"
      aria-label="Selection"
      class={[
        "flex items-center gap-1 overflow-x-auto overscroll-x-contain rounded-lg border border-border bg-overlay p-1.5 [scrollbar-width:none]",
        props.inline
          ? "shrink-0 flex-wrap"
          : "fixed bottom-(--safe-bottom) inset-x-2 z-30 shadow-(--overlay-shadow) md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2rem)] md:-translate-x-1/2",
      ]}
      style={{ animation: "rise 250ms var(--ease-spring)" }}
    >
      <Button variant="ghost" label="Exit Selection" class="shrink-0" onClick={props.onExit}>
        <Icon of={X} />
      </Button>
      <span class="shrink-0 px-1 text-sm font-medium tabular-nums">{props.count} Selected</span>
      <Menu
        label="Select"
        placement="top-start"
        items={props.select}
        trigger={(p) => (
          <Button {...p} variant="ghost" size="sm" class="shrink-0">
            Select
            <Icon of={ChevronDown} />
          </Button>
        )}
      />
      {props.children}
    </div>
  );
  return (
    <Show when={!props.inline} fallback={bar}>
      <Portal>{bar}</Portal>
    </Show>
  );
}
