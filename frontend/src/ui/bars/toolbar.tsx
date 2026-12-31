import type { JSX } from "@solidjs/web";
import { Search, X } from "lucide";
import { createContext, createMemo, createSignal, omit, Show, untrack, useContext } from "solid-js";

import { desktop, wide } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { SearchField } from "../fields/text-field";
import { Icon } from "../marks/icon";
import { Menu } from "../menus/menu";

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

/** A whole row's controls, its search after Filters, for rows with no room for a gap between them. */
export const Controls = (props: ToolbarSlots & { search: JSX.Element }) => (
  <>
    {props.filters}
    {props.search}
    <Actions {...props} />
  </>
);

/** A Settings section's title, which leads its toolbar's row on a wide screen; a phone's header names it. */
export const SectionTitle = createContext<(() => string) | null>(null);

export const SectionHeading = (props: { children: string }) => (
  <h2 class="mr-2 hidden shrink-0 text-lg font-medium md:block">{props.children}</h2>
);

/**
 * A page's or section's toolbar: what it is (`start`), Filters then its search on the left, and on
 * the right Zoom, Sort and its actions, on desktop and phone alike. On phones search is an icon that opens
 * the field as a second row with a ×, and the action in words wraps under the first; Settings' search is that
 * icon on any screen narrower than `lg:` too. A screen without a list to search leaves out `onQ`.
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
     * A search of the screen's own in place of the plain field, wide or opened as a phone's second row,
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
  const title = useContext(SectionTitle);
  const primary = createMemo(() => props.primary);
  const rest = omit(props, "primary");
  let input: HTMLInputElement | undefined;
  // Beside a section's title and the list of sections, a narrower screen has no room for the field.
  const roomy = () => desktop() && (!title || wide());
  const searchOpen = () => !roomy() && !!props.onQ && (searching() || !!props.q);
  const openSearch = () => {
    setSearching(true);
    requestAnimationFrame(() => input?.focus());
  };
  const closeSearch = () => {
    props.onQ?.("");
    setSearching(false);
  };
  untrack(() => props.opener)?.(() => (roomy() ? input?.focus() : openSearch()));
  const field = (onQ: (q: string) => void, phone: boolean) =>
    props.field ? (
      <div class={phone ? "flex min-w-0 flex-1" : "flex w-72 min-w-32"}>
        {props.field(phone, () => {
          if (!props.q) setSearching(false);
        })}
      </div>
    ) : (
      <SearchField
        ref={(el) => (input = el)}
        class={
          phone
            ? "min-w-0 flex-1"
            : `w-72 ${props.count ? "min-w-24 @min-[43rem]:min-w-40" : "min-w-32"}`
        }
        label={`Search ${props.noun}`}
        autofocus={phone}
        disabled={props.searchDisabled}
        // A phone's row ends in Close Search, which clears it too.
        clearable={!phone}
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
      data-section-toolbar={title ? "" : undefined}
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
          // A layer sets both where the bar shares its header's row (`ui/pages/settings-frame.tsx`).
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
          <Show when={title?.()}>{(name) => <SectionHeading>{name()}</SectionHeading>}</Show>
          {props.start}
          <div
            class={[
              "flex items-center gap-1 md:gap-2 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1",
              // Search gives way before what follows it, such as active filters, and beside a count down to
              // its least width (with Filters) before that loses a word: enough for its own words, where the row has room.
              !desktop()
                ? "shrink-0"
                : props.count
                  ? "min-w-35 shrink-[10000] @min-[43rem]:min-w-51 pointer-coarse:min-w-37 pointer-coarse:@min-[43rem]:min-w-53"
                  : "min-w-0 shrink-[4]",
            ]}
          >
            {props.filters}
            <Show when={props.onQ}>
              {(onQ) => (
                <Show
                  when={roomy()}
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
                  {field(onQ(), false)}
                </Show>
              )}
            </Show>
          </div>
          <Show when={desktop() && props.count}>
            {(count) => (
              // Gives way once search is at its least: without room for it whole, what it counts wraps past
              // the one line shown, leaving the number.
              <span
                title={count()}
                class="flex h-5 min-w-[3ch] overflow-hidden text-sm whitespace-nowrap text-muted tabular-nums"
              >
                <span class="shrink-0">{count().split(" ")[0]}</span>
                <span class="flex min-w-0 flex-wrap">
                  <span class="h-5 w-px" />
                  <span class="pl-1">{count().split(" ").slice(1).join(" ")}</span>
                </span>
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

/** A toolbar's named menu at its start, as Show's: the label at the toolbar's size, its padding tight. */
export const SHOW_TRIGGER =
  "-ml-2 min-w-0 gap-1 pl-2! pr-1! text-base font-medium md:shrink-0 md:gap-1.5 md:px-2! md:text-sm";

/**
 * What a list shows, as the gallery's View: a menu at the toolbar's start naming the choice, All
 * (`""`) first. Filters keep the metadata.
 */
export const ShowMenu = (props: {
  label?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) => (
  <Menu
    label={props.label ?? "Show"}
    placement="bottom-start"
    items={() =>
      props.options.map((o) => ({
        label: o.label,
        checked: o.value === props.value,
        onSelect: () => props.onChange(o.value),
      }))
    }
    trigger={(p) => (
      <Button {...p} variant="ghost" menu class={[SHOW_TRIGGER, "shrink-0"]}>
        <span class="truncate">
          {props.options.find((o) => o.value === props.value)?.label ?? "All"}
        </span>
      </Button>
    )}
  />
);
