import type { JSX } from "@solidjs/web";
import { Search } from "lucide";
import { createSignal, Show, untrack } from "solid-js";

import { desktop } from "../lib/viewport";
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
  /** Import or Upload, or the section's own actions as buttons. */
  imports?: JSX.Element;
  /** New, or an action in words such as Delete All; last. */
  primary?: JSX.Element;
};

/** A phone's views after its search; a wide toolbar keeps only `filters` there. */
export const Views = (props: ToolbarSlots) => (
  <>
    {props.zoom}
    {props.sort}
    {props.filters}
  </>
);

/** The row's end: the icons, Select rightmost of them, then an action in words. */
export const Actions = (props: ToolbarSlots) => (
  <>
    {props.tools}
    {props.imports}
    {props.select}
    {props.primary}
  </>
);

/** A wide toolbar's right-hand group: Zoom leads, then Sort and the row's end. */
const Wide = (props: ToolbarSlots) => (
  <>
    {props.zoom}
    {props.sort}
    <Actions {...props} />
  </>
);

/** A row's controls after its search, for rows with no room for a gap between them. */
export const Controls = (props: ToolbarSlots) => (
  <Show
    when={desktop()}
    fallback={
      <>
        <Views {...props} />
        <Actions {...props} />
      </>
    }
  >
    {props.filters}
    <Wide {...props} />
  </Show>
);

/**
 * A page's or section's toolbar: what it is (`start`), its search and filters on the left, and on the
 * right Zoom, Sort and its actions (a phone keeps its views on the left). On phones search is an icon that opens the field over the row with a Cancel. A
 * screen without a list to search leaves out `onQ`.
 */
export function Toolbar(
  props: ToolbarSlots & {
    start?: JSX.Element;
    /** A settings page's title, leading the row on a wide screen in place of a heading above it. */
    title?: string;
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
  // The row a phone's search gives back fades in, as the field did over it; a page's first doesn't.
  const back = () => (searched ? "animate-view-enter" : undefined);
  let input: HTMLInputElement | undefined,
    searched = false;
  const search = () => {
    searched = true;
    setSearching(true);
  };
  untrack(() => props.opener)?.(() => (desktop() ? input?.focus() : search()));
  const field = (onQ: (q: string) => void, phone: boolean) =>
    props.field ? (
      <div class={phone ? "flex min-w-0 flex-1 animate-view-enter" : "mr-1 flex w-72 min-w-32"}>
        {props.field(phone, () => setSearching(false))}
      </div>
    ) : (
      <SearchField
        ref={(el) => (input = el)}
        class={phone ? "min-w-0 flex-1 animate-view-enter" : "mr-1 w-72 min-w-32"}
        label={`Search ${props.noun}`}
        autofocus={phone}
        disabled={props.searchDisabled}
        value={props.q ?? ""}
        onChange={onQ}
        onKeyDown={(e) => {
          // Escape leaves the field and keeps its words, rather than closing the layer around it;
          // the clear button and Cancel empty it.
          if (e.key === "Escape") {
            e.stopPropagation();
            setSearching(false);
            (e.currentTarget as HTMLInputElement).blur();
          }
          // A phone's Search key keeps the query and gives the toolbar back.
          if (e.key === "Enter") setSearching(false);
        }}
      />
    );
  return (
    <div
      class={[
        "@container flex h-12 items-center gap-1 md:h-14 md:gap-2",
        !props.placed && [
          "sticky top-(--layer-header) z-(--layer-raised) -mx-(--page-inset) px-(--page-inset)",
          desktop() ? "bg-overlay" : "bg-background",
        ],
        props.class,
      ]}
    >
      <Show
        when={desktop() || !searching() || !props.onQ}
        fallback={
          <>
            {field(props.onQ!, true)}
            <Button
              variant="ghost"
              class="animate-view-enter"
              onClick={() => {
                props.onQ!("");
                setSearching(false);
              }}
            >
              Cancel
            </Button>
          </>
        }
      >
        <div class={["flex min-w-0 flex-1 items-center gap-1 md:gap-3", back()]}>
          <Show when={desktop() && props.title}>
            <h2 class="mr-3 shrink-0 text-lg font-medium">{props.title}</h2>
          </Show>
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
                  when={desktop()}
                  fallback={
                    <Button
                      variant="ghost"
                      label={`Search ${props.noun}`}
                      disabled={props.searchDisabled}
                      onClick={search}
                    >
                      <Icon of={Search} />
                    </Button>
                  }
                >
                  {field(onQ(), false)}
                </Show>
              )}
            </Show>
            <Show when={desktop()} fallback={<Views {...props} />}>
              {props.filters}
            </Show>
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
        <div
          class={[
            "flex shrink-0 items-center gap-1 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1",
            back(),
          ]}
        >
          <Show when={desktop()} fallback={<Actions {...props} />}>
            <Wide {...props} />
          </Show>
        </div>
      </Show>
    </div>
  );
}
