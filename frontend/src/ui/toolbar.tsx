import type { JSX } from "@solidjs/web";
import { Search, X } from "lucide";
import { createMemo, createSignal, omit, Show, untrack } from "solid-js";

import { hostBar } from "../lib/host";
import { desktop, hosted } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";
import { SearchField } from "./text-field";

/** A toolbar's controls by role; `Views` and `Actions` put them in Studio's one order. */
export type ToolbarSlots = {
  sort?: JSX.Element;
  filters?: JSX.Element;
  /** Zoom, or a View menu holding it. */
  zoom?: JSX.Element;
  select?: JSX.Element;
  /** The screen's own tools, such as Display or Duplicates. */
  tools?: JSX.Element;
  /** Import or Upload, or the section's own actions in `⋯`, directly left of the main button. */
  imports?: JSX.Element;
  /** New, or an action in words such as Delete All; last. */
  primary?: JSX.Element;
};

/** The right-hand controls: Zoom leads, then Sort, Select, tools, imports (or their ⋯) and the primary action. */
export const Actions = (props: ToolbarSlots) => (
  <>
    {props.zoom}
    {props.sort}
    {props.select}
    {props.tools}
    {props.imports}
    {props.primary}
  </>
);

/** A row's controls after its search, for rows with no room for a gap between them. */
export const Controls = (props: ToolbarSlots) => (
  <>
    {props.filters}
    <Actions {...props} />
  </>
);

/**
 * A page's or section's toolbar: what it is (`start`), its search and filters on the left, and on the
 * right Zoom, Sort and its actions, on desktop and phone alike. On phones search is an icon that opens
 * the field over the row with a Cancel, and the action in words wraps under it. A screen without a list to search leaves out `onQ`.
 */
export function Toolbar(
  props: ToolbarSlots & {
    start?: JSX.Element;
    /** How many are listed, such as `121 LoRAs`; a phone or narrow row has no room for it. */
    count?: string;
    /** After the views, such as active filters. */
    after?: JSX.Element;
    q?: string;
    onQ?: (q: string) => void;
    /**
     * A search of the screen's own in place of the plain field, wide or opened over a phone's row,
     * which `done` gives back; `onQ("")` clears it.
     */
    field?: (phone: boolean, done: () => void) => JSX.Element;
    noun: string;
    /** Greys search, as while there is nothing to search. */
    searchDisabled?: boolean;
    /** Takes what opens search: focusing the field on a wide screen, else the phone's search row. */
    opener?: (open: () => void) => void;
    /** Held in place by its parent, as the gallery's with its chips; else it sticks under the layer's header. */
    placed?: boolean;
    class?: string;
  },
) {
  const [searching, setSearching] = createSignal(false);
  const primary = createMemo(() => props.primary);
  const rest = omit(props, "primary");
  let input: HTMLInputElement | undefined;
  // The app's own bar holds a phone's plain search, which stands here unseen to take its words.
  const native = () => hosted && !desktop() && !props.field;
  const searchOpen = () => !desktop() && !native() && !!props.onQ && (searching() || !!props.q);
  const openSearch = () => {
    setSearching(true);
    requestAnimationFrame(() => input?.focus());
  };
  const closeSearch = () => {
    props.onQ?.("");
    setSearching(false);
  };
  untrack(() => props.opener)?.(() => (desktop() ? input?.focus() : openSearch()));
  const field = (onQ: (q: string) => void, phone: boolean) =>
    props.field ? (
      <div class={phone ? "flex min-w-0 flex-1" : "mr-1 flex w-72 min-w-32"}>
        {props.field(phone, () => {
          if (!props.q) setSearching(false);
        })}
      </div>
    ) : (
      <SearchField
        ref={(el) => (input = el)}
        class={phone ? "min-w-0 flex-1" : "mr-1 w-72 min-w-32"}
        label={`Search ${props.noun}`}
        autofocus={phone}
        disabled={props.searchDisabled}
        value={props.q ?? ""}
        onChange={onQ}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            if (!props.q) setSearching(false);
            (e.currentTarget as HTMLInputElement).blur();
          }
          if (e.key === "Enter" && !props.q) setSearching(false);
        }}
      />
    );
  return (
    <div
      data-host-row
      class={[
        !props.placed && [
          "sticky top-(--layer-header) z-(--layer-raised) -mx-(--page-inset) px-(--page-inset)",
          desktop() ? "bg-overlay" : "bg-background",
        ],
        props.class,
      ]}
    >
      {/* On a phone the action in words keeps them, wrapping under the row where both don't fit. */}
      <div
        class={[
          "@container flex items-center gap-x-1 md:gap-x-2",
          // A layer sets both where the bar shares its header's row (`ui/layer.tsx`).
          desktop()
            ? "h-[var(--toolbar-height,calc(var(--spacing)*14))] pr-(--toolbar-end)"
            : "min-h-12 flex-wrap",
        ]}
      >
        <div
          class={[
            "flex min-h-12 flex-1 items-center gap-1 md:gap-3",
            !desktop() && primary() ? "min-w-fit" : "min-w-0",
          ]}
        >
          {props.start}
          <div
            class={[
              "flex items-center gap-1 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1",
              // Search gives way before what follows it, such as active filters.
              desktop() ? "min-w-0 shrink-[4]" : "shrink-0",
            ]}
          >
            <Show when={props.onQ}>
              {(onQ) => (
                <Show
                  when={desktop() || native()}
                  fallback={
                    <Button
                      variant={searchOpen() ? "accent" : "ghost"}
                      label={`Search ${props.noun}`}
                      title={props.q ? `Search ${props.noun}: ${props.q}` : undefined}
                      aria-expanded={searchOpen() ? "true" : "false"}
                      disabled={props.searchDisabled}
                      onClick={() => (searchOpen() ? closeSearch() : openSearch())}
                    >
                      <Icon of={Search} />
                    </Button>
                  }
                >
                  {native() ? (
                    <div ref={hostBar("top")}>{field(onQ(), false)}</div>
                  ) : (
                    field(onQ(), false)
                  )}
                </Show>
              )}
            </Show>
            {props.filters}
          </div>
          <Show when={desktop() && props.count}>
            {(count) => (
              <span class="shrink-0 text-sm whitespace-nowrap text-muted tabular-nums @max-2xl:hidden">
                {count()}
              </span>
            )}
          </Show>
          {props.after}
        </div>
        <div class="flex shrink-0 items-center gap-1 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1">
          <Actions {...rest} />
        </div>
        <div class={["ml-auto flex shrink-0 items-center empty:hidden", !desktop() && "min-h-12"]}>
          {primary()}
        </div>
      </div>
      <Show when={searchOpen()}>
        <div class="flex items-center gap-1 pb-2 animate-view-enter">
          {field(props.onQ!, true)}
          <Button variant="ghost" label="Close Search" onClick={closeSearch}>
            <Icon of={X} />
          </Button>
        </div>
      </Show>
    </div>
  );
}
