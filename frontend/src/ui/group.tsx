import type { JSX } from "@solidjs/web";
import { RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../api/media";
import { fluid } from "../theme/motion";
import { Button } from "./button";
import { Chip } from "./chips";
import { Empty } from "./empty";
import { Icon } from "./icon";
import { Menu, type MenuItem, MoreButton } from "./menu";

/**
 * A data page's one row of controls above its groups: its period, account and other filters, then
 * Sort, with Refresh at the end. It wraps where a phone has no room.
 */
export const PageControls = (props: { children?: JSX.Element; onRefresh?: () => void }) => (
  <div class="flex flex-wrap items-center gap-2 md:flex-nowrap [&>[data-slot=select]]:w-44 [&>[data-slot=select]]:min-w-0">
    {props.children}
    <Show when={props.onRefresh}>
      <Button variant="ghost" class="ml-auto" label="Refresh" onClick={() => props.onRefresh!()}>
        <Icon of={RefreshCw} />
      </Button>
    </Show>
  </div>
);

/**
 * A titled card of rows with dividers, all on one left edge, and any hint under it. The heading
 * holds no buttons or filters: filters go in `PageControls` and an action is a row with a hint.
 * Given `empty`, that line stands centred in the card's place, unboxed.
 */
export const Group = (props: {
  title?: JSX.Element;
  /** In the title's place, the switch between the lists this one group shows, with their Refresh. */
  head?: JSX.Element;
  hint?: JSX.Element;
  /** The ⋯ menu of what the heading names, as a run's in Activity; never a button or a filter. */
  menu?: JSX.Element;
  empty?: JSX.Element;
  /** The children stand on the page without the card, as a text field does with what belongs to it. */
  plain?: boolean;
  children?: JSX.Element;
}) => (
  <section>
    <Show when={props.head}>
      <div class="pb-2">{props.head}</div>
    </Show>
    <Show when={props.title}>
      {/* Beside a menu the title sits level with it; alone it sits on the card. */}
      <div class={["flex min-h-8 gap-3 px-4 pt-3 pb-2", props.menu ? "items-center" : "items-end"]}>
        <h3 class="min-w-0 grow truncate text-xs text-muted">{props.title}</h3>
        {props.menu}
      </div>
    </Show>
    <Show when={!props.empty} fallback={<Empty compact>{props.empty}</Empty>}>
      <div
        ref={fluid}
        class={
          props.plain ? undefined : "divide-y divide-separator rounded-lg bg-(--card-surface) px-4"
        }
      >
        {props.children}
      </div>
    </Show>
    <Show when={props.hint}>
      <p class="px-4 pt-2 text-xs text-muted">{props.hint}</p>
    </Show>
  </section>
);

/** A record's row: thumbnail, name with its flags, detail lines, then trailing controls and its menu. */
export function RecordRow(props: {
  name: string;
  /** Short labels after the name; false or empty entries are skipped. */
  flags?: (string | false | undefined)[];
  meta?: JSX.Element;
  onOpen?: () => void;
  trailing?: JSX.Element;
  /** A state mark at the end of the row's button, such as a selection tick. */
  mark?: JSX.Element;
  /** Left out while the row is being selected. */
  menu?: MenuItem[];
  /** A media ID shown as the row's thumbnail. */
  cover?: number;
  /** Shown in place of a thumbnail, such as an avatar. */
  lead?: JSX.Element;
  /** Set when opening the row shows more beneath it. */
  expanded?: boolean;
  /** The detail line wraps and shows whole rather than cutting off. */
  wrapMeta?: boolean;
  /** The name stays on one line, cutting off, rather than taking two. */
  oneLine?: boolean;
}) {
  return (
    <div class="flex min-h-row items-center gap-3 py-2">
      <button
        type="button"
        class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left outline-none focus-visible:status-focused disabled:cursor-default"
        onClick={() => props.onOpen?.()}
        disabled={!props.onOpen}
        aria-expanded={props.expanded === undefined ? undefined : props.expanded ? "true" : "false"}
      >
        {props.lead}
        <Show when={props.cover}>
          {(id) => (
            <img
              src={thumbUrl({ id: id() })}
              alt=""
              loading="lazy"
              class="size-10 shrink-0 rounded-sm object-cover"
            />
          )}
        </Show>
        <span class="min-w-0 flex-1">
          {/* A long name takes two lines, its flags wrapping after it, rather than shrinking to a word. */}
          <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              class={[
                "text-base md:text-sm",
                props.oneLine ? "min-w-0 truncate" : "line-clamp-2 wrap-break-word",
              ]}
            >
              {props.name}
            </span>
            <For each={props.flags?.filter((f) => !!f)}>{(f) => <Chip size="sm">{f}</Chip>}</For>
          </span>
          <span
            class={["block text-xs text-muted", props.wrapMeta ? "wrap-break-word" : "truncate"]}
          >
            {props.meta}
          </span>
        </span>
        {props.mark}
      </button>
      {props.trailing}
      <Show when={props.menu}>
        {(items) => (
          <Menu
            label={`${props.name} Actions`}
            lone
            trigger={(p) => <MoreButton {...p} for={props.name} />}
            items={items()}
          />
        )}
      </Show>
    </div>
  );
}

/** A field's visible label above a control that names itself only to assistive tech. */
export const Labelled = (props: { label: string; children: JSX.Element }) => (
  <div class="space-y-1.5">
    <p class="label">{props.label}</p>
    {props.children}
  </div>
);

/** A list's last row: Show More at the left and any action on the whole list at the right. */
export const ListFooter = (props: { more?: JSX.Element; action?: JSX.Element }) => (
  <div class="flex min-h-11 items-center gap-2 py-1.5">
    {props.more}
    <div class="ml-auto flex items-center gap-2">{props.action}</div>
  </div>
);

/** The fold under what it shows more of: `Show More (N)`, then `Show Less`, its text on the left edge. */
export const ShowMore = (props: {
  expanded: boolean;
  onToggle: () => void;
  /** How many more there are, where that is known. */
  count?: number;
  /** Reads `Show All`, where the count is of the whole list. */
  all?: boolean;
  class?: string;
}) => (
  <Button
    variant="ghost"
    size="sm"
    class={["-ml-3 text-muted", props.class]}
    aria-expanded={props.expanded ? "true" : "false"}
    onClick={() => props.onToggle()}
  >
    {props.expanded
      ? "Show Less"
      : `${props.all ? "Show All" : "Show More"}${props.count ? ` (${props.count})` : ""}`}
  </Button>
);

/** The first three, then Show More (N), so short lists stay scannable; Show Less folds them again. */
export function Preview<T>(props: {
  items: T[];
  children: (item: T) => JSX.Element;
  /** What an empty list says, on the action's row where it has one. */
  empty?: string;
  limit?: number;
  /** An action on the whole list, such as Sign Out Others, at the right of Show More. */
  action?: JSX.Element;
}) {
  const [all, setAll] = createSignal(false);
  const limit = () => props.limit ?? 3;
  const more = () => props.items.length > limit();
  const action = createMemo(() => props.action);
  return (
    <>
      <For
        each={props.items.slice(0, limit())}
        fallback={
          <Show when={!action() && props.empty}>
            <Empty compact>{props.empty}</Empty>
          </Show>
        }
      >
        {(item) => props.children(item)}
      </For>
      <Show when={all() && more()}>
        <div class="expand divide-y divide-separator">
          <For each={props.items.slice(limit())}>{(item) => props.children(item)}</For>
        </div>
      </Show>
      <Show when={more() || action()}>
        <ListFooter
          more={
            <Show
              when={more()}
              fallback={
                <Show when={!props.items.length}>
                  <span class="text-sm text-muted">{props.empty}</span>
                </Show>
              }
            >
              <ShowMore
                expanded={all()}
                onToggle={() => setAll(!all())}
                count={props.items.length - limit()}
              />
            </Show>
          }
          action={action()}
        />
      </Show>
    </>
  );
}
