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
  /** The screen's own tools, such as Duplicates. */
  tools?: JSX.Element;
  /** Import or Upload, or the section's own actions as buttons. */
  imports?: JSX.Element;
  /** New, last. */
  primary?: JSX.Element;
};

/** What changes how the list shows, after its search. */
export const Views = (props: ToolbarSlots) => (
  <>
    {props.sort}
    {props.filters}
    {props.zoom}
  </>
);

/** What acts on the list, at the row's end. */
export const Actions = (props: ToolbarSlots) => (
  <>
    {props.select}
    {props.tools}
    {props.imports}
    {props.primary}
  </>
);

/** A row's controls after its search, for rows with no room for a gap between them. */
export const Controls = (props: ToolbarSlots) => (
  <>
    <Views {...props} />
    <Actions {...props} />
  </>
);

/**
 * A page's or section's toolbar: what it is (`start`), its search and views on the left, its actions
 * on the right. On phones search is an icon that opens the field over the row with a Cancel. A
 * screen without a list to search leaves out `onQ`.
 */
export function Toolbar(
  props: ToolbarSlots & {
    start?: JSX.Element;
    /** A quick filter, directly after search. */
    quick?: JSX.Element;
    /** After the views, such as active filters. */
    after?: JSX.Element;
    q?: string;
    onQ?: (q: string) => void;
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
  let input: HTMLInputElement | undefined;
  untrack(() => props.opener)?.(() => (desktop() ? input?.focus() : setSearching(true)));
  const field = (onQ: (q: string) => void, phone: boolean) => (
    <SearchField
      ref={(el) => (input = el)}
      class={phone ? "min-w-0 flex-1" : "mr-1 w-72 min-w-0"}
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
        "flex h-12 items-center gap-1 md:h-14 md:gap-2",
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
        <div class="flex min-w-0 flex-1 items-center gap-1 md:gap-3">
          {props.start}
          <div
            class={[
              "flex items-center gap-1 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1",
              desktop() ? "min-w-0" : "shrink-0",
            ]}
          >
            <Show when={props.onQ}>
              {(onQ) => (
                <Show
                  when={desktop()}
                  fallback={
                    <Button
                      variant={props.q ? "secondary" : "ghost"}
                      label={`Search ${props.noun}`}
                      disabled={props.searchDisabled}
                      onClick={() => setSearching(true)}
                    >
                      <Icon of={Search} />
                    </Button>
                  }
                >
                  {field(onQ(), false)}
                </Show>
              )}
            </Show>
            {props.quick}
            <Views {...props} />
          </div>
          {props.after}
        </div>
        <div class="flex shrink-0 items-center gap-1 pointer-coarse:gap-2 pointer-coarse:max-[359px]:gap-1">
          <Actions {...props} />
        </div>
      </Show>
    </div>
  );
}
