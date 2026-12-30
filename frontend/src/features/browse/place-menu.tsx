import { EyeOff } from "lucide";
import { Show } from "solid-js";

import type { PluginHidden } from "../../api/types.gen";
import type { Source } from "../../data/plugin-cache/hides";
import { desktop } from "../../lib/screen/viewport";
import { SHOW_TRIGGER } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { Menu, MoreButton, type MenuItem } from "../../ui/menus/menu";
import { byLabel } from "../../ui/menus/menu-items";
import { toast } from "../../ui/notices/toast";
import { hide, unhide } from "./hides";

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
  /** Actions for the current place, shown directly right of Places as a lone icon button or `⋯`. */
  actions?: () => MenuItem[];
}) {
  const placeActions = () => props.actions?.() ?? [];
  return (
    <div class="flex min-w-0 items-center gap-0.5">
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
            class={[SHOW_TRIGGER, "h-auto min-h-9 justify-start py-0 text-left"]}
          >
            {/* A phone's row is full, so its name gets the room. */}
            <Show when={desktop() && props.image}>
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
      <Show when={placeActions().length}>
        <Menu
          lone
          label={`More for ${props.title}`}
          placement="bottom-start"
          items={placeActions}
          trigger={(p) => <MoreButton {...p} for={props.title} />}
        />
      </Show>
    </div>
  );
}

/** Rows under a heading of their own. */
export const titled = (title: string, rows: MenuItem[]) =>
  rows.map((r, i) => (i ? r : { ...r, section: title }));

/**
 * Hidden: what the account hid from a source, under a heading for each kind (`kinds` names them, in
 * order), each shown again by choosing it. Nothing hidden, no row.
 */
export function hiddenPlace(
  source: Source,
  items: PluginHidden[],
  kinds: Record<string, string>,
): MenuItem[] {
  const show = (h: PluginHidden) => {
    unhide(source, h);
    toast.success(`Showing ${h.name} again`, {
      action: { label: "Undo", onClick: () => hide(source, h) },
    });
  };
  return items.length
    ? [
        {
          divider: true,
          label: "Hidden",
          icon: <Icon of={EyeOff} />,
          hint: String(items.length),
          items: Object.entries(kinds).flatMap(([kind, title]) =>
            titled(
              title,
              byLabel(
                items
                  .filter((h) => h.kind === kind)
                  .map((h) => ({ label: h.name, onSelect: () => show(h) })),
              ),
            ),
          ),
        },
      ]
    : [];
}
