import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import type { JSX } from "@solidjs/web";
import { Check, ChevronLeft, ChevronRight, Ellipsis, ExternalLink } from "lucide";
import { createContext, createMemo, createSignal, For, omit, Show, useContext } from "solid-js";

import { useBack } from "../../lib/history/back";
import { desktop, standalone } from "../../lib/screen/viewport";
import { Button, type ButtonProps } from "../buttons/button";
import { swallowClick } from "../layers/backdrop";
import { closeFocus, focus, pickedFrom, useOverlay } from "../layers/overlay";
import { Icon } from "../marks/icon";
import { CheckBox } from "../marks/selection-marks";
import { type Batch, normaliseMenu, useSubmenu } from "./menu-items";
import { atChosen, scrollList } from "./menu-scroll";

/** A menu row: an action, a checked option or a submenu. `section` starts a labelled group. */
export type MenuItem = {
  label: string;
  /** What an A–Z list sorts it by, where the label changes as it is used (`Pin`, then `Unpin`). */
  slot?: string;
  /** Optional single-line concrete detail shown below the label. */
  description?: string;
  icon?: JSX.Element;
  /** A brand's logo shown in place of the icon and label, which stays for screen readers. */
  logo?: JSX.Element;
  onSelect?: () => void;
  /** A link the row is: a plain pick runs `onSelect`, a modified or middle click is the browser's. */
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  /** A checkbox that turns on and off by itself rather than one choice of its section; it keeps the menu open. */
  toggle?: boolean;
  /** Stays open after a pick, for choices worth seeing take effect (a theme) or set before an action below. */
  keepOpen?: boolean;
  hint?: string;
  items?: MenuItem[];
  /** Splits the row so clicking the label runs `onSelect` while the chevron opens `items`. */
  split?: boolean;
  /** Runs as the submenu opens, or on a row without one as the row shows, so what it needs loads only when wanted. */
  onOpen?: () => void;
  /** What an item's row changes to run on several (`forSeveral`); without it a selection leaves the row out, as for one item only. */
  several?: (batch: Batch) => Partial<MenuItem>;
  section?: string;
  /** A divider before this row. */
  divider?: boolean;
};

/**
 * Open in New Tab, for a menu a hold opens on a link in place of the browser's own; the installed
 * app has no tabs, so none there.
 */
export const newTab = (href: string): MenuItem[] =>
  standalone
    ? []
    : [
        {
          label: "Open in New Tab",
          icon: <Icon of={ExternalLink} />,
          onSelect: () => void window.open(href, "_blank", "noopener"),
        },
      ];

/** A row in a pop-up list: 36 px, 44 px on touch screens, shaded under the pointer and ringed only when keys move through it. */
export const LIST_ITEM =
  "relative flex min-h-9 w-full items-center justify-start gap-3 rounded-field px-2 py-1.5 outline-none no-highlight cursor-(--cursor-interactive) transition-colors duration-(--duration-fast) ease-(--ease-out) motion-reduce:transition-none hover:bg-default active:bg-default in-data-keyed:focus-visible:status-focused pointer-coarse:min-h-11";
const row = `${LIST_ITEM} data-disabled:opacity-50`;
/** A menu's panel (with its `WIDTH`) and the scrolling list inside it, shared with context menus. */
export const PANEL =
  "popover flex flex-col max-md:has-[[aria-haspopup][aria-expanded=true]]:invisible overflow-clip";
/** A menu's width at most; a `wide` menu's rows have room for two lines that would otherwise cut short. */
export const WIDTH = "max-w-[min(100%,24rem,calc(100svw-2rem))]";
const WIDE = "min-w-[min(22rem,calc(100svw-2rem))] max-w-[min(100%,44rem,calc(100svw-2rem))]";
const COLUMNS = "max-w-[min(100%,calc(100svw-2rem))]";
export const LIST =
  "relative flex min-h-0 w-full flex-1 flex-col overflow-x-clip overflow-y-auto overscroll-contain p-1";

