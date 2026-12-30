import { Dynamic, type JSX } from "@solidjs/web";
import { ChevronDown } from "lucide";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import { follow } from "../../lib/history/link";
import { fluid } from "../../lib/screen/motion";
import { desktop } from "../../lib/screen/viewport";
import { Button } from "../buttons/button";
import { Chip } from "../buttons/chips";
import { Empty } from "../marks/empty";
import { Icon } from "../marks/icon";
import { Menu, type MenuItem, MoreButton } from "../menus/menu";
export { Section } from "./section";

/** What a switch or choice reveals, growing open and shut (`.expand`); it stays mounted while shut. */
export const Reveal = (props: { when: boolean; class?: string; children: JSX.Element }) => (
  <div class={["expand", props.class]} hidden={!props.when}>
    {props.children}
  </div>
);

/** A box's header row: its name with any count beside it, then any other note and its one action at the right. */
export const GroupHeader = (props: {
  title?: JSX.Element;
  note?: JSX.Element;
  action?: JSX.Element;
  /** Collapsible header toggle: renders the title and note as a disclosure button with a chevron. */
  open?: boolean;
  onToggle?: () => void;
  /** A quieter heading inside a box. */
  small?: boolean;
}) => (
  <div class="flex min-h-11 items-center gap-3 py-2">
    {/* The count stands beside the heading, not in it, so the heading keeps its name. */}
    <div
      class={[
        "relative flex min-w-0 grow items-center gap-1.5",
        props.small ? "text-xs tracking-wide text-muted uppercase" : "text-sm",
      ]}
    >
      <Show
        when={props.onToggle}
        fallback={<h3 class="min-w-0 truncate font-medium">{props.title}</h3>}
      >
        <h3 class="min-w-0 font-medium">
          {/* Pressed anywhere on the header, its count included. */}
          <button
            type="button"
            aria-expanded={props.open ? "true" : "false"}
            onClick={() => props.onToggle?.()}
            class="flex w-full cursor-pointer items-center gap-2 text-left [text-transform:inherit] outline-none after:absolute after:inset-x-0 after:-inset-y-3 after:rounded-md focus-visible:after:status-focused"
          >
            <Icon
              of={ChevronDown}
              class={[
                "size-4 shrink-0 text-muted transition-transform duration-(--duration-fast) ease-(--ease-out)",
                !props.open && "-rotate-90",
              ]}
            />
            <span class="min-w-0 truncate">{props.title}</span>
          </button>
        </h3>
      </Show>
      <Show when={typeof props.note === "number"}>
        <span class="shrink-0 text-muted tabular-nums">{props.note}</span>
      </Show>
    </div>
    <span class="shrink-0 text-xs text-muted tabular-nums empty:hidden">
      {typeof props.note === "number" ? undefined : props.note}
    </span>
    <div class="flex shrink-0 items-center gap-2 empty:hidden">{props.action}</div>
  </div>
);

/**
 * A box of rows with dividers, under a header row: its title with any count beside it, then any note
 * and its one action (a `⋯` menu or a button acting on all its rows) at the right. Given `empty`,
 * that line stands centred under the header, or in the box's place unboxed.
 */
export function Group(props: {
  title?: JSX.Element;
  /** What describes the list: a number is its count, beside the title; anything else sits at the header's right. */
  note?: JSX.Element;
  /** The header's one action: the `⋯` menu of what it names, or a button acting on all its rows. */
  action?: JSX.Element;
  /** Lets the header fold and unfold the box's body. */
  collapsible?: boolean;
  /** Initial state when `collapsible` (defaults to open). */
  defaultOpen?: boolean;
  /** Whether it is open, where the screen keeps that itself, with `onToggle`. */
  open?: boolean;
  onToggle?: () => void;
  empty?: JSX.Element;
  children?: JSX.Element;
}) {
  const [own, setOwn] = createSignal(untrack(() => props.defaultOpen ?? true));
  const open = () => props.open ?? own();
  const toggle = () => (props.onToggle ? props.onToggle() : setOwn((o) => !o));
  const folds = () => !!props.collapsible && !!props.title && !props.empty;
  return (
    <Show when={props.title || !props.empty} fallback={<Empty compact>{props.empty}</Empty>}>
      <section
        ref={fluid()}
        class={["rounded-lg bg-(--card-surface) px-4", !folds() && "divide-y divide-separator"]}
      >
        <Show when={props.title}>
          <GroupHeader
            title={props.title}
            note={props.note}
            action={props.action}
            open={folds() ? open() : undefined}
            onToggle={folds() ? toggle : undefined}
          />
        </Show>
        <Show
          when={folds()}
          fallback={
            <Show when={!props.empty} fallback={<Empty compact>{props.empty}</Empty>}>
              {props.children}
            </Show>
          }
        >
          {/* Bled out and padded back so a full-bleed StatTable inside isn't clipped by `.expand`. */}
          <Reveal when={open()} class="-mx-4 px-4">
            <div class="divide-y divide-separator border-t border-separator">{props.children}</div>
          </Reveal>
        </Show>
      </section>
    </Show>
  );
}

