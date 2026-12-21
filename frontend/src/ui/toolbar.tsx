import type { JSX } from "@solidjs/web";
import { Search } from "lucide";
import { createSignal, Show } from "solid-js";

import { desktop } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";
import { SearchField } from "./text-field";

/**
 * A Library section's sticky toolbar, one row laid out as the gallery's: Import & Export (`imports`)
 * then search on the left, and on the right the section's controls in one order (views, Sort,
 * Filters, tools) with its New (`action`) last. On phones search is an icon at the start of the right
 * group that opens the field over the row with a Cancel, and the bar sticks under the layer's
 * header. A section without a list to search leaves out `onQ`.
 */
export function Toolbar(props: {
  q?: string;
  onQ?: (q: string) => void;
  noun: string;
  imports?: JSX.Element;
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  const [searching, setSearching] = createSignal(false);
  const field = (onQ: (q: string) => void, phone: boolean) => (
    <SearchField
      class="min-w-0 flex-1 md:max-w-72"
      label={`Search ${props.noun}`}
      autofocus={phone}
      value={props.q ?? ""}
      onChange={onQ}
      // A phone's open search closes on Escape, as on Cancel.
      onKeyDown={(e) => {
        if (!phone) return;
        if (e.key === "Escape") {
          onQ("");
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
        "sticky top-(--layer-header) z-(--layer-raised) -mx-(--page-inset) flex h-12 items-center gap-1 px-(--page-inset) md:h-14 md:gap-2",
        desktop() ? "bg-overlay" : "bg-background",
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
        <div class="flex min-w-0 items-center gap-1 md:flex-1 md:gap-3">
          {props.imports}
          <Show when={desktop() && props.onQ}>{(onQ) => field(onQ(), false)}</Show>
        </div>
        <div class="ml-auto flex shrink-0 items-center gap-0.5 max-[359px]:gap-0 md:gap-1">
          <Show when={!desktop() && props.onQ}>
            <Button
              variant={props.q ? "secondary" : "ghost"}
              label={`Search ${props.noun}`}
              onClick={() => setSearching(true)}
            >
              <Icon of={Search} />
            </Button>
          </Show>
          {props.children}
          {props.action}
        </div>
      </Show>
    </div>
  );
}