/** The open menu's close: opening another menu, hold menu or select list closes it first. */
let shown: (() => void) | undefined;
/** Notes a menu opening, closing whichever other was open. */
export function opening(close: () => void) {
  const was = shown;
  shown = close;
  if (was && was !== close) was();
}
/** Notes a menu closing, so a later opening leaves it be. */
export const closing = (close: () => void) => {
  if (shown === close) shown = undefined;
};

// Where the pointer last was. A real move reports what it leaves before this hears of it.
let pointer = { x: 0, y: 0 };
const track = (e: PointerEvent) => (pointer = { x: e.clientX, y: e.clientY });
addEventListener("pointerdown", track, { capture: true, passive: true });
addEventListener("pointermove", track, { capture: true, passive: true });

/**
 * A still pointer is reported as leaving a submenu's trigger when the submenu or a phone's backdrop
 * behind it opens over it (in WebKit) or rows filling in move it within its menu. Kobalte reads that
 * as moving away and closes the submenu, so that leave stops here, before Kobalte's own listener.
 */
const keepStillOpen = (e: PointerEvent, backdrop: HTMLElement | undefined) => {
  const trigger = e.currentTarget as HTMLElement;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const covered = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  const moved =
    e.clientX === pointer.x && e.clientY === pointer.y && trigger.closest("[role=menu]");
  if (covered?.contains(under) || under === backdrop || (moved && moved.contains(under)))
    e.stopImmediatePropagation();
};

type Side = "left" | "right";
/** About the narrowest a submenu opens, with its gutter. */
const SUB_WIDTH = 224;

/**
 * The side a submenu opens on: the side its own menu opened to, so it never covers the menu before
 * that, unless the other side has more room. Kobalte still flips it at the window's edge.
 */
const sideFor = (trigger: HTMLElement, parent: Side): Side => {
  const r = trigger.getBoundingClientRect();
  const room = { left: r.left, right: innerWidth - r.right };
  const other = parent === "left" ? "right" : "left";
  return room[parent] >= SUB_WIDTH || room[parent] >= room[other] ? parent : other;
};

/**
 * Where a phone's submenu opens: over its own menu, whose place it takes, from the corner that menu
 * hangs from.
 */
const over = (trigger: HTMLElement | undefined) => {
  const r = trigger?.closest("[role=menu]")?.getBoundingClientRect();
  if (!r) return undefined;
  const up = r.top + r.height / 2 > innerHeight / 2;
  return {
    placement: `${up ? "top" : "bottom"}-${r.left + r.width / 2 > innerWidth / 2 ? "end" : "start"}`,
    rect: { x: r.left, y: up ? r.bottom : r.top, width: r.width, height: 0 },
  };
};

/** The button of the menu the rows are in; a context menu has none. */
const MenuButton = createContext<() => HTMLElement | undefined>(() => undefined);