/** A record's row: thumbnail, name with its flags, detail lines, then trailing controls and its menu. */
export function RecordRow(props: {
  name: string;
  /** Short labels after the name; false or empty entries are skipped. */
  flags?: (string | false | undefined)[];
  meta?: JSX.Element;
  /** Its facts under the detail line (`Stats` with the `row` layout), which then takes two lines. */
  facts?: JSX.Element;
  onOpen?: () => void;
  /** The address it opens, which makes the row a link (`follow`). */
  href?: string;
  trailing?: JSX.Element;
  /** A state mark at the end of the row's button, such as a selection tick. */
  mark?: JSX.Element;
  /** Left out while the row is being selected. */
  menu?: MenuItem[] | (() => MenuItem[]);
  /** The address of the picture shown as the row's thumbnail. */
  cover?: string;
  /** Shown in place of a thumbnail, such as an avatar. */
  lead?: JSX.Element;
  /** Set when opening the row shows more beneath it. */
  expanded?: boolean;
  /** The detail line wraps and shows whole rather than cutting off. */
  wrapMeta?: boolean;
  /** A single line with no thumbnail, such as one of many waiting. */
  compact?: boolean;
  /** The name stays on one line, cutting off, rather than taking two. */
  oneLine?: boolean;
  /** The name is the record's own words, such as a prompt, so a phone's takes up to five lines. */
  longName?: boolean;
}) {
  // Beside controls a phone leaves a wrapping line too little room, so it runs the row's width below,
  // but for a row led by a picture, which it lines up beside.
  const below = () =>
    !!props.wrapMeta && "trailing" in props && !("lead" in props || "cover" in props) && !desktop();
  const meta = () => (
    <span
      class={[
        "text-xs text-muted tabular-nums",
        props.wrapMeta
          ? "block wrap-break-word"
          : "facts" in props
            ? "line-clamp-2 wrap-break-word"
            : "block truncate",
        below() && "w-full empty:hidden",
      ]}
    >
      {props.meta}
    </span>
  );
  return (
    <div
      class={[
        "flex items-center gap-x-3",
        below() && "flex-wrap",
        props.compact ? "min-h-10" : "min-h-row py-2",
      ]}
    >
      <Dynamic
        component={props.href ? "a" : "button"}
        type={props.href ? undefined : "button"}
        href={props.href}
        draggable={props.href ? "false" : undefined}
        class={[
          "flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left outline-none focus-visible:status-focused disabled:cursor-default",
          props.compact ? "min-h-10" : "min-h-11",
        ]}
        onClick={(e: MouseEvent) => follow(e, props.onOpen!, !props.href)}
        disabled={props.href ? undefined : !props.onOpen}
        aria-expanded={props.expanded === undefined ? undefined : props.expanded ? "true" : "false"}
      >
        {props.lead}
        <Show when={props.cover}>
          {(src) => (
            <img
              src={src()}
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
                props.oneLine
                  ? "min-w-0 truncate"
                  : [
                      "wrap-break-word",
                      props.longName ? "line-clamp-5 md:line-clamp-2" : "line-clamp-2",
                    ],
              ]}
            >
              {props.name}
            </span>
            <For each={props.flags?.filter((f): f is string => !!f)} keyed={(f) => f}>
              {(f) => <Chip size="sm">{f()}</Chip>}
            </For>
          </span>
          <Show when={!below()}>{meta()}</Show>
          <span class="mt-1 block empty:hidden">{props.facts}</span>
        </span>
        {props.mark}
      </Dynamic>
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
      <Show when={below()}>{meta()}</Show>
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
const ListFooter = (props: { more?: JSX.Element; action?: JSX.Element }) => (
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
    class={["-ml-3", props.class]}
    tone="muted"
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
