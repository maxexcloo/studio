import { Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { Button } from "../../ui/button";
import { Menu, type MenuItem } from "../../ui/menu";

/**
 * Where a browser is looking, as the gallery's View: its button names the place, with a count or a
 * fainter line under it, and opens every place in sections.
 */
export function PlaceMenu(props: {
  title: string;
  /** What is listed there, as the gallery's total. */
  count?: number;
  /** A fainter line under the title, such as a subreddit's members. */
  detail?: string;
  image?: string;
  items: () => MenuItem[];
}) {
  return (
    <Menu
      label="Places"
      placement="bottom-start"
      items={props.items}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          menu
          aria-label={`Places: ${props.title}`}
          class="-ml-1 h-auto min-h-9 min-w-0 justify-start gap-1.5 px-2! py-0 text-left text-base font-medium md:shrink-0 md:text-sm"
        >
          <Show when={props.image}>
            <img src={props.image} alt="" class="size-6 shrink-0 rounded-full" />
          </Show>
          <span class="min-w-0">
            <span class="block truncate md:max-w-56">{props.title}</span>
            <Show when={desktop() && props.detail}>
              <span class="block truncate text-xs leading-4 font-normal text-muted tabular-nums">
                {props.detail}
              </span>
            </Show>
          </span>
          <Show when={props.count !== undefined}>
            <span class="shrink-0 font-normal text-muted tabular-nums max-[359px]:hidden">
              {props.count}
            </span>
          </Show>
        </Button>
      )}
    />
  );
}

/** Rows under a heading of their own. */
export const titled = (title: string, rows: MenuItem[]) =>
  rows.map((r, i) => (i ? r : { ...r, section: title }));