/** A menu's rows (dropdown or context); a row without an icon keeps no room for one. */
export function Items(props: { items: MenuItem[]; side?: Side; wide?: boolean }) {
  const button = useContext(MenuButton);
  const key = (m: MenuItem) => `${m.section ?? ""}\n${m.label}`;
  // While a submenu is open its menu's other rows hold still: rows arriving or going (suggestions
  // being written) would move its trigger from under the pointer, which closes it.
  const [held, setHeld] = createSignal<string>();
  const rows = createMemo<MenuItem[]>((was) => {
    const open = held();
    const all = normaliseMenu(props.items);
    if (!open || !was) return all;
    const now = all.find((m) => key(m) === open);
    return was.map((m) => (now && key(m) === open ? now : m));
  });
  return (
    // Keyed by section and label: callers rebuild their rows on each update, which must not remount
    // an open row or submenu.
    <For each={rows()} keyed={key}>
      {(item, i) => {
        const [side, setSide] = createSignal<Side>("right");
        const [corner, setCorner] = createSignal("bottom-start");
        const [subOpen, setSubOpen] = createSignal(false);
        let trigger: HTMLElement | undefined;
        let backdrop: HTMLElement | undefined;
        // A link's modified click is the browser's, such as a new tab, so it runs nothing here.
        let modified = false;
        const submenu = useSubmenu(item);
        const mods = (e: MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
        const closeSub = () => setSubOpen(false);
        // A phone drills in, and Back steps up one level.
        useBack(() => subOpen() && !desktop(), closeSub);
        const itemRow = (extra = "") => (
          <DropdownMenu.Item
            disabled={item().disabled}
            // Actions and choices close the menu; toggles keep it open so several can change.
            closeOnSelect={!(item().keepOpen ?? item().toggle)}
            role={
              item().checked === undefined
                ? "menuitem"
                : item().toggle
                  ? "menuitemcheckbox"
                  : "menuitemradio"
            }
            aria-checked={
              item().checked === undefined
                ? undefined
                : (String(item().checked) as "true" | "false")
            }
            // Kobalte's items take an element and its attributes, though its types leave out a link's.
            {...(item().href ? ({ as: "a", href: item().href } as object) : {})}
            onSelect={() => {
              if (modified) return;
              // Now, as Kobalte closes the menu only after the row has acted.
              pickedFrom(button());
              item().onSelect?.();
            }}
            // Kobalte picks a row on pointerup and closes the menu before a phone's click arrives.
            onPointerUp={(e: PointerEvent) => {
              modified = !!item().href && mods(e);
              if (!modified) swallowClick();
            }}
            onClick={(e: MouseEvent) => {
              if (item().href && !mods(e)) e.preventDefault();
              modified = false;
            }}
            class={[row, extra, { "text-danger": item().danger, "min-h-12 px-3": !!item().logo }]}
          >
            {/* Logos share one line box, wide enough that the menu has room around them. */}
            <Show when={item().logo} fallback={item().icon}>
              <span class="flex h-8 min-w-44 flex-1 items-center">{item().logo}</span>
            </Show>
            <span class={item().logo ? "sr-only" : "min-w-0 flex-1"}>
              {/* Kobalte names the row by its label alone, describing it by the line below. */}
              <DropdownMenu.ItemLabel
                class={props.wide ? "line-clamp-2 leading-snug" : "block truncate"}
              >
                {item().label}
              </DropdownMenu.ItemLabel>
              <Show when={item().description}>
                <DropdownMenu.ItemDescription
                  class={[
                    "text-xs text-muted",
                    props.wide ? "line-clamp-2 leading-snug" : "block truncate",
                  ]}
                >
                  {item().description}
                </DropdownMenu.ItemDescription>
              </Show>
            </span>
            {/* The tick sits before the hint, so a list's hints keep one column; a logo's row has no label to push it to the end. */}
            <Show
              when={item().toggle}
              fallback={
                <Show when={item().checked}>
                  <Icon of={Check} class="ml-auto text-accent" />
                </Show>
              }
            >
              <CheckBox on={!!item().checked} />
            </Show>
            <Show when={item().hint}>
              <span class="text-xs text-muted tabular-nums">{item().hint}</span>
            </Show>
          </DropdownMenu.Item>
        );
        return (
          <>
            <Show when={(item().divider || item().section) && i() > 0}>
              <DropdownMenu.Separator class="my-1 border-separator" />
            </Show>
            <Show when={item().section}>
              <p class="px-2 pt-1 pb-0.5 text-xs text-muted">{item().section}</p>
            </Show>
            <Show when={submenu()} fallback={itemRow()}>
              {(sub) => (
                // A phone has no room beside the menu, so the submenu takes its place: the menu hides while one is open (`PANEL`).
                <DropdownMenu.Sub
                  open={subOpen()}
                  gutter={desktop() ? 4 : 0}
                  overlap
                  // Kobalte's submenus take a placement and an anchor, though its types leave them out.
                  {...({
                    placement: desktop()
                      ? side() === "left"
                        ? "left-start"
                        : "right-start"
                      : corner(),
                    getAnchorRect: (anchor?: HTMLElement) =>
                      (!desktop() && over(trigger)?.rect) || anchor?.getBoundingClientRect(),
                  } as object)}
                  onOpenChange={(open) => {
                    setSubOpen(open);
                    setHeld((was) => (open ? key(item()) : was === key(item()) ? undefined : was));
                    if (!open) return;
                    if (trigger) setSide(sideFor(trigger, props.side ?? "right"));
                    setCorner((was) => over(trigger)?.placement ?? was);
                    item().onOpen?.();
                  }}
                >
                  <Show
                    when={item().split && item().onSelect}
                    fallback={
                      <DropdownMenu.SubTrigger
                        ref={(el: HTMLElement) => {
                          trigger = el;
                          el.addEventListener("pointerleave", (e) => keepStillOpen(e, backdrop), {
                            capture: true,
                          });
                        }}
                        disabled={item().disabled}
                        aria-description={item().description}
                        onClick={() => !desktop() && subOpen() && queueMicrotask(closeSub)}
                        class={[row, { "text-danger": item().danger }]}
                      >
                        {item().icon}
                        <span class="min-w-0 flex-1">
                          <span class="block truncate">{item().label}</span>
                          <Show when={item().description}>
                            <span aria-hidden="true" class="block truncate text-xs text-muted">
                              {item().description}
                            </span>
                          </Show>
                        </span>
                        <Show when={item().checked}>
                          <Icon of={Check} class="shrink-0 text-accent" />
                        </Show>
                        <Show when={item().hint}>
                          <span class="truncate text-xs text-muted">{item().hint}</span>
                        </Show>
                        <Icon of={ChevronRight} class="ml-auto shrink-0 text-muted" />
                      </DropdownMenu.SubTrigger>
                    }
                  >
                    <div class="flex items-center">
                      {itemRow("min-w-0 flex-1")}
                      <DropdownMenu.SubTrigger
                        ref={(el: HTMLElement) => {
                          trigger = el;
                          el.addEventListener("pointerleave", (e) => keepStillOpen(e, backdrop), {
                            capture: true,
                          });
                        }}
                        disabled={item().disabled}
                        aria-label={`More in ${item().label}`}
                        onClick={() => !desktop() && subOpen() && queueMicrotask(closeSub)}
                        class="relative flex min-h-9 w-9 shrink-0 items-center justify-center rounded-field outline-none no-highlight cursor-(--cursor-interactive) text-muted transition-colors duration-(--duration-fast) ease-(--ease-out) before:absolute before:inset-y-1.5 before:left-0 before:w-px before:bg-separator/60 hover:bg-default hover:text-foreground active:bg-default in-data-keyed:focus-visible:status-focused pointer-coarse:min-h-11 pointer-coarse:w-11"
                      >
                        <Icon of={ChevronRight} />
                      </DropdownMenu.SubTrigger>
                    </div>
                  </Show>
                  <DropdownMenu.Portal>
                    {/* Blocks taps on the visible parent menu behind a phone submenu so closing it never fires a parent row. */}
                    <Show when={!desktop() && subOpen()}>
                      <div
                        ref={(el: HTMLElement) => (backdrop = el)}
                        class="pointer-events-auto fixed inset-0 z-(--layer-submenu) cursor-pointer"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          swallowClick();
                          closeSub();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeSub();
                        }}
                      />
                    </Show>
                    <DropdownMenu.SubContent
                      onPointerDownOutside={(e: CustomEvent<{ originalEvent?: PointerEvent }>) => {
                        if (desktop()) return;
                        const target = e.detail?.originalEvent?.target as Element | null;
                        if (target?.closest("[role=menu]")) {
                          e.preventDefault();
                          swallowClick();
                          closeSub();
                        }
                      }}
                      class={[
                        PANEL,
                        WIDTH,
                        "z-(--layer-submenu) max-h-[60vh] min-w-52 max-w-80 md:max-h-[calc(100svh-2rem)]",
                      ]}
                    >
                      <Show when={!desktop()}>
                        <div class="shrink-0 p-1 pb-0">
                          <button
                            type="button"
                            aria-label="Back"
                            onPointerUp={(e) => {
                              e.stopPropagation();
                              swallowClick();
                              closeSub();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              closeSub();
                            }}
                            class={[LIST_ITEM, "font-medium text-muted"]}
                          >
                            <Icon of={ChevronLeft} class="shrink-0" />
                            <span class="min-w-0 flex-1 truncate text-left">{item().label}</span>
                          </button>
                          <DropdownMenu.Separator class="mt-1 border-separator" />
                        </div>
                      </Show>
                      <div ref={scrollList} class={LIST}>
                        <Items items={sub()} side={side()} wide={props.wide} />
                      </div>
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              )}
            </Show>
          </>
        );
      }}
    </For>
  );
}

