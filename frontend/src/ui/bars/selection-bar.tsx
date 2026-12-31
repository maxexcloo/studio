import { Portal } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { onCleanup, Show } from "solid-js";

import { fadeOutCopy } from "../../lib/screen/motion";
import { Button } from "../buttons/button";
import { Spinner } from "../marks/empty";
import { Icon } from "../marks/icon";
export { Ring, Tick } from "../marks/selection-marks";

/**
 * The selection bar's frame: Exit when given, the count, All when given and the bulk actions after
 * them, wrapping rather than scrolling. It floats over the page, or with `inline` over the foot of the
 * panel that holds the list, only as wide as what it holds.
 */
export function SelectionBar(props: {
  count: number;
  /** A bulk action is running, so the count is announced once it settles. */
  busy?: boolean;
  onExit?: () => void;
  /** Selects everything listed; `total` greys it once all of them are. */
  onAll?: () => void;
  /** Everything listed is still being read; a tight bar, without All, says so before its count. */
  all?: boolean;
  total?: number;
  inline?: boolean;
  /** One row across a phone: the count alone and no All, so the actions fit beside them. */
  tight?: boolean;
  children?: JSX.Element;
}) {
  const bar = (
    <div
      role="toolbar"
      aria-label="Selection"
      class={[
        "flex animate-rise items-center nest-bar border-border",
        props.tight ? "gap-0.5" : "flex-wrap gap-1",
        props.inline
          ? "pointer-events-auto mx-auto w-fit max-w-full shrink-0 bg-overlay"
          : "pointer-events-auto fixed inset-x-(--dock-inset) bottom-(--dock-bottom) bg-overlay md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2*(var(--content-inset)+var(--dock-inset)))] md:-translate-x-1/2",
      ]}
    >
      <Show when={props.onExit}>
        {(exit) => (
          <Button variant="ghost" label="Exit Selection" class="shrink-0" onClick={exit()}>
            <Icon of={X} />
          </Button>
        )}
      </Show>
      <span
        role="status"
        aria-busy={props.busy || props.all ? "true" : undefined}
        class="shrink-0 px-1 text-sm font-medium tabular-nums"
      >
        <Show when={props.tight && props.all}>
          <Spinner class="mr-1 inline-block" />
        </Show>
        {props.count}
        <span class={props.tight ? "sr-only" : undefined}> Selected</span>
      </span>
      <Show when={!props.tight && props.onAll}>
        {(all) => (
          <Button
            variant="ghost"
            size="sm"
            class="shrink-0"
            pending={props.all}
            disabled={props.total !== undefined && props.count >= props.total}
            onClick={() => all()()}
          >
            All
          </Button>
        )}
      </Show>
      {props.children}
    </div>
  );
  let layer: HTMLDivElement | undefined;
  onCleanup(() => fadeOutCopy(layer));
  return (
    <Show when={!props.inline} fallback={bar}>
      <Portal>
        {/* A container, so bar actions name themselves on a wide screen; as wide as the screen, so the bar sits where it would. */}
        <div ref={layer} class="pointer-events-none fixed inset-0 z-(--layer-dock) @container">
          {bar}
        </div>
      </Portal>
    </Show>
  );
}
