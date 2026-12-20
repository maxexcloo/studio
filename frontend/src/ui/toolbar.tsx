import type { JSX } from "@solidjs/web";
import { Search } from "lucide";
import { createSignal, Show } from "solid-js";

import { desktop } from "../lib/viewport";
import { Button } from "./button";
import { Icon } from "./icon";
import { SearchField } from "./text-field";

/**
 * A Library section's sticky toolbar, one row on every device: search on the left, then the
 * section's controls in one order (Sort, Filters, views, tools, Import & Export) and its New
 * (`action`) last. On phones search is an icon that takes the whole row while open or filled, and
 * the bar sticks under the layer's header. A section without a list to search leaves out `onQ`.
 */
export function Toolbar(props: {
  q?: string;
  onQ?: (q: string) => void;
  noun: string;
  action?: JSX.Element;
  children?: JSX.Element;
}) {
  const [open, setOpen] = createSignal(false);
  const field = () => desktop() || open() || !!props.q;
  return (
    <div
      class={[
        "sticky top-(--layer-header) z-(--layer-raised) -mx-(--page-inset) flex min-h-14 items-center gap-1 px-(--page-inset) py-1.5 md:gap-2",
        desktop() ? "bg-overlay" : "bg-background",
      ]}
    >
      <Show when={props.onQ}>
        {(onQ) => (
          <Show
            when={field()}
            fallback={
              <Button variant="ghost" label={`Search ${props.noun}`} onClick={() => setOpen(true)}>
                <Icon of={Search} />
              </Button>
            }
          >
            <SearchField
              class="min-w-0 flex-1 md:max-w-80"
              label={`Search ${props.noun}`}
              autofocus={!desktop()}
              value={props.q ?? ""}
              onChange={onQ()}
              onBlur={() => setOpen(false)}
            />
          </Show>
        )}
      </Show>
      <Show when={desktop() || !field() || !props.onQ}>
        <div class="ml-auto flex shrink-0 items-center gap-1 max-[359px]:gap-0 md:gap-2">
          {props.children}
          {props.action}
        </div>
      </Show>
    </div>
  );
}