/** A menu's sections, each headed: side by side on a desktop, one under another on a phone. */
const Columns = (props: { items: MenuItem[] }) => {
  const sections = createMemo(() => {
    const all: MenuItem[][] = [];
    for (const m of props.items)
      if (m.section || !all.length) all.push([m]);
      else all.at(-1)!.push(m);
    return all;
  });
  return (
    <div class="flex max-md:flex-col md:gap-1">
      <For each={sections()} keyed={(rows) => rows[0]!.section ?? ""}>
        {(rows, i) => (
          <>
            <Show when={i() > 0 && !desktop()}>
              <DropdownMenu.Separator class="my-1 border-separator" />
            </Show>
            <div role="group" aria-label={rows()[0]!.section} class="min-w-0 md:min-w-34 md:flex-1">
              <Items items={rows()} />
            </div>
          </>
        )}
      </For>
    </div>
  );
};

/** A row's label as a button takes it, without the ellipsis. */
export const buttonLabel = (label: string) => label.replace(/…$/, "");

/**
 * Actions as icon buttons named by their tooltips, which a `hint` joins; a toolbar's own, and what a
 * menu of one action shows in its place.
 */
export const ItemButtons = (props: { items: MenuItem[] }) => (
  <For each={props.items} keyed={(m) => m.label}>
    {(item) => {
      const label = () => buttonLabel(item().label);
      return (
        <Button
          variant="ghost"
          label={item().icon ? label() : undefined}
          title={item().hint ? `${label()} · ${item().hint}` : label()}
          disabled={item().disabled}
          tone={item().danger ? "danger" : undefined}
          onClick={() => item().onSelect?.()}
        >
          {item().icon ?? label()}
        </Button>
      );
    }}
  </For>
);

/** The ⋯ button that opens a menu: `More`, or `More for X` on a row among others. */
export function MoreButton(props: ButtonProps & { for?: string }) {
  const rest = omit(props, "for");
  return (
    <Button variant="ghost" {...rest} label={props.for ? `More for ${props.for}` : "More"}>
      <Icon of={Ellipsis} />
    </Button>
  );
}

/** A row of a menu shown as a small button in its header, reached by its arrow keys as the rows are. */
export const HeaderAction = (props: { label: string; icon: JSX.Element; onSelect: () => void }) => {
  const button = useContext(MenuButton);
  return (
    <DropdownMenu.Item
      onSelect={() => {
        pickedFrom(button());
        props.onSelect();
      }}
      onPointerUp={swallowClick}
      class="flex h-8 shrink-0 items-center gap-1.5 rounded-field bg-default px-2.5 text-sm font-medium text-foreground outline-none no-highlight cursor-(--cursor-interactive) hover:bg-default-hover in-data-keyed:focus-visible:status-focused pointer-coarse:touch-target"
    >
      {props.icon}
      <DropdownMenu.ItemLabel>{props.label}</DropdownMenu.ItemLabel>
    </DropdownMenu.Item>
  );
};

/** The action a menu of one row comes to: a row with its own icon that only runs, not a choice or a place to put something. */
const loneAction = (items: MenuItem[] | (() => MenuItem[])) => {
  if (typeof items === "function" || items.length !== 1) return;
  const item = items[0]!;
  const acts = item.icon && item.onSelect && !item.items && !item.toggle;
  return acts && item.checked === undefined ? item : undefined;
};

/**
 * A dropdown menu; `trigger` renders the button Kobalte wires up. Until it first opens the trigger
 * stands alone, so lists of rows don't each build a closed menu. Where the rows may come to one
 * action, `lone` shows that action's own button in the menu's place, as its surface renders it;
 * it reads the rows before the menu opens.
 */
export function Menu(props: {
  trigger: (triggerProps: object) => JSX.Element;
  items: MenuItem[] | (() => MenuItem[]);
  placement?: "top-end" | "bottom-end" | "top-start" | "bottom-start";
  label?: string;
  /** Text above the rows, such as who the account menu belongs to. */
  header?: JSX.Element;
  lone?: true | ((item: MenuItem) => JSX.Element);
  /** Rows as wide as their labels and descriptions need, for choices told apart by long text. */
  wide?: boolean;
  /** Lays the sections side by side on a desktop; on a phone the menu opens at the row chosen. */
  columns?: boolean;
  /** Runs when the menu opens. */
  onOpen?: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [used, setUsed] = createSignal(false);
  const resolved = () => (typeof props.items === "function" ? props.items() : props.items);
  // Modal only while a dialog is open, whose aria-hidden would otherwise hide the portalled menu.
  // Without one, a modal menu's pointer-events on the body restyles the whole page as it opens.
  const [modal, setModal] = createSignal(false);
  const close = () => setOpen(false);
  const tap = useOverlay(open, close);
  let content: HTMLElement | undefined;
  /** The button now: the one it first opens from makes way for Kobalte's. */
  let trigger: HTMLElement | undefined;
  const show = (next: boolean) => {
    if (next) {
      opening(close);
      setModal(!!document.querySelector("[role=dialog]:not([inert], [inert] *)"));
      props.onOpen?.();
    } else closing(close);
    setOpen(next);
  };
  const first = () => {
    setUsed(true);
    show(true);
  };
  return (
    <Show
      when={props.lone && loneAction(props.items)}
      fallback={
        <Show
          when={used()}
          fallback={props.trigger({
            "aria-haspopup": "menu",
            "aria-expanded": "false",
            onClick: first,
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                first();
              }
            },
          })}
        >
          <DropdownMenu
            open={open()}
            onOpenChange={show}
            modal={modal()}
            placement={props.placement ?? "bottom-end"}
            gutter={6}
          >
            <DropdownMenu.Trigger
              as={props.trigger}
              ref={(el: HTMLElement) => {
                trigger = el;
              }}
            />
            <MenuButton value={() => trigger}>
              <DropdownMenu.Portal>
                {/* Catches outside taps (including iOS Safari, which needs a click listener/cursor-pointer) and keeps them off what lies beneath. */}
                <Show when={open()}>
                  <div
                    ref={tap}
                    class="pointer-events-auto fixed inset-0 z-(--layer-popover) cursor-pointer"
                  />
                </Show>
                <DropdownMenu.Content
                  onPointerDownOutside={() => open() && swallowClick() /* Not as it fades out. */}
                  ref={(el: HTMLElement) => {
                    content = el;
                  }}
                  aria-label={props.label}
                  // Kobalte refocuses the trigger even when a picked row moved focus on, such as into the
                  // dialog it opened, so focus goes straight back there.
                  onCloseAutoFocus={(e: Event) => {
                    closeFocus(e);
                    const at = document.activeElement;
                    if (at instanceof HTMLElement && at !== document.body && !content?.contains(at))
                      queueMicrotask(() => focus(at));
                  }}
                  class={[
                    PANEL,
                    props.wide ? WIDE : props.columns ? COLUMNS : WIDTH,
                    "z-(--layer-popover) max-h-(--kb-popper-content-available-height) min-w-52",
                  ]}
                >
                  <Show when={props.header}>
                    <div class="shrink-0 px-1 pt-1">
                      <div class="px-2 pt-2 pb-1.5">{props.header}</div>
                      <DropdownMenu.Separator class="mt-1 border-separator" />
                    </div>
                  </Show>
                  <div
                    ref={(el: HTMLElement) => {
                      if (props.columns) atChosen(el);
                      scrollList(el);
                    }}
                    class={LIST}
                  >
                    <Show
                      when={props.columns}
                      fallback={<Items items={resolved()} wide={props.wide} />}
                    >
                      <Columns items={resolved()} />
                    </Show>
                  </div>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </MenuButton>
          </DropdownMenu>
        </Show>
      }
    >
      {(item) =>
        typeof props.lone === "function" ? props.lone(item()) : <ItemButtons items={[item()]} />
      }
    </Show>
  );
}
